# The team model (ratings/team_model.py) run over a season's official results, shared by
# the ratings and the win probability. One run replays every played match in order
# (~22k for 2026) and keeps each match's prediction from before it was played. It is
# cached per process and redone only when the season's alliance results change.
from __future__ import annotations

import copy
import logging
import threading
import time
from dataclasses import dataclass, field
from functools import lru_cache

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import models
from app.services.ratings.constants import season_baseline
from app.services.ratings.replay import MatchResult, Prediction, load_season
from app.services.ratings.run_history import RunHistory
from app.services.ratings.strength import MatchPoints
from app.services.ratings.team_model import SeasonTeamModel, TeamModelParams

logger = logging.getLogger(__name__)


@dataclass
class SeasonRun:
    season: int
    model: SeasonTeamModel
    # Played matches: the prediction made just before the match, the fewest earlier
    # matches at the event among its six teams, and the win-correction features then.
    before_match: dict[str, tuple[Prediction, int, list[float]]] = field(default_factory=dict)
    played_total: dict[str, int] = field(default_factory=dict)
    played_here: dict[tuple[str, str], int] = field(default_factory=dict)
    robots_here: dict[tuple[str, str], list[MatchPoints]] = field(default_factory=dict)
    # Why a rating moved: (team, event) -> [(match_key, points before, points after)].
    changes: dict[tuple[str, str], list[tuple[str, float, float]]] = field(default_factory=dict)
    seconds: float = 0.0
    # What this run replayed and the starting beliefs it used, so the next run can carry
    # on from here when the matches before a new result are unchanged (see _compute).
    results: list[MatchResult] = field(default_factory=list)
    setup: tuple = ()
    state_results_sha256: str | None = None


_cache: dict[int, tuple[tuple, SeasonRun]] = {}
_history: dict[int, RunHistory] = {}
_lock = threading.Lock()


@lru_cache(maxsize=8)
def _revision_query(season: int):
    # One statement gives all four aggregates the same database snapshot.
    result, prior = models.MatchAllianceResult, models.TeamPriorStrength
    results = (
        select(func.count().label("n"), func.max(result.updated_at).label("latest"))
        .where(result.season_year == season).subquery()
    )
    priors = (
        select(func.count().label("n"), func.max(prior.updated_at).label("latest"))
        .where(prior.season == season - 1).subquery()
    )
    findings = select(func.count()).where(models.TeamMatchFinding.event_key.like(f"{season}%")).scalar_subquery()
    rookies = select(func.count()).where(models.Team.rookie_year == season).scalar_subquery()
    return (
        select(results.c.n, results.c.latest, findings, priors.c.n, priors.c.latest, rookies)
        .select_from(results.join(priors, true()))
    )


def _fingerprint(db: Session, season: int) -> tuple:
    counts = db.execute(_revision_query(season)).one()
    bundle_version = 0
    if settings.rating_prediction_log_enabled or settings.rating_state_serving_enabled:
        bundle = db.get(models.RatingActiveBundle, season)
        bundle_version = (bundle.bundle_version, bundle.calibration_id) if bundle else 0
    # The engine too: a process talking to two databases (tests) must not share a run.
    return tuple(counts), db.get_bind(), bundle_version


def _compatible_run(cached, fingerprint: tuple) -> bool:
    # Result revisions can lag while a rebuild runs. The database and the
    # active calibration must still match.
    return cached is not None and cached[0][1:] == fingerprint[1:]


# Serve the last run while a fresh one is built (STALE_READS): a cold run takes ~13 s on
# the 2026 season, and every new result during an event changes the fingerprint.
STALE_READS = True
_refreshing: set[int] = set()


def season_run(db: Session, season: int, *, allow_stale: bool = False) -> SeasonRun:
    # The current run for `season`. With allow_stale (request paths), a run that is out of
    # date is returned at once and rebuilt in the background; ratings jobs pass False.
    fingerprint = _fingerprint(db, season)
    with _lock:
        cached = _cache.get(season)
        if cached is not None and cached[0] == fingerprint:
            return cached[1]
        if _compatible_run(cached, fingerprint) and allow_stale and STALE_READS:
            if season not in _refreshing:
                _refreshing.add(season)
                bind = db.get_bind()
                threading.Thread(target=_refresh, args=(bind, season), daemon=True, name=f"team-model-{season}").start()
            return cached[1]
    # One build per season at a time. Requests that arrive while it runs (right after a
    # restart, all of them) wait for it instead of each replaying the season: under
    # load a dozen parallel replays took ~60 s each and starved every other request.
    with _build_lock(season):
        fingerprint = _fingerprint(db, season)
        with _lock:
            cached = _cache.get(season)
            if cached is not None and cached[0] == fingerprint:
                return cached[1]
        return _compute(db, season, fingerprint)


