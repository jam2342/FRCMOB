# An event's forecast (Phase 6): standings so far, the rest of the quals and the
# playoffs simulated from the team model (simulation/event_sim.py). Cached per event
# until its results or the season run change.
from __future__ import annotations

import threading
import time
import weakref
from collections import defaultdict
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

from sqlalchemy import bindparam, func, select
from sqlalchemy.orm import Session

from app.db import models
from app.services.events.win_probability import predictions_for_run, red_win_prob
from app.services.ratings import win_correction
from app.services.ratings.ranking_points import BONUS_RP_CALIBRATION, bonus_chances, event_thresholds
from app.services.ratings.team_model_service import season_run
from app.services.simulation.event_sim import QualMatch, Standing, simulate
from app.services.simulation.rank_trials import RankTrials

RUNS = 2000


def finals_outcome(db: Session, event_key: str) -> tuple[list[str], list[str]] | None:
    # The event's winners and finalists, once an alliance has won two finals matches.
    # Each alliance keeps its colour through the finals; backups who played count.
    r = models.MatchAllianceResult
    rows = (
        db.query(r.alliance, r.result, r.team_keys)
        .join(models.Match, models.Match.match_key == models.MatchAllianceResult.match_key)
        .filter(models.MatchAllianceResult.event_key == event_key, func.lower(models.Match.comp_level) == "f")
        .all()
    )
    wins: dict[str, int] = defaultdict(int)
    teams: dict[str, list[str]] = defaultdict(list)
    for row in rows:
        color = str(row.alliance or "").lower()
        if row.result == "win":
            wins[color] += 1
        for team in row.team_keys or []:
            if team not in teams[color]:
                teams[color].append(team)
    winner = next((color for color, count in wins.items() if count >= 2), None)
    if winner is None:
        return None
    loser = "blue" if winner == "red" else "red"
    return teams[winner], teams[loser]


def _standings(teams: list[str], quals: list, results: dict) -> dict[str, Standing]:
    standings: dict[str, Standing] = {t: Standing() for t in teams}
    for match in quals:
        key = match.match_key.lower()
        red_row, blue_row = results.get((key, "red")), results.get((key, "blue"))
        if red_row is None or blue_row is None:
            continue
        for row in (red_row, blue_row):
            surrogates = set(row.surrogate_team_keys or [])
            for team in row.team_keys or []:
                if team in surrogates or team not in standings:
                    continue  # a surrogate match doesn't count toward a team's Ranking Score
                entry = standings[team]
                entry.ranking_points += float(row.ranking_points or 0)
                entry.matches += 1
                entry.points += float(row.score_without_fouls or row.total_score or 0)
    return standings


def _ordered(teams: list[str], standings: dict[str, Standing]) -> list[str]:
    return sorted(
        teams,
        key=lambda t: (
            -(standings[t].ranking_points / standings[t].matches if standings[t].matches else 0.0),
            -(standings[t].points / standings[t].matches if standings[t].matches else 0.0),
        ),
    )


def _final_payload(db: Session, event_key: str, teams: list[str], quals: list, results: dict, outcome) -> dict[str, Any]:
    # A finished event: what happened, from results and stored ratings (no simulation,
    # no season run, so a frozen season never rebuilds).
    standings = _standings(teams, quals, results)
    winners, finalists = outcome if outcome else ([], [])
    points = {
        row.team_key.lower(): ((row.details_json or {}).get("expected_points") or {}).get("total")
        for row in db.query(models.EventTeamRating).filter(models.EventTeamRating.event_key == event_key)
    }
    rows = []
    for rank, team in enumerate(_ordered(teams, standings), start=1):
        entry = standings[team]
        rows.append({
            "team_key": team,
            "current_rank": rank if entry.matches else None,
            "ranking_score": round(entry.ranking_points / entry.matches, 2) if entry.matches else None,
            "matches_played": entry.matches,
            "points_per_match": round(float(points[team]), 1) if isinstance(points.get(team), (int, float)) else None,
            "won_event": team in winners,
            "finalist": team in finalists,
        })
    rows.sort(key=lambda r: (r["current_rank"] or 999, r["team_key"]))
    return {
        "ok": True,
        "event_key": event_key,
        "finished": True,
        "simulated": False,
        "runs": 0,
        "quals_played": sum(1 for m in quals if (m.match_key.lower(), "red") in results),
        "quals_remaining": 0,
        "playoffs_started": True,
        "winners": winners,
        "finalists": finalists,
        "teams": rows,
    }


@dataclass
class _SimInputs:
    teams: list[str]
    qual_count: int
    standings: dict[str, Standing]
    remaining: list[tuple[str, QualMatch]]
    strength: dict[str, float]
    event_start: int | None
    playoffs_started: bool
    trials: RankTrials | None = None
    forecast: dict | None = None
    rank_lock: threading.Lock = field(default_factory=threading.Lock)
    forecast_lock: threading.Lock = field(default_factory=threading.Lock)


@dataclass
class _EventCache:
    lock: threading.Lock = field(default_factory=threading.Lock)
    run: weakref.ReferenceType | None = None
    fingerprint: tuple = ()
    inputs: _SimInputs | None = None


