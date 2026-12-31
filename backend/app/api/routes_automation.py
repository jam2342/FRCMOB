
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.security import require_write_access
from app.db.session import get_db
from app.services.events.regional_automation import (
    RegionalAutomationError,
    regional_automation_status,
    run_regional_automation_tick,
)

router = APIRouter(prefix="/automation", tags=["automation"])


def _ensure_automation_write_enabled() -> None:
    require_write_access("Automation write endpoints")


@router.post("/regional/season/{season}/tick")
def automate_regional_post_event_breakdowns_tick(
    season: int,
    force_tick: bool = False,
    min_interval_minutes: int | None = None,
    include_all_events: bool | None = None,
    include_out_of_region_events_for_in_region_teams: bool | None = None,
    include_ended_today: bool | None = None,
    allow_previous_season_fallback: bool | None = None,
    max_events: int | None = None,
    max_teams: int | None = None,
    run_post_compute: bool | None = None,
    refresh_all: bool = False,
    db: Session = Depends(get_db),
):
    _ensure_automation_write_enabled()
    try:
        return run_regional_automation_tick(
            season=season,
            force_tick=force_tick,
            min_interval_minutes=min_interval_minutes,
            include_all_events=include_all_events,
            include_out_of_region_events_for_in_region_teams=include_out_of_region_events_for_in_region_teams,
            include_ended_today=include_ended_today,
            allow_previous_season_fallback=allow_previous_season_fallback,
            max_events=max_events,
            max_teams=max_teams,
            run_post_compute=run_post_compute,
            refresh_all=refresh_all,
            db=db,
        )
    except RegionalAutomationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@router.get("/regional/season/{season}/status")
def get_regional_automation_status(
    season: int,
    min_interval_minutes: int | None = None,
):
    if season < 2015 or season > 2100:
        raise HTTPException(status_code=400, detail="season must be between 2015 and 2100")

    return regional_automation_status(season, min_interval_minutes=min_interval_minutes)
