# Team search, and the intel behind Team Center and Event Center. The payloads themselves are
# built in services/intel/team_payload.py; this is the cached way to them.
from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import String, cast, func, or_
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.season_config import CURRENT_SEASON_YEAR, PREVIOUS_SEASON_YEAR
from app.core.security import require_admin_access
from app.db import models
from app.db.session import close_db_before_response, get_db
from app.api.schemas import TeamSearchResponse
from app.services.intel import team_payload
from app.services.intel.helpers import (
    EVENT_INTEL_CACHE_TTL_SEC,
    TEAM_INTEL_CACHE_TTL_SEC,
    cache_key,
    event_intel_cache_token,
    read_cached_payload,
    team_intel_cache_token,
    with_own_session,
    write_cached_payload,
)
from app.services.team_utils import EVENT_KEY_RE, typed_team_key
from app.services.intel.snapshots import read_snapshot, write_snapshot
from app.tba.client import TBAClient

router = APIRouter(tags=["teams"])
logger = logging.getLogger(__name__)


# The intel handlers are async (Redis cache, parallel builders), so every database step
# goes to the threadpool on its own short session (with_own_session). A query run
# on the event loop waits there for a pooled connection while the threads holding
# those connections wait on the loop (room routes hop back to it): under event-day
# load that deadlocked a worker until the pool timed out.
def _store_snapshot(db: Session, **kwargs) -> None:
    try:
        write_snapshot(db, **kwargs)
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning("teams.%s_intel snapshot write failed key=%s error=%s", kwargs["scope"], kwargs["snapshot_key"], exc)


async def _cached_intel(
    db: Session,
    *,
    scope: str,
    token: str,
    ttl_sec: int,
    refresh: bool,
    build: Callable[[], Awaitable[dict[str, Any]]],
    event_key: str | None,
    team_key: str | None,
) -> dict[str, Any]:
    # The prebuilt snapshot, else the Redis copy, else built now and kept in both.
    key = cache_key(scope, token)

    def answer(payload: dict[str, Any], *, hit: bool, age_sec: int | None) -> dict[str, Any]:
        return {**payload, "cache": {"key": key, "hit": hit, "age_sec": age_sec or 0, "ttl_sec": ttl_sec}}

    if not refresh:
        payload, age_sec = await run_in_threadpool(with_own_session, db, read_snapshot, snapshot_key=key)
        if payload is None:
            payload, age_sec = await read_cached_payload(key)
        if payload is not None:
            return answer(payload, hit=True, age_sec=age_sec)

    payload = await build()
    await write_cached_payload(key, payload, ttl_sec)
    await run_in_threadpool(
        with_own_session,
        db,
        _store_snapshot,
        snapshot_key=key,
        scope=scope,
        payload=payload,
        ttl_sec=ttl_sec,
        event_key=event_key,
        team_key=team_key,
    )
    return answer(payload, hit=False, age_sec=0)