@lru_cache(maxsize=16)
def _event_cache(event_key: str) -> _EventCache:
    return _EventCache()


def _results(db: Session, event_key: str) -> dict:
    r = models.MatchAllianceResult
    rows = db.query(
        r.match_key, r.alliance, r.team_keys, r.surrogate_team_keys, r.ranking_points,
        r.score_without_fouls, r.total_score, r.components, r.updated_at,
    ).filter(r.event_key == event_key)
    return {(row.match_key.lower(), row.alliance): row for row in rows}


_teams = select(models.EventTeam.team_key).where(models.EventTeam.event_key == bindparam("event"))
_matches = select(
    models.Match.match_key, models.Match.comp_level, models.Match.actual_time, models.Match.time,
    func.coalesce(models.Match.actual_time, models.Match.time, models.Match.predicted_time).label("start"),
).where(models.Match.event_key == bindparam("event"))
_lineups = select(
    models.MatchTeam.match_key, models.MatchTeam.team_key, models.MatchTeam.alliance,
).where(models.MatchTeam.event_key == bindparam("event"))
_revisions = select(
    models.MatchAllianceResult.match_key, models.MatchAllianceResult.alliance, models.MatchAllianceResult.updated_at,
).where(models.MatchAllianceResult.event_key == bindparam("event"))


def _sim_inputs(db: Session, event_key: str, season: int, run) -> _SimInputs:
    params = {"event": event_key}
    teams = sorted({t.lower() for t in db.scalars(_teams, params)})
    matches = db.execute(_matches, params).all()
    lineups = db.execute(_lineups, params).all()
    revisions = {(key.lower(), side): updated for key, side, updated in db.execute(_revisions, params)}
    # A schedule or alliance lineup can change before the next result arrives.
    # Keep only plain data and a weak reference to the season, never a DB session.
    schedule = (teams, matches, lineups, win_correction.CORRECTION_BLEND)
    cache = _event_cache(event_key)
    with cache.lock:
        if cache.inputs is not None and cache.run is not None and cache.run() is run and cache.fingerprint == (schedule, revisions):
            return cache.inputs
        results = _results(db, event_key)
        inputs = _prepare(event_key, season, results, run, teams, matches, lineups)
        # Ingest may have committed between the revision check and the full read.
        cache.run = weakref.ref(run)
        cache.fingerprint = (schedule, {k: row.updated_at for k, row in results.items()})
        cache.inputs = inputs
        return inputs


def _prepare(event_key, season, results, run, teams, matches, lineups) -> _SimInputs:
    sides: dict[str, dict[str, list[str]]] = defaultdict(lambda: {"red": [], "blue": []})
    for match_key, team_key, alliance in lineups:
        if alliance in ("red", "blue"):
            sides[match_key.lower()][alliance].append(team_key.lower())
    quals = [m for m in matches if str(m.comp_level or "").lower() == "qm"]
    playoffs_started = any(
        (m.match_key.lower(), "red") in results for m in matches if str(m.comp_level or "").lower() != "qm"
    )

    standings = _standings(teams, quals, results)
    remaining_cards = []
    for match in quals:
        key = match.match_key.lower()
        if (key, "red") in results and (key, "blue") in results:
            continue
        if len(sides[key]["red"]) == 3 and len(sides[key]["blue"]) == 3:
            remaining_cards.append((key, sides[key]["red"], sides[key]["blue"]))

    thresholds = event_thresholds(season, [row.components or {} for row in results.values()])
    calibration = BONUS_RP_CALIBRATION.get(season, {})
    prediction_start = min((m.start for m in matches if m.start is not None), default=None)
    predictions = predictions_for_run(run, event_key, prediction_start, remaining_cards)
    remaining = []
    for key, red, blue in remaining_cards:
        margin, sd, seen, prediction, feature_row = predictions[key]
        p = win_correction.corrected(season, red_win_prob(margin, sd, seen), feature_row)
        remaining.append((key, QualMatch(
            tuple(red), tuple(blue), p,
            bonus_chances(season, thresholds, prediction.red_hub, prediction.red_tower, calibration),
            bonus_chances(season, thresholds, prediction.blue_hub, prediction.blue_tower, calibration),
            prediction.red_mean, prediction.blue_mean,
        )))

    event_start = min((int(m.actual_time or m.time or 0) for m in matches if (m.actual_time or m.time)), default=None)
    model = run.model
    strength = {t: sum(b.mean for b in model.belief(t, event_key, event_start).values()) for t in teams}

    return _SimInputs(teams, len(quals), standings, remaining, strength, event_start, playoffs_started)


