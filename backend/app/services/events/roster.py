# An event and its teams, from TBA into the database. The scheduled ingest and a page opened
# before any ingest both write here, so a team always gets the same key.
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import sanitize_external_error
from app.db import models
from app.services.seasons import current_season, season_of
from app.services.team_utils import stored_team_key, team_number_from_team_key
from app.tba.client import TBAClient


def _place(payload: dict[str, Any]) -> dict[str, Any]:
    return {field: payload.get(field) for field in ("city", "state_prov", "country")}


def write_event(db: Session, event_key: str, payload: dict[str, Any]) -> None:
    year = payload.get("year")
    db.merge(
        models.Event(
            event_key=event_key,
            name=str(payload.get("name") or "").strip() or event_key,
            year=year if isinstance(year, int) and year else season_of(event_key) or current_season(),
        )
    )
    db.merge(models.EventProfile(event_key=event_key, **_place(payload)))


def write_teams(db: Session, teams: list[Any]) -> set[str]:
    written = set()
    keys = [stored_team_key(team["key"]) or team["key"].strip() for team in teams if isinstance(team, dict) and isinstance(team.get("key"), str)]
    # Loaded so the merges below find them without a query each.
    _stored = (
        db.query(models.Team).filter(models.Team.team_key.in_(keys)).all(),
        db.query(models.TeamProfile).filter(models.TeamProfile.team_key.in_(keys)).all(),
    )
    for team in teams:
        raw_key = team.get("key") if isinstance(team, dict) else None
        if not isinstance(raw_key, str) or not raw_key.strip():
            continue
        team_key = stored_team_key(raw_key) or raw_key.strip()
        number, rookie_year = team.get("team_number"), team.get("rookie_year")
        db.merge(
            models.Team(
                team_key=team_key,
                team_number=number if isinstance(number, int) else team_number_from_team_key(team_key),
                nickname=team.get("nickname"),
                rookie_year=rookie_year if isinstance(rookie_year, int) else None,
            )
        )
        db.merge(models.TeamProfile(team_key=team_key, **_place(team)))
        written.add(team_key)
    return written


def fetch_roster_if_missing(db: Session, event_key: str) -> tuple[models.Event | None, bool, str | None]:
    # (the event if we have one, whether TBA was read, why it couldn't be).
    event = db.get(models.Event, event_key)
    has_teams = db.query(models.EventTeam.team_key).filter(models.EventTeam.event_key == event_key).first() is not None
    if event is not None and has_teams:
        return event, False, None
    if settings.public_readonly_mode:
        return event, False, "public_mode"
    if not settings.tba_auth_key:
        return event, False, "tba_not_configured"

    try:
        tba = TBAClient()
        event_payload = tba.event(event_key)
        teams_payload = tba.event_teams(event_key)
    except Exception as exc:
        return event, False, sanitize_external_error(exc, default="TBA roster fetch failed.")
    if not isinstance(event_payload, dict) or not isinstance(teams_payload, list):
        return event, False, "invalid_tba_payload"

    try:
        write_event(db, event_key, event_payload)
        team_keys = write_teams(db, teams_payload)
        db.flush()
        for team_key in team_keys:
            db.merge(models.EventTeam(event_key=event_key, team_key=team_key))
        db.commit()
    except Exception as exc:
        db.rollback()
        return event, False, sanitize_external_error(exc, default="Roster upsert failed.")
    return db.get(models.Event, event_key), True, None
