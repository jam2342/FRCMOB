#!/bin/sh
# Hourly backup of the production database, run by root's cron on the backend VM
# (see docs/BACKEND_HOST.md). The database runs on this VM (scouting-postgres), so
# a dump alone would share its fate. Each one that differs from the last is therefore
# also uploaded to Object Storage, and once a day restored into Neon, the copy
# DATABASE_URL can be switched back to if the VM is lost. Hourly restores kept Neon
# awake, and billed, all day to rewrite what was mostly already there.
# Local dumps are only rotated after the new one proves readable.
set -eu

ROOT="${FRCMOB_ROOT:-/home/ubuntu/frcmob}"
DEST="${FRCMOB_BACKUP_DIR:-/home/ubuntu/backups}"
KEEP="${FRCMOB_BACKUP_KEEP:-72}"
CONTAINER="${FRCMOB_POSTGRES_CONTAINER:-scouting-postgres}"
BACKEND="${FRCMOB_BACKEND_CONTAINER:-scouting-backend}"

env_value() {
  grep -E "^$1=" "$ROOT/.env" | tail -1 | cut -d= -f2- | tr -d '"'"'"
}

umask 077
mkdir -p "$DEST"
db_user=$(env_value LOCAL_POSTGRES_USER); db_user=${db_user:-frcmob}
db_name=$(env_value LOCAL_POSTGRES_DB); db_name=${db_name:-frcmob}

name="frcmob_$(date -u +%Y%m%dT%H%MZ).dump"
docker exec "$CONTAINER" pg_dump --format=custom --no-owner -U "$db_user" -d "$db_name" > "$DEST/$name"
tables=$(docker exec -i "$CONTAINER" pg_restore --list < "$DEST/$name" | grep -c 'TABLE DATA')
[ "$tables" -gt 0 ] || { echo "backup failed: $name has no table data" >&2; exit 1; }
chmod 700 "$DEST"
chmod 600 "$DEST/$name"

# Keep the newest $KEEP dumps (three days hourly); dumps from before the move age out after 14 days.
ls -1t "$DEST"/frcmob_*.dump 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -f
find "$DEST" -name 'neon_*.dump' -mtime +14 -delete
echo "backup ok $name tables=$tables size=$(du -h "$DEST/$name" | cut -f1)"

# What the dump holds, as a hash: the file itself differs every time (creation time in its
# header, and a random \restrict key). A failed read never matches, so it counts as changed.
content=$({ docker exec -i "$CONTAINER" pg_restore -f - < "$DEST/$name" || echo "unreadable $name"; } \
  | grep -vE '^\\(un)?restrict ' | sha256sum | cut -d' ' -f1)

# Files the database points at but doesn't hold: pit photos. Once a day, kept for a week. Same disk as the dumps, so this
# covers deletion and volume damage, not losing the VM.
media="frcmob_media_$(date -u +%Y%m%d).tar.gz"
if [ ! -f "$DEST/$media" ]; then
  dirs=$(docker exec "$BACKEND" sh -c 'cd /app/media && for d in pit_photos; do [ -d "$d" ] && echo "$d"; done' || true)
  if [ -n "$dirs" ]; then
    docker exec "$BACKEND" tar -C /app/media -czf - $dirs > "$DEST/$media.tmp"
    mv "$DEST/$media.tmp" "$DEST/$media"
    chmod 600 "$DEST/$media"
    ls -1t "$DEST"/frcmob_media_*.tar.gz 2>/dev/null | tail -n +8 | xargs -r rm -f
    echo "media ok $media size=$(du -h "$DEST/$media" | cut -f1)"
  fi
fi

# Pit photos off the VM too: rclone adds new ones to the Object Storage bucket. The VM
# signs in as itself (instance principal, no key on disk) and its policy lets it add and
# read but never delete or overwrite, so a compromised VM can't wipe the copy. Hourly is
# cheap: names are unique and only new photos upload. Full path because cron's PATH has
# no /usr/local/bin. A failure here must not stop the copies below.
rclone="${FRCMOB_RCLONE:-/usr/local/bin/rclone}"
remote="${FRCMOB_BACKUP_REMOTE:-oos:frcmob-media-backup}"
media_root=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/media"}}{{.Source}}{{end}}{{end}}' "$BACKEND" || true)
if [ ! -x "$rclone" ]; then
  echo "photos offsite skipped: $rclone not installed" >&2
