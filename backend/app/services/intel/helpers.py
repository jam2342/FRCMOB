# Keys, storage and sessions for cached intel payloads (Redis, then the snapshot table).
from __future__ import annotations

import json
import time
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.cache import get_async_cache
from app.services.team_utils import typed_team_key

TEAM_INTEL_CACHE_VERSION = "v1"
TEAM_INTEL_CACHE_TTL_SEC = max(20, settings.team_intel_cache_ttl_sec)
EVENT_INTEL_CACHE_TTL_SEC = max(20, settings.event_intel_cache_ttl_sec)

def cache_key(scope: str, token: str) -> str:
    return f"intel:{TEAM_INTEL_CACHE_VERSION}:{scope}:{token.lower()}"

def team_intel_cache_token(
    *,
    team_key: str,
    event_key: str | None,
    preferred_year: int,
    fallback_year: int,
    include_tba: bool,
    allow_season_fallback: bool,
    auto_heal_ratings: bool,
) -> str:
    normalized_team_key = typed_team_key(team_key)
    normalized_event_key = (
        event_key.strip().lower()
        if isinstance(event_key, str) and event_key.strip()
        else "-"
    )
    return (
        f"{normalized_team_key}|{normalized_event_key}|{preferred_year}|{fallback_year}|"
        f"tba={int(include_tba)}|sb=0|"
        f"fallback={int(allow_season_fallback)}|heal={int(auto_heal_ratings)}"
    )

def event_intel_cache_token(
    *,
    event_key: str,
    include_tba: bool,
    auto_heal_ratings: bool,
    include_season_fallback: bool,
    include_rating_details: bool,
    include_rating_signals: bool,
) -> str:
    normalized_event_key = event_key.strip().lower()
    return (
        f"{normalized_event_key}|tba={int(include_tba)}|sb=0|"
        f"heal={int(auto_heal_ratings)}|fallback={int(include_season_fallback)}|"
        f"rd={int(include_rating_details)}|rs={int(include_rating_signals)}"
    )

def with_own_session(db: Session, fn, *args, **kwargs):
    # For the async intel routes: a database step runs in a worker thread on a short
    # session of its own, closed before the route awaits anything else. The request's
    # session must never hold a pooled connection across an await: the route would
    # then wait for a free thread or connection while holding one, and under load every
    # connection ended up held by routes waiting on threads that waited on connections.
    # Nothing expires on commit, so returned rows stay readable once it closes.
    if not hasattr(db, "get_bind"):
        return fn(db, *args, **kwargs)
    own = Session(bind=db.get_bind(), autoflush=False, expire_on_commit=False)
    try:
        return fn(own, *args, **kwargs)
    finally:
        own.close()


async def read_cached_payload(key: str) -> tuple[dict[str, Any] | None, int | None]:
    raw = await get_async_cache().get(key)
    try:
        envelope = json.loads(raw or "null")
    except ValueError:
        return None, None
    if not isinstance(envelope, dict) or not isinstance(envelope.get("payload"), dict):
        return None, None
    generated = envelope.get("generated_unix")
    return envelope["payload"], max(0, int(time.time()) - generated) if isinstance(generated, int) else None


async def write_cached_payload(key: str, payload: dict[str, Any], ttl_sec: int) -> None:
    envelope = {"generated_unix": int(time.time()), "payload": payload}
    await get_async_cache().set(key, json.dumps(envelope, default=str), ttl=ttl_sec)
