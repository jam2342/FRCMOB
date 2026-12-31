# What several routes ask of a request before their own work.
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.db import models
from app.services.team_utils import EVENT_KEY_RE, stored_team_key

# A team as someone types it into a link: "254", "frc254" or a B team's "100B".
TEAM_PATTERN = r"^(?i:frc)?\d{1,5}[A-Za-z]?$"


def event_or_404(db: Session, raw: str) -> models.Event:
    event_key = raw.strip().lower()
    event = db.get(models.Event, event_key)
    if event is None:
        raise HTTPException(status_code=404, detail=f"Event {event_key} not found")
    return event


def event_key_or_400(raw: str | None) -> str:
    event_key = str(raw or "").strip().lower()
    if not EVENT_KEY_RE.fullmatch(event_key):
        raise HTTPException(status_code=400, detail="Invalid event key")
    return event_key


def team_key_or_400(raw: str | None) -> str:
    team_key = stored_team_key(raw)
    if team_key is None:
        raise HTTPException(status_code=400, detail="Invalid team key")
    return team_key