@router.get("/search", response_model=TeamSearchResponse)
@close_db_before_response
def search_teams(
    q: str,
    limit: int = 25,
    # Off unless asked for: it's one blocking TBA call per result (up to 75).
    include_event_registrations: bool = False,
    preferred_year: int = CURRENT_SEASON_YEAR,
    fallback_year: int = PREVIOUS_SEASON_YEAR,
    db: Session = Depends(get_db),
):
    query = q.strip().lower()
    if not query:
        return {"ok": True, "query": q, "count": 0, "teams": []}

    capped_limit = max(1, min(limit, 80))
    pattern = f"%{query}%"

    findings_counts_subquery = (
        db.query(
            models.TeamMatchFinding.team_key.label("team_key"),
            func.count(models.TeamMatchFinding.id).label("analyzed_matches"),
        )
        .group_by(models.TeamMatchFinding.team_key)
        .subquery()
    )

    # For numeric queries use prefix match on team_number ("118" -> 118, 1180 but NOT 10118)
    if query.isdigit():
        number_filter = or_(
            models.Team.team_number == int(query),
            cast(models.Team.team_number, String).like(f"{query}%"),
        )
    else:
        number_filter = cast(models.Team.team_number, String).like(pattern)

    rows = (
        db.query(models.Team, findings_counts_subquery.c.analyzed_matches, models.TeamProfile)
        .outerjoin(
            findings_counts_subquery,
            findings_counts_subquery.c.team_key == models.Team.team_key,
        )
        .outerjoin(models.TeamProfile, models.TeamProfile.team_key == models.Team.team_key)
        .filter(
            or_(
                func.lower(models.Team.team_key).like(pattern),
                func.lower(func.coalesce(models.Team.nickname, "")).like(pattern),
                number_filter,
            )
        )
        .order_by(models.Team.team_number.asc())
        .limit(capped_limit)
        .all()
    )

    teams_by_key: dict[str, dict] = {}
    for team, analyzed_matches, team_profile in rows:
        teams_by_key[team.team_key] = {
            "team_key": team.team_key,
            "team_number": team.team_number,
            "nickname": team.nickname,
            "analyzed_matches": int(analyzed_matches or 0),
            "source": "local",
            "country": team_profile.country if team_profile else None,
            "state": team_profile.state_prov if team_profile else None,
        }

    def _rank(item: dict) -> tuple[int, int]:
        team_key = str(item["team_key"]).lower()
        number_str = str(item["team_number"])
        nickname = str(item.get("nickname") or "").lower()
        if query == team_key or query == number_str:
            return (0, item["team_number"])
        if team_key.startswith(query) or number_str.startswith(query):
            return (1, item["team_number"])
        if nickname.startswith(query):
            return (2, item["team_number"])
        return (3, item["team_number"])

    teams = sorted(teams_by_key.values(), key=_rank)[:capped_limit]

    tba: TBAClient | None = None
    if include_event_registrations and settings.tba_auth_key:
        tba = TBAClient()

    if include_event_registrations:
        for team_item in teams:
            selected_year, registered_events, source = team_payload.team_registered_events(
                db=db,
                team_key=str(team_item["team_key"]),
                preferred_year=preferred_year,
                fallback_year=fallback_year,
                tba=tba,
            )
            team_item["registration_year"] = selected_year
            team_item["registered_events"] = registered_events
            team_item["registered_events_count"] = len(registered_events)
            team_item["registered_events_source"] = source
    else:
        for team_item in teams:
            team_item["registration_year"] = None
            team_item["registered_events"] = []
            team_item["registered_events_count"] = 0
            team_item["registered_events_source"] = "disabled"

    return {
        "ok": True,
        "query": q,
        "count": len(teams),
        "teams": teams,
    }

@router.get("/{team_key}/intel")
async def get_team_intel(
    team_key: str,
    request: Request,
    event_key: str | None = None,
    preferred_year: int = CURRENT_SEASON_YEAR,
    fallback_year: int = PREVIOUS_SEASON_YEAR,
    include_tba: bool = True,
    allow_season_fallback: bool = True,
    auto_heal_ratings: bool = False,
    refresh: bool = False,
    db: Session = Depends(get_db),
):
    normalized_team_key = typed_team_key(team_key)
    # A junk key like "-" would share the no-event cache slot and blank the public page.
    if isinstance(event_key, str):
        event_key = event_key.strip().lower() or None
    if event_key is not None and not EVENT_KEY_RE.fullmatch(event_key):
        raise HTTPException(status_code=422, detail="Invalid event key.")
    if refresh or auto_heal_ratings:
        require_admin_access(request, "Team intel refresh/auto-heal")
    options = {
        "team_key": normalized_team_key,
        "event_key": event_key,
        "preferred_year": preferred_year,
        "fallback_year": fallback_year,
        "include_tba": include_tba,
        "allow_season_fallback": allow_season_fallback,
        "auto_heal_ratings": auto_heal_ratings,
    }
    return await _cached_intel(
        db,
        scope="team",
        token=team_intel_cache_token(**options),
        ttl_sec=TEAM_INTEL_CACHE_TTL_SEC,
        refresh=refresh,
        build=lambda: team_payload.build_team_intel_payload(db=db, **options),
        event_key=event_key,
        team_key=normalized_team_key,
    )


@router.get("/event/{event_key}/intel")
async def get_event_teams_intel(
    event_key: str,
    request: Request,
    include_tba: bool = True,
    auto_heal_ratings: bool = False,
    include_season_fallback: bool = True,
    include_rating_details: bool = False,
    include_rating_signals: bool = False,
    refresh: bool = False,
    db: Session = Depends(get_db),
):
    normalized_event_key = event_key.strip().lower()
    if refresh or auto_heal_ratings:
        require_admin_access(request, "Event intel refresh/auto-heal")
    options = {
        "event_key": normalized_event_key,
        "include_tba": include_tba,
        "auto_heal_ratings": auto_heal_ratings,
        "include_season_fallback": include_season_fallback,
        "include_rating_details": include_rating_details,
        "include_rating_signals": include_rating_signals,
    }
    return await _cached_intel(
        db,
        scope="event",
        token=event_intel_cache_token(**options),
        ttl_sec=EVENT_INTEL_CACHE_TTL_SEC,
        refresh=refresh,
        build=lambda: team_payload.build_event_teams_intel_payload(db=db, **options),
        event_key=normalized_event_key,
        team_key=None,
    )
