# Every /teams route. The handlers live by subject in app/api/teams/.
from fastapi import APIRouter

from app.api.teams import head_to_head, history, intel, media, season_story

router = APIRouter(prefix="/teams", tags=["teams"])
for module in (intel, media, history, head_to_head, season_story):
    router.include_router(module.router)