elif [ -z "$media_root" ] || [ ! -d "$media_root/pit_photos" ]; then
  echo "photos offsite skipped: no pit_photos under the backend's media volume" >&2
elif "$rclone" copy "$media_root/pit_photos" "$remote/pit_photos" --immutable --log-level ERROR; then
  echo "photos offsite ok $(find "$media_root/pit_photos" -type f | wc -l | tr -d ' ') files"
else
  echo "photos offsite FAILED" >&2
fi

# The dump off the VM too, when the database has changed since the last one uploaded, and
# at least daily: the VM can't delete from the bucket, so its own lifecycle rule removes old
# dumps (docs/BACKEND_HOST.md), and an unchanged database must not age out with them.
uploaded="$DEST/.uploaded"
today=$(date -u +%Y%m%d)
offsite=ok
if [ "$(cat "$uploaded" 2>/dev/null)" = "$today $content" ]; then
  echo "dump offsite unchanged"
elif [ -x "$rclone" ] && "$rclone" copyto "$DEST/$name" "$remote/db/$name" --immutable --retries 1 --log-level ERROR; then
  echo "$today $content" > "$uploaded"
  echo "dump offsite ok $name"
else
  offsite=failed
  echo "dump offsite FAILED" >&2
fi

# Neon, once a day and only if the database changed since its last restore; every hour
# while uploads fail, so the newest off-site copy is never more than an hour behind.
# FRCMOB_NEON_NOW=1 restores regardless.
restored="$DEST/.neon_restored"
read -r last_day last_content 2>/dev/null < "$restored" || { last_day=; last_content=; }
if [ -z "${FRCMOB_NEON_NOW:-}" ]; then
  if [ "$last_content" = "$content" ]; then
    echo "neon unchanged"
    exit 0
  elif [ "$last_day" = "$today" ] && [ "$offsite" = ok ]; then
    echo "neon already restored today"
    exit 0
  fi
fi

# Neon's direct endpoint, never the "-pooler" one: pg_restore sets
# session state (search_path) that PgBouncer in transaction mode leaks onto shared
# connections; on 2026-09-26 a pg_dump through it hid every table from the app.
# One transaction, so Neon holds either the previous copy or this one, never half.
neon=$(env_value NEON_BACKUP_URL | sed -e 's#postgresql+psycopg://#postgresql://#' -e 's#-pooler\.#.#')
if [ -z "$neon" ]; then
  echo "neon skipped: NEON_BACKUP_URL not set" >&2
  exit 0
fi
case "$neon" in *-pooler.*) echo "neon refused: still pointed at the Neon pooler" >&2; exit 1 ;; esac
pg_env_file=$(mktemp "$DEST/.neon-env.XXXXXXXX")
trap 'rm -f "$pg_env_file"' EXIT HUP INT TERM
printf '%s' "$neon" | python3 -c '
import sys
from urllib.parse import parse_qs, unquote, urlsplit

url = urlsplit(sys.stdin.read())
if url.scheme not in {"postgres", "postgresql"} or not url.hostname or not url.username or not url.path.strip("/"):
    raise SystemExit("neon refused: invalid Neon connection URL")
query = parse_qs(url.query)
fields = {
    "PGHOST": url.hostname,
    "PGPORT": str(url.port or 5432),
    "PGUSER": unquote(url.username),
    "PGPASSWORD": unquote(url.password or ""),
    "PGDATABASE": unquote(url.path.lstrip("/")),
    "PGSSLMODE": query.get("sslmode", ["require"])[-1],
}
if "channel_binding" in query:
    fields["PGCHANNELBINDING"] = query["channel_binding"][-1]
for key, value in fields.items():
    if "\n" in value or "\r" in value:
        raise SystemExit("neon refused: invalid Neon connection field")
    print(f"{key}={value}")
' > "$pg_env_file"
docker run --rm --env-file "$pg_env_file" -e BACKUP_NAME="$name" -v "$DEST:/backup:ro" postgres:17 \
  sh -c 'pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --dbname="$PGDATABASE" "/backup/$BACKUP_NAME"'
echo "$today $content" > "$restored"
echo "neon ok $name"