_build_locks: dict[int, threading.Lock] = {}


def _build_lock(season: int) -> threading.Lock:
    with _lock:
        return _build_locks.setdefault(season, threading.Lock())


def _refresh(bind, season: int) -> None:
    from sqlalchemy.orm import sessionmaker

    try:
        db = sessionmaker(bind=bind, autoflush=False)()
        try:
            with _build_lock(season):
                _compute(db, season, _fingerprint(db, season))
        finally:
            db.close()
    except Exception:
        logger.exception("team_model.refresh_failed season=%s", season)
    finally:
        with _lock:
            _refreshing.discard(season)


def warm_up(season: int) -> None:
    # Build the run in the background at startup, so the first request doesn't wait.
    def _warm() -> None:
        from app.db.session import SessionLocal

        try:
            db = SessionLocal()
            try:
                season_run(db, season)
            finally:
                db.close()
        except Exception:
            logger.exception("team_model.warm_up_failed season=%s", season)

    threading.Thread(target=_warm, daemon=True, name=f"team-model-warm-{season}").start()


def _fresh_run(season: int, baseline: dict, setup: tuple) -> SeasonRun:
    multipliers, var_multipliers = setup
    params: TeamModelParams = baseline["team_model_params"]
    model = SeasonTeamModel(
        dict(baseline["team_model_priors"]),
        params,
        team_multipliers=dict(multipliers),
        team_var_multipliers=dict(var_multipliers),
        week_multipliers=list(baseline.get("week_multipliers") or []),
    )
    return SeasonRun(season=season, model=model, setup=setup)


def _fork(run: SeasonRun) -> SeasonRun:
    # A copy to extend, so requests can keep reading the cached run meanwhile.
    return SeasonRun(
        season=run.season,
        model=copy.deepcopy(run.model),
        before_match=dict(run.before_match),
        played_total=dict(run.played_total),
        played_here=dict(run.played_here),
        changes={key: list(value) for key, value in run.changes.items()},
        results=list(run.results),
        setup=run.setup,
    )


def _compute(db: Session, season: int, fingerprint: tuple) -> SeasonRun:
    if not settings.rating_prediction_log_enabled:
        return _compute_unlocked(db, season, fingerprint)
    from app.services.ratings.locks import rating_lock
    from redis import RedisError
    from fastapi import HTTPException
    try:
        with rating_lock(f"rebuild:{season}") as acquired:
            if acquired:
                return _compute_unlocked(db, season, fingerprint)
    except RedisError:
        logger.warning("team_model.rebuild_lock_unavailable season=%s", season)
    with _lock:
        cached = _cache.get(season)
    if _compatible_run(cached, fingerprint):
        return cached[1]
    raise HTTPException(status_code=503, detail="Season ratings are rebuilding; retry shortly.", headers={"Retry-After": "3"})


