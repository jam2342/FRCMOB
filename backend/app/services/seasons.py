# Which season an event belongs to, and what the app can say about it.
#
# - current: the season the game config is for (live ratings, predictions, forecasts).
# - rated: the season has a rating baseline (ratings/constants.py SEASON_BASELINES).
#   Earlier seasons have results but no FRCMOB ratings or predictions.
# - frozen: finished and read-only (scripts/freeze_season.py). Its stored ratings are
#   never recomputed and its pages read archived predictions, so nothing rebuilds a
#   past season in memory.
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.db import models

# The game each season was played with; add the new one at kickoff (SEASON_TRANSITION.md).
SEASON_GAMES: dict[int, str] = {
    2022: "RAPID REACT",
    2023: "CHARGED UP",
    2024: "CRESCENDO",
    2025: "REEFSCAPE",
    2026: "REBUILT",
    2027: "BIOCORE",
}


def season_of(event_key: str) -> int | None:
    head = str(event_key or "").strip()[:4]
    return int(head) if len(head) == 4 and head.isdigit() else None


def current_season() -> int:
    from app.services.scouting_rooms.scope import active_game_season_year

    return int(active_game_season_year())


def is_rated(season: int | None) -> bool:
    from app.services.ratings.constants import SEASON_BASELINES

    if season is None:
        return False
    if int(season) in SEASON_BASELINES:
        return True
    from app.services.ratings.state_serving import declared
    return declared(season)


def is_frozen(db: Session, season: int | None) -> bool:
    return season is not None and db.get(models.FrozenSeason, int(season)) is not None


def season_info(db: Session, season: int | None) -> dict[str, Any]:
    current = current_season()
    return {
        "season": season,
        "game": SEASON_GAMES.get(int(season)) if season is not None else None,
        "current": season == current,
        "rated": is_rated(season),
        "frozen": is_frozen(db, season),
        "model": _model_note(db, season),
    }


def _model_note(db: Session, season: int | None) -> dict[str, Any] | None:
    # "Model updated 9 Mar, tuned on 6,214 matches" for a season rated by the state recipe.
    from app.services.ratings.state_serving import active_version, declared
    if season is None or not declared(season):
        return None
    row = active_version(db, season)
    if row is None:
        return None
    updated = row.activated_at or row.created_at
    return {"version": row.id, "updated_at": updated.isoformat() if updated else None,
            "fitted_through": row.fitted_through.isoformat() if row.fitted_through else None,
            "matches": row.matches, "provisional": row.recipe == "state-map-total-bootstrap-v1"}


def live_model_allowed(db: Session, season: int | None) -> bool:
    # Pages may run the team model for this season: it is rated and not frozen.
    return is_rated(season) and not is_frozen(db, season)


def freeze_season(db: Session, season: int, *, allow_current: bool = False, note: str | None = None) -> dict[str, Any]:
    # Archive every match prediction of `season` as the schedule serves it now, then mark
    # the season frozen. Run once at the next season's kickoff (scripts/freeze_season.py).
    from app.api.routes_events import get_event_schedule_with_synergy

    season = int(season)
    if is_frozen(db, season):
        return {"ok": True, "season": season, "status": "already_frozen"}
    if not is_rated(season):
        raise ValueError(f"Season {season} has no ratings to freeze.")
    if season == current_season() and not allow_current:
        raise ValueError(f"Season {season} is the current season; freeze it once the next one starts.")

    event_keys = [
        key
        for (key,) in db.query(models.Match.event_key)
        .join(models.Event, models.Event.event_key == models.Match.event_key)
        .filter(models.Event.year == season)
        .distinct()
    ]
    archived = 0
    for event_key in sorted(event_keys):
        payload = get_event_schedule_with_synergy(event_key=event_key, db=db)
        for match in payload.get("matches") or []:
            prediction = match.get("prediction") or {}
            if not prediction.get("available"):
                continue
            db.merge(models.ArchivedMatchPrediction(
                match_key=str(match["match_key"]).lower(), event_key=event_key, season=season, prediction=prediction,
            ))
            archived += 1
        db.commit()
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    db.query(models.MatchPredictionLog).filter_by(season=season).filter(models.MatchPredictionLog.locked_at.is_(None)).update({"locked_at": now})
    db.merge(models.FrozenSeason(season=season, note=note))
    db.commit()
    return {"ok": True, "season": season, "status": "frozen", "events": len(event_keys), "archived_predictions": archived}
