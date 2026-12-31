# Scheduled job: notify subscribers before their favorite teams play and
# before their scouting shifts start.
#
# Dedupe: each subscription keeps a `notified` map of alert keys it already
# received, so the tick is safe to run every minute.

import logging
import time
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import models
from app.services.events.match_times import refresh_match_times
from app.services.push.sender import push_configured, send_web_push
from app.services.push.subscriptions import purge_expired_subscriptions, subscription_ceiling
from app.services.utils import match_label
from app.tba.client import TBAClient

logger = logging.getLogger(__name__)

# Never look further out than this, regardless of subscriber preferences.
MAX_LEAD_SEC = 60 * 60
# Keep only this many dedupe keys per subscription.
MAX_NOTIFIED_KEYS = 300
# Bound upstream work, including fields running up to a day late or an hour early.
MAX_EVENTS_PER_TICK = 20
MAX_MATCHES_PER_EVENT = 100
MAX_SCHEDULE_DELAY_SEC = 24 * 60 * 60
EARLY_START_LOOKAHEAD_SEC = 60 * 60


def _shift_alerts_still_allowed(db, prefs: dict, room_key: str) -> bool:
    # The subscriber must still be a member of the workspace that owns the room;
    # a removed scout stops getting their old team's assignments.
    member_key = str(prefs.get("member_key") or "")
    if not member_key:
        return False
    member = db.execute(
        select(models.TeamWorkspaceMember).where(models.TeamWorkspaceMember.member_key == member_key)
    ).scalar_one_or_none()
    room = db.get(models.ScoutingRoom, room_key)
    return bool(member and member.removed_at is None and room and room.workspace_id == member.workspace_id)

def _minutes_until(match_time: int, now_ts: int) -> int:
    return max(0, round((match_time - now_ts) / 60))

def _prune_notified(notified: dict[str, Any]) -> dict[str, Any]:
    if len(notified) <= MAX_NOTIFIED_KEYS:
        return notified
    # Keep the most recently added keys (values are ISO timestamps).
    ordered = sorted(notified.items(), key=lambda item: str(item[1]))
    return dict(ordered[-MAX_NOTIFIED_KEYS:])