def _compute_unlocked(db: Session, season: int, fingerprint: tuple) -> SeasonRun:
    # A full replay takes ~20 s of a worker's time and slows every request it serves
    # meanwhile, and during an event every new result would redo it. So a run carries on from
    # the newest earlier one whose matches are unchanged; only an old correction or new
    # priors replay the season from the start.
    started = time.perf_counter()
    with _lock:
        cached = _cache.get(season)
        history = _history.setdefault(season, RunHistory())
        if not _compatible_run(cached, fingerprint):
            history = _history[season] = RunHistory()
    from app.services.ratings import state_serving
    served = state_serving.active_version(db, season)
    if served is not None:
        run = state_serving.build(db, season, served, history=history)
        logger.info("team_model.state_run season=%s version=%s matches=%d seconds=%.2f", season, served.id, len(run.before_match), run.seconds)
        with _lock:
            _cache[season] = (fingerprint, run)
        return run
    if state_serving.declared(season):
        # A declared state season with no installed version is not rated yet; never fall back to 2026 constants.
        raise ValueError(f"Season {season} has no active state rating version yet.")
    baseline = season_baseline(season)
    setup = season_prior_multipliers(db, season, baseline)
    results = load_season(db, season, evaluation_split=False).results
    resumed = history.resume(results, lambda run: isinstance(run, SeasonRun) and run.setup == setup)
    run = _fork(resumed) if resumed is not None else _fresh_run(season, baseline, setup)
    start = len(run.results)
    checkpoint, checkpoint_at = None, history.checkpoint_at(start, len(results))
    model = run.model
    played_here, played_total = run.played_here, run.played_total
    for index, result in enumerate(results[start:], start=start):
        if index == checkpoint_at:
            checkpoint = _fork(run)
            checkpoint.results = results[:index]
        card = result.card
        teams = card.red + card.blue
        prediction = model.predict(card)
        seen = min(played_here.get((team, card.event_key), 0) for team in teams)
        before_events = min(played_total.get(team, 0) - played_here.get((team, card.event_key), 0) for team in teams)
        run.before_match[card.match_key] = (prediction, seen, correction_features(model, card, prediction, seen, before_events))
        before = {team: model.team_points(team, card.event_key) for team in teams}
        model.observe(result)
        for team in teams:
            run.changes.setdefault((team, card.event_key), []).append(
                (card.match_key, before[team], model.team_points(team, card.event_key))
            )
        for team in teams:
            played_here[(team, card.event_key)] = played_here.get((team, card.event_key), 0) + 1
            played_total[team] = played_total.get(team, 0) + 1
    # From every match, not just the new ones: TBA's auto estimates move earlier matches too.
    for result in results:
        for team, mp in result.robots.items():
            run.robots_here.setdefault((team, result.card.event_key), []).append(mp)
    run.results = results
    run.seconds = round(time.perf_counter() - started, 2)
    logger.info(
        "team_model.season_run season=%s matches=%d replayed=%d seconds=%.2f",
        season, len(run.before_match), len(results) - start, run.seconds,
    )
    with _lock:
        _cache[season] = (fingerprint, run)
        history.add(run, resumed, checkpoint)
    return run


def season_prior_multipliers(db: Session, season: int, baseline: dict) -> tuple[dict[str, float], dict[str, float]]:
    # Each team's starting belief this season (docs/RATING_ROADMAP.md, Phase 2): last
    # season's strength z as exp(beta * z) and a narrower prior; rookies a fixed multiplier.
    import math

    beta = float(baseline.get("prior_beta", 0.0))
    known_var = float(baseline.get("prior_known_var_multiplier", 1.0))
    rookie = float(baseline.get("rookie_multiplier", 1.0))
    multipliers: dict[str, float] = {}
    var_multipliers: dict[str, float] = {}
    if beta:
        for team_key, z in db.query(models.TeamPriorStrength.team_key, models.TeamPriorStrength.z).filter(
            models.TeamPriorStrength.season == season - 1
        ):
            multipliers[team_key.lower()] = math.exp(beta * float(z))
            var_multipliers[team_key.lower()] = known_var
    if rookie != 1.0:
        for (team_key,) in db.query(models.Team.team_key).filter(models.Team.rookie_year == season):
            multipliers.setdefault(team_key.lower(), rookie)
    return multipliers, var_multipliers


def correction_features(model: SeasonTeamModel, card, prediction, seen: int, before_events: int) -> list[float]:
    # The learned correction's inputs for one match (ratings/win_correction.py).
    from app.services.events.win_probability import red_win_prob
    from app.services.ratings.win_correction import features

    margin = (prediction.red_mean + prediction.red_fouls) - (prediction.blue_mean + prediction.blue_fouls)
    sd = ((prediction.red_var or 0) + (prediction.blue_var or 0) + prediction.red_fouls_var + prediction.blue_fouls_var) ** 0.5
    playoff = str(card.comp_level or "qm").lower() != "qm"
    base = red_win_prob(margin, max(sd, 1e-3), seen, playoff=playoff)
    return features(model, card.event_key, card.red, card.blue, prediction, base, seen, before_events, playoff, card.event_start)


def clear_cache() -> None:
    with _lock:
        _cache.clear()
        _history.clear()