def event_forecast(db: Session, event_key: str, runs: int = RUNS) -> dict[str, Any]:
    from app.services.seasons import is_frozen, is_rated

    started = time.perf_counter()
    event_key = event_key.lower()
    season = int(event_key[:4])
    if not is_rated(season):
        return {"ok": True, "event_key": event_key, "finished": False, "simulated": False, "unavailable": "season_not_rated", "teams": []}
    outcome = finals_outcome(db, event_key)
    if outcome is not None or is_frozen(db, season):
        teams = sorted({str(t).lower() for (t,) in db.query(models.EventTeam.team_key).filter(models.EventTeam.event_key == event_key)})
        quals = [m for m in db.query(models.Match).filter(models.Match.event_key == event_key) if str(m.comp_level or "").lower() == "qm"]
        return _final_payload(db, event_key, teams, quals, _results(db, event_key), outcome)
    run = season_run(db, season, allow_stale=True)
    inputs = _sim_inputs(db, event_key, season, run)
    with inputs.forecast_lock:
        if inputs.forecast is None or inputs.forecast["runs"] != runs:
            inputs.forecast = _forecast(event_key, run.model, inputs, runs, started)
        return inputs.forecast


def _forecast(event_key, model, inputs: _SimInputs, runs, started) -> dict:
    teams, standings, strength = inputs.teams, inputs.standings, inputs.strength
    remaining = [match for _key, match in inputs.remaining]

    @lru_cache(maxsize=None)
    def total(alliance):
        return model.alliance_strength(event_key, alliance, inputs.event_start)["total"]

    def playoff_win(a, b):
        sa, sb = total(a), total(b)
        return red_win_prob(sa[0] - sb[0], (sa[1] + sb[1]) ** 0.5, 3, playoff=True)

    # A playoff-only event (Einstein lists every Championship team and plays no quals)
    # has no rankings to simulate.
    has_quals = bool(inputs.qual_count)
    simulated = simulate(teams, standings, remaining, strength, playoff_win, runs=runs) if teams and has_quals else {}
    current = _ordered(teams, standings)
    rows = []
    for rank, team in enumerate(current, start=1):
        entry = standings[team]
        rows.append({
            "team_key": team,
            "current_rank": rank if entry.matches else None,
            "ranking_score": round(entry.ranking_points / entry.matches, 2) if entry.matches else None,
            "matches_played": entry.matches,
            "points_per_match": round(strength.get(team, 0.0), 1),
            **simulated.get(team, {}),
        })
    rows.sort(key=lambda r: (r.get("expected_rank") or 999, r["team_key"]))
    return {
        "ok": True,
        "event_key": event_key,
        "finished": False,
        "runs": runs,
        "quals_played": inputs.qual_count - len(remaining),
        "quals_remaining": len(remaining),
        # Once playoffs have results, their seeding is real: until the finals are won the
        # playoff chances here still re-run selection from the rankings.
        "playoffs_started": inputs.playoffs_started,
        "simulated": bool(simulated),
        "teams": rows,
        "seconds": round(time.perf_counter() - started, 2),
    }


WHAT_IF_RUNS = 1000


def what_if(db: Session, event_key: str, team: str, forced: dict[str, str], runs: int = WHAT_IF_RUNS) -> dict[str, Any]:
    # "What do we need?": one team's remaining quals, some set to a win or a loss by the
    # person asking, the rest left to the model; where the team would then finish, next to
    # where the model has it now. Quals only, so it answers in a moment.
    from app.services.seasons import is_frozen, is_rated

    event_key, team = event_key.lower(), team.lower()
    season = int(event_key[:4])
    base = {"ok": True, "event_key": event_key, "team_key": team, "matches": []}
    if not is_rated(season) or is_frozen(db, season):
        return {**base, "unavailable": "season_not_rated" if not is_rated(season) else "season_frozen"}
    if finals_outcome(db, event_key) is not None:
        return {**base, "unavailable": "event_finished"}
    inputs = _sim_inputs(db, event_key, season, season_run(db, season, allow_stale=True))
    if team not in inputs.teams:
        raise ValueError("That team is not at this event.")
    if not inputs.qual_count or inputs.playoffs_started:
        return {**base, "unavailable": "quals_over"}

    rows, forced_red = [], {}
    for i, (key, match) in enumerate(inputs.remaining):
        side = "red" if team in match.red else "blue" if team in match.blue else None
        choice = forced.get(key) if side else None
        if side:
            model_win = match.red_win if side == "red" else 1.0 - match.red_win
            rows.append({
                "match_key": key,
                "alliance": side,
                "partners": [t for t in (match.red if side == "red" else match.blue) if t != team],
                "opponents": list(match.blue if side == "red" else match.red),
                "model_win_prob": round(model_win, 4),
                "forced": choice,
            })
        if choice in ("win", "loss"):
            team_wins = choice == "win"
            forced_red[i] = team_wins == (side == "red")
    if not rows:
        return {**base, "unavailable": "no_matches_left"}
    with inputs.rank_lock:
        trials = inputs.trials
        if trials is None or trials.runs != runs:
            trials = RankTrials(inputs.teams, inputs.standings, [m for _, m in inputs.remaining], runs=runs)
            if trials.nbytes <= 2 * 1024 * 1024:
                inputs.trials = trials
    model = trials.rank(team, {})
    return {
        **base,
        "matches": rows,
        "field_size": len(inputs.teams),
        "runs": runs,
        "model": model,
        "what_if": trials.rank(team, forced_red) if forced_red else model,
    }