def run_match_alert_tick(db: Session) -> dict[str, Any]:
    purge_expired_subscriptions(db)
    if not push_configured():
        db.commit()
        return {"ok": True, "skipped": "push not configured"}

    now_ts = int(time.time())
    expected_start = func.coalesce(models.Match.predicted_time, models.Match.time)
    # Subscriber-controlled event strings must never cause upstream requests.
    # Only ingested local events with a relevant unstarted match can be refreshed.
    subscribed_events = select(models.PushSubscription.event_key).where(
        models.PushSubscription.enabled.is_(True),
        models.PushSubscription.event_key.isnot(None),
    )
    low, high = now_ts - MAX_SCHEDULE_DELAY_SEC, now_ts + MAX_LEAD_SEC + EARLY_START_LOOKAHEAD_SEC
    event_keys = db.execute(
        select(models.Match.event_key)
        .join(models.Event, models.Event.event_key == models.Match.event_key)
        .where(
            models.Match.event_key.in_(subscribed_events),
            models.Match.actual_time.is_(None),
            or_(models.Match.time.between(low, high), models.Match.predicted_time.between(low, high)),
        )
        .group_by(models.Match.event_key)
        .order_by(func.min(func.abs(expected_start - now_ts)), models.Match.event_key)
        .limit(MAX_EVENTS_PER_TICK)
    ).scalars().all()
    if not event_keys:
        db.commit()
        return {"ok": True, "subscriptions": 0, "sent": 0}
    subs = db.execute(
        select(models.PushSubscription).where(
            models.PushSubscription.enabled.is_(True),
            models.PushSubscription.event_key.in_(event_keys),
        ).order_by(models.PushSubscription.id).limit(subscription_ceiling())
    ).scalars().all()
    if not subs:
        db.commit()
        return {"ok": True, "subscriptions": 0, "sent": 0}

    subs_by_event: dict[str, list[models.PushSubscription]] = {}
    for sub in subs:
        event_key = str(sub.event_key or "").strip().lower()
        if event_key:
            subs_by_event.setdefault(event_key, []).append(sub)

    sent_count = 0
    for event_key, event_subs in subs_by_event.items():
        horizon_ts = now_ts + MAX_LEAD_SEC
        # Fields run late (or early): alert on TBA's predicted start when there is one.
        try:
            refresh_match_times(db, event_key=event_key, tba_matches=TBAClient().event_matches(event_key))
        except Exception:
            db.rollback()
            logger.warning("push.match_times_refresh_failed event=%s", event_key, exc_info=True)
        matches = db.execute(
            select(models.Match).where(
                models.Match.event_key == event_key,
                models.Match.actual_time.is_(None),
                expected_start.isnot(None),
                expected_start >= now_ts - 300,
                expected_start <= horizon_ts,
            ).order_by(expected_start, models.Match.match_key).limit(MAX_MATCHES_PER_EVENT)
        ).scalars().all()
        if not matches:
            continue

        match_keys = [match.match_key for match in matches]
        match_team_rows = db.execute(
            select(models.MatchTeam).where(models.MatchTeam.match_key.in_(match_keys))
        ).scalars().all()
        teams_by_match: dict[str, list[models.MatchTeam]] = {}
        for row in match_team_rows:
            teams_by_match.setdefault(row.match_key, []).append(row)

        for sub in event_subs:
            prefs = sub.prefs if isinstance(sub.prefs, dict) else {}
            try:
                lead_minutes = int(prefs.get("match_lead_minutes") or settings.push_match_lead_minutes_default)
            except (TypeError, ValueError):
                lead_minutes = settings.push_match_lead_minutes_default
            lead_sec = max(60, min(lead_minutes * 60, MAX_LEAD_SEC))
            favorite_teams = {
                str(team).strip().lower()
                for team in (sub.team_keys if isinstance(sub.team_keys, list) else [])
                if str(team).strip()
            }
            notified = dict(sub.notified) if isinstance(sub.notified, dict) else {}
            changed = False

            # Membership and this scout's assignments are the same for every match in
            # the window, so check and load them once per subscriber (not per match).
            room_key = str(prefs.get("room_key") or "").strip().lower()
            scout_profile = str(prefs.get("scout_profile") or "").strip().lower()
            shift_alerts = bool(prefs.get("shift_alerts")) and bool(room_key) and bool(scout_profile)
            if shift_alerts and not _shift_alerts_still_allowed(db, prefs, room_key):
                shift_alerts = False
            assignment_by_match: dict[str, models.ScoutingRoomAssignment] = {}
            if shift_alerts:
                for assignment in db.execute(
                    select(models.ScoutingRoomAssignment).where(
                        models.ScoutingRoomAssignment.room_key == room_key,
                        models.ScoutingRoomAssignment.match_key.in_(match_keys),
                        models.ScoutingRoomAssignment.assigned_scout_profile_norm == scout_profile,
                    )
                ).scalars():
                    assignment_by_match.setdefault(assignment.match_key, assignment)

            for match in matches:
                match_time = int(match.predicted_time or match.time or 0)
                if not (now_ts <= match_time <= now_ts + lead_sec):
                    continue
                label = match_label(match.comp_level, match.set_number, match.match_number)
                minutes = _minutes_until(match_time, now_ts)
                slots = teams_by_match.get(match.match_key, [])

                # Favorite-team alerts.
                for slot in slots:
                    team_key = str(slot.team_key or "").strip().lower()
                    if team_key not in favorite_teams:
                        continue
                    dedupe_key = f"team:{match.match_key}:{team_key}"
                    if dedupe_key in notified:
                        continue
                    team_number = team_key.removeprefix("frc")
                    outcome = send_web_push(
                        db,
                        sub,
                        {
                            "title": f"Team {team_number} plays soon",
                            "body": f"{label} starts in ~{minutes} min ({slot.alliance} alliance).",
                            "tag": dedupe_key,
                            "url": f"/match-center?event={event_key}",
                        },
                    )
                    if outcome == "unavailable":
                        continue  # not marked, so the next tick tries again
                    notified[dedupe_key] = now_ts
                    changed = True
                    if outcome == "sent":
                        sent_count += 1

                # Scouting shift alerts.
                if shift_alerts:
                    dedupe_key = f"shift:{match.match_key}"
                    if dedupe_key not in notified:
                        assignment = assignment_by_match.get(match.match_key)
                        if assignment is not None:
                            team_number = str(assignment.team_key or "").removeprefix("frc")
                            outcome = send_web_push(
                                db,
                                sub,
                                {
                                    "title": "Scouting shift coming up",
                                    "body": f"You scout team {team_number} in {label} (~{minutes} min).",
                                    "tag": dedupe_key,
                                    "url": "/scouting/assignments",
                                },
                            )
                            if outcome != "unavailable":
                                notified[dedupe_key] = now_ts
                                changed = True
                            if outcome == "sent":
                                sent_count += 1

            if changed:
                sub.notified = _prune_notified(notified)
        # Per event: the rollback above, for a later event TBA can't answer, used to undo
        # these marks and send the same alerts again every minute.
        db.commit()

    db.commit()
    return {"ok": True, "subscriptions": len(subs), "sent": sent_count}
