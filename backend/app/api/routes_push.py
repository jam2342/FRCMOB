# API routes for Web Push notification subscriptions.

import hashlib
import logging
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import models
from app.db.session import get_db
from app.services.cache import get_cache
from app.services.push.sender import (
    push_configured,
    push_endpoint_allowed,
    push_unavailable_reason,
    send_web_push,
)
from app.services.push.subscriptions import (
    admit_new_subscription,
    lock_subscription_admission,
    purge_expired_subscriptions,
    valid_subscription_keys,
)
from app.services.team_utils import EVENT_KEY_RE, stored_team_key
from app.services.workspaces import resolve_workspace_actor

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/push", tags=["push"])

MAX_TEAMS_PER_SUBSCRIPTION = 30
TEST_SENDS_PER_WINDOW = 3
TEST_SEND_WINDOW_SEC = 600

def _normalize_team_keys(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    cleaned: list[str] = []
    for item in raw[:MAX_TEAMS_PER_SUBSCRIPTION]:
        team_key = stored_team_key(item)
        # Alerts compare lowercase keys, so a B team is kept as frc100b.
        if team_key and team_key.lower() not in cleaned:
            cleaned.append(team_key.lower())
    return cleaned

def _normalize_prefs(raw: Any) -> dict[str, Any]:
    prefs = raw if isinstance(raw, dict) else {}
    try:
        lead = int(prefs.get("match_lead_minutes") or settings.push_match_lead_minutes_default)
    except (TypeError, ValueError):
        lead = int(settings.push_match_lead_minutes_default)
    return {
        "match_lead_minutes": max(1, min(lead, 60)),
        "shift_alerts": bool(prefs.get("shift_alerts")),
        "scout_profile": str(prefs.get("scout_profile") or "").strip()[:40],
        "room_key": str(prefs.get("room_key") or "").strip().lower()[:48],
    }

def _serialize_subscription(row: models.PushSubscription) -> dict[str, Any]:
    return {
        "id": row.id,
        "endpoint": row.endpoint,
        "event_key": row.event_key,
        "team_keys": row.team_keys if isinstance(row.team_keys, list) else [],
        # member_key binds alerts to a member server-side; it never goes back out.
        "prefs": {k: v for k, v in (row.prefs or {}).items() if k != "member_key"} if isinstance(row.prefs, dict) else {},
        "enabled": bool(row.enabled),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }

def _load_by_endpoint(db: Session, endpoint: str) -> models.PushSubscription | None:
    return db.execute(
        select(models.PushSubscription).where(models.PushSubscription.endpoint == endpoint)
    ).scalar_one_or_none()

class PushSubscribeRequest(BaseModel):
    endpoint: str = Field(max_length=1024)
    keys: dict[str, str] = Field(default_factory=dict, max_length=2)
    event_key: str | None = Field(default=None, max_length=48)
    team_keys: list[str] = Field(default_factory=list, max_length=MAX_TEAMS_PER_SUBSCRIPTION)
    prefs: dict[str, Any] = Field(default_factory=dict, max_length=8)

class PushEndpointRequest(BaseModel):
    endpoint: str = Field(max_length=1024)

@router.get("/public-key")
def get_public_key():
    if not push_configured():
        return {
            "ok": False,
            "configured": False,
            "detail": push_unavailable_reason(),
            "public_key": None,
        }
    return {
        "ok": True,
        "configured": True,
        "public_key": str(settings.vapid_public_key).strip(),
    }

def _bind_shift_alerts(prefs: dict[str, Any], request: Request, db: Session) -> dict[str, Any]:
    # Shift alerts reveal a team's scouting assignments, so they belong to a current
    # member of the workspace that owns the room, under that member's own name.
    if not prefs["shift_alerts"] and not prefs["room_key"]:
        return prefs
    actor = resolve_workspace_actor(request, db)
    room = db.get(models.ScoutingRoom, prefs["room_key"]) if prefs["room_key"] else None
    if actor is None or room is None or room.workspace_id != actor.workspace_id:
        raise HTTPException(status_code=403, detail="Shift alerts need your team workspace and one of its rooms.")
    return prefs | {"scout_profile": actor.member.display_name, "member_key": actor.member.member_key}

@router.post("/subscribe")
def subscribe(payload: PushSubscribeRequest, request: Request, db: Session = Depends(get_db)):
    endpoint = str(payload.endpoint or "").strip()
    if not push_endpoint_allowed(endpoint):
        raise HTTPException(status_code=400, detail="Invalid push endpoint")
    keys = payload.keys if isinstance(payload.keys, dict) else {}
    if not valid_subscription_keys(keys):
        raise HTTPException(status_code=400, detail="Invalid subscription encryption keys")
    p256dh, auth = keys["p256dh"], keys["auth"]

    event_key = str(payload.event_key or "").strip().lower() or None
    if event_key and not EVENT_KEY_RE.fullmatch(event_key):
        raise HTTPException(status_code=400, detail="Invalid event key")
    if event_key and db.get(models.Event, event_key) is None:
        raise HTTPException(status_code=503, detail="This event's notification data is not available yet.")

    prefs = _bind_shift_alerts(_normalize_prefs(payload.prefs), request, db)
    member = resolve_workspace_actor(request, db)
    lock_subscription_admission(db)
    purge_expired_subscriptions(db)
    row = _load_by_endpoint(db, endpoint)
    if row is None:
        admit_new_subscription(db, workspace_id=member.workspace_id if member is not None else None)
        row = models.PushSubscription(
            endpoint=endpoint,
            keys={"p256dh": p256dh, "auth": auth},
            event_key=event_key,
            team_keys=_normalize_team_keys(payload.team_keys),
            prefs=prefs,
            enabled=True,
            notified={},
        )
        db.add(row)
    else:
        row.keys = {"p256dh": p256dh, "auth": auth}
        row.event_key = event_key
        row.team_keys = _normalize_team_keys(payload.team_keys)
        row.prefs = prefs
        row.enabled = True
        row.failure_count = 0
        row.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(row)
    return {"ok": True, "subscription": _serialize_subscription(row)}

@router.post("/unsubscribe")
def unsubscribe(payload: PushEndpointRequest, db: Session = Depends(get_db)):
    endpoint = str(payload.endpoint or "").strip()
    row = _load_by_endpoint(db, endpoint)
    if row is not None:
        db.delete(row)
        db.commit()
    return {"ok": True}

def _test_send_allowed(endpoint: str) -> bool:
    # A test ping is a button press, not a loop: a few per subscription per window.
    client = get_cache().redis_client
    if client is None:
        return True
    key = "push:test:" + hashlib.sha256(endpoint.encode("utf-8")).hexdigest()[:32]
    try:
        count = client.incr(key)
        if count == 1:
            client.expire(key, TEST_SEND_WINDOW_SEC)
        return int(count) <= TEST_SENDS_PER_WINDOW
    except Exception:
        logger.warning("push test rate limit unavailable", exc_info=True)
        return True

@router.post("/test")
def send_test(payload: PushEndpointRequest, db: Session = Depends(get_db)):
    if not push_configured():
        raise HTTPException(status_code=503, detail=push_unavailable_reason() or "Push not configured")
    endpoint = str(payload.endpoint or "").strip()
    row = _load_by_endpoint(db, endpoint)
    if row is None:
        raise HTTPException(status_code=404, detail="Subscription not found")
    if not _test_send_allowed(endpoint):
        raise HTTPException(status_code=429, detail="Test sent a moment ago. Try again in a few minutes.")
    ok = send_web_push(
        db,
        row,
        {
            "title": "FRCMOB notifications enabled",
            "body": "You will get alerts before your favorite teams play.",
            "tag": "test",
            "url": "/settings",
        },
    )
    db.commit()
    if not ok:
        raise HTTPException(status_code=502, detail="Push delivery failed")
    return {"ok": True}
