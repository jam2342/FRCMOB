# Writes an event's teams, matches and official results to the database.

from __future__ import annotations

import logging
import time
from collections import defaultdict
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import models
from app.services.analysis.evidence import evidence_rejection_reason
from app.services.team_utils import team_number_from_team_key
from app.services.events.match_times import match_times_from_payload
from app.services.events.roster import write_event, write_teams
from app.services.events.match_lineups import write_match_lineups
from app.services.scoring.alliance_results import upsert_alliance_results
from app.services.scoring.truth import (
    _extract_score_breakdown_truth_rows,
    _rebuilt_active_hub_duration_sec,
    _truth_context,
)
from app.services.scoring.official_team_stats import COPR_METRICS_BY_SEASON
from app.services.utils import _as_float
from app.services.analysis.runs import RUN_KIND_OFFICIAL_TRUTH
from app.services.season_config import REBUILT_SEASON_YEAR, has_rules_adapter, require_known_season_rules
from app.tba.client import TBAClient

logger = logging.getLogger(__name__)

TBA_SCOREBREAKDOWN_RUN_VERSION = "tba_score_breakdown_v2"
TBA_SCOREBREAKDOWN_SOURCE = "tba_score_breakdown"

# ── Helpers ──────────────────────────────────────────────────────────────

def extract_2026_auto_fuel_coprs(payload: object) -> dict[str, float]:
    metric = COPR_METRICS_BY_SEASON[REBUILT_SEASON_YEAR]["auto_fuel_per_match"]
    values = payload.get(metric) if isinstance(payload, dict) else None
    if not isinstance(values, dict):
        return {}
    return {
        str(team_key): float(parsed)
        for team_key, value in values.items()
        if isinstance(team_key, str) and (parsed := _as_float(value)) is not None
    }

def _effective_fuel_rate_prior(
    *,
    fuel_scoring_rate: object,
    cycle_time_sec: object,
) -> float | None:
    rate = _as_float(fuel_scoring_rate)
    cycle_time = _as_float(cycle_time_sec)
    cycle_implied = (
        (60.0 / max(1e-6, float(cycle_time)))
        if cycle_time is not None and cycle_time > 0.0
        else None
    )
    if rate is None and cycle_implied is None:
        return None
    if rate is None:
        return float(cycle_implied)
    if cycle_implied is None:
        return max(0.0, float(rate))
    return max(0.0, float(rate), float(cycle_implied))

def compute_team_fuel_weight_priors(
    db: Session,
    *,
    event_key: str,
    season_year: int,
    team_keys: set[str],
) -> dict[str, float]:
    # Compute fuel rate prior weights for team allocation in score breakdown.
    if not team_keys:
        return {}

    samples_by_team: dict[str, list[float]] = defaultdict(list)

    def _collect_rate_samples(
        rows: list[tuple[str, float | None, float | None, int | None, int | None]],
    ) -> None:
        for team_key, fuel_rate, cycle_time, _match_time, _finding_id in rows:
            key = str(team_key or "")
            if not key:
                continue
            effective = _effective_fuel_rate_prior(
                fuel_scoring_rate=fuel_rate,
                cycle_time_sec=cycle_time,
            )
            if effective is None or effective <= 0.0:
                continue
            samples_by_team[key].append(float(effective))

    event_rows = (
        db.query(
            models.TeamMatchFinding.team_key,
            models.TeamMatchFinding.fuel_scoring_rate,
            models.TeamMatchFinding.cycle_time_sec,
            models.Match.time,
            models.TeamMatchFinding.id,
        )
        .join(models.Match, models.Match.match_key == models.TeamMatchFinding.match_key)
        .filter(
            models.TeamMatchFinding.team_key.in_(team_keys),
            models.TeamMatchFinding.source != TBA_SCOREBREAKDOWN_SOURCE,
            models.TeamMatchFinding.event_key == event_key,
        )
        .order_by(models.Match.time.desc().nullslast(), models.TeamMatchFinding.id.desc())
        .limit(max(120, len(team_keys) * 10))
        .all()
    )
    _collect_rate_samples(event_rows)

    missing_for_season = [team_key for team_key in team_keys if not samples_by_team.get(team_key)]
    if missing_for_season:
        season_rows = (
            db.query(
                models.TeamMatchFinding.team_key,
                models.TeamMatchFinding.fuel_scoring_rate,
                models.TeamMatchFinding.cycle_time_sec,
                models.Match.time,
                models.TeamMatchFinding.id,
            )
            .join(models.Match, models.Match.match_key == models.TeamMatchFinding.match_key)
            .join(models.Event, models.Event.event_key == models.TeamMatchFinding.event_key)
            .filter(
                models.TeamMatchFinding.team_key.in_(missing_for_season),
                models.TeamMatchFinding.source != TBA_SCOREBREAKDOWN_SOURCE,
                models.Event.year == season_year,
            )
            .order_by(models.Match.time.desc().nullslast(), models.TeamMatchFinding.id.desc())
            .limit(max(200, len(missing_for_season) * 10))
            .all()
        )
        _collect_rate_samples(season_rows)

    raw_priors: dict[str, float] = {}
    for team_key, samples in samples_by_team.items():
        if not samples:
            continue
        weighted_sum = 0.0
        total_weight = 0.0
        for index, sample in enumerate(samples[:8]):
            weight = max(0.35, 1.0 - (index * 0.12))
            weighted_sum += float(sample) * weight
            total_weight += weight
        if total_weight > 0.0:
            raw_priors[team_key] = weighted_sum / total_weight

    missing_for_opr = [team_key for team_key in team_keys if team_key not in raw_priors]
    if missing_for_opr:
        stat_rows = (
            db.query(models.EventTeamStat.team_key, models.EventTeamStat.opr)
            .filter(
                models.EventTeamStat.event_key == event_key,
                models.EventTeamStat.team_key.in_(missing_for_opr),
            )
            .all()
        )
        for team_key, opr in stat_rows:
            key = str(team_key or "")
            numeric = _as_float(opr)
            if not key or numeric is None or numeric <= 0.0:
                continue
            raw_priors[key] = max(0.2, min(20.0, float(numeric) * 0.08))

    return {
        team_key: round(max(0.8, min(4.5, 1.0 + (float(prior) ** 0.4))), 4)
        for team_key, prior in raw_priors.items()
        if prior > 0.0
    }

def _delete_truth_runs(db: Session, run_ids: list[int]) -> None:
    if not run_ids:
        return
    for model, column in (
        (models.MatchEvent, models.MatchEvent.analysis_run_id),
        (models.RobotTrack, models.RobotTrack.analysis_run_id),
        (models.TeamMatchFinding, models.TeamMatchFinding.analysis_run_id),
        (models.AnalysisRunContext, models.AnalysisRunContext.run_id),
        (models.AnalysisRun, models.AnalysisRun.id),
    ):
        db.query(model).filter(column.in_(run_ids)).delete(synchronize_session=False)
    db.flush()


FINDING_FIELDS = (
    "team_key", "alliance", "station", "source", "fuel_scoring_rate", "cycle_time_sec", "auto_contribution",
    "climb_success_prob", "defensive_engagement_sec", "reliability_score", "summary",
)


def _stored_truth(db: Session, event_key: str) -> tuple[dict[str, list[int]], dict[int, dict[str, dict[str, Any]]]]:
    # The event's official runs: match_key -> run ids, and run id -> team_key -> finding values.
    # A run from the retired v1 parser counts as having no findings, so it's always rewritten.
    runs_by_match: dict[str, list[int]] = defaultdict(list)
    findings_by_run: dict[int, dict[str, dict[str, Any]]] = {}
    current = []
    for run_id, match_key, version in (
        db.query(models.AnalysisRun.id, models.AnalysisRun.match_key, models.AnalysisRun.version)
        .join(models.Match, models.Match.match_key == models.AnalysisRun.match_key)
        .filter(
            models.Match.event_key == event_key,
            models.AnalysisRun.version.in_(("tba_score_breakdown_v1", TBA_SCOREBREAKDOWN_RUN_VERSION)),
            models.AnalysisRun.run_kind == RUN_KIND_OFFICIAL_TRUTH,
        )
    ):
        runs_by_match[match_key].append(run_id)
        findings_by_run[run_id] = {}
        if version == TBA_SCOREBREAKDOWN_RUN_VERSION:
            current.append(run_id)
    finding = models.TeamMatchFinding
    for run_id, *values in db.query(
        finding.analysis_run_id, *(getattr(finding, name) for name in FINDING_FIELDS)
    ).filter(finding.analysis_run_id.in_(current)):
        row = dict(zip(FINDING_FIELDS, values))
        findings_by_run[run_id][row["team_key"]] = row
    return runs_by_match, findings_by_run

def upsert_score_breakdown_truth(
    db: Session,
    *,
    event_key: str,
    season_year: int,
    matches: list[dict],
    auto_fuel_copr_by_team: dict[str, float] | None = None,
) -> dict[str, int]:
    # Parse TBA score breakdowns into finding rows, and write the matches whose rows changed:
    # this runs every few minutes for each event in play, and most times nothing has.
    require_known_season_rules(
        season_year,
        feature="event score-breakdown ingestion",
    )
    context = _truth_context()
    phases = context["phases"]
    teleop_sec = max(1.0, float(phases["teleop_sec"]))
    if int(season_year) == REBUILT_SEASON_YEAR:
        teleop_sec = max(
            1.0,
            float(
                phases.get("teleop_active_hub_sec")
                or _rebuilt_active_hub_duration_sec(phases, include_post_deactivate_grace=True)
            ),
        )

    # Only usable non-official evidence stands in for the official row. A rejected
    # finding (e.g. legacy video marked ratings_eligible=false) used to block it, so the
    # team lost its official result for that match on every re-ingest.
    non_tba_findings_by_team_match = {
        (str(match_key), str(team_key))
        for match_key, team_key, summary in (
            db.query(
                models.TeamMatchFinding.match_key,
                models.TeamMatchFinding.team_key,
                models.TeamMatchFinding.summary,
            )
            .filter(
                models.TeamMatchFinding.event_key == event_key,
                models.TeamMatchFinding.source != TBA_SCOREBREAKDOWN_SOURCE,
            )
            .all()
        )
        if isinstance(match_key, str)
        and isinstance(team_key, str)
        and evidence_rejection_reason(summary if isinstance(summary, dict) else {}) is None
    }

    inserted_runs = 0
    inserted_findings = 0
    unchanged_matches = 0
    skipped_due_existing_findings = 0
    parsed_matches = 0
    matched_rows = 0
    wanted: dict[str, dict[str, dict[str, Any]]] = {}
    all_match_team_keys: set[str] = set()
    for match in matches:
        alliances = match.get("alliances")
        if not isinstance(alliances, dict):
            continue
        for alliance in ("red", "blue"):
            payload = alliances.get(alliance)
            if not isinstance(payload, dict):
                continue
            for team_key in payload.get("team_keys") or []:
                if isinstance(team_key, str) and team_key:
                    all_match_team_keys.add(team_key)
    team_weight_by_key = compute_team_fuel_weight_priors(
        db,
        event_key=event_key,
        season_year=season_year,
        team_keys=all_match_team_keys,
    )

    for match in matches:
        match_key = match.get("key")
        if not isinstance(match_key, str) or not match_key:
            continue
        alliances = match.get("alliances") if isinstance(match.get("alliances"), dict) else {}
        red_payload = alliances.get("red") if isinstance(alliances.get("red"), dict) else {}
        blue_payload = alliances.get("blue") if isinstance(alliances.get("blue"), dict) else {}
        red_score = red_payload.get("score")
        blue_score = blue_payload.get("score")
        truth_rows = _extract_score_breakdown_truth_rows(
            match=match,
            season_year=season_year,
            context=context,
            team_weight_by_key=team_weight_by_key,
            auto_fuel_copr_by_team=auto_fuel_copr_by_team,
        )
        if not truth_rows:
            continue
        parsed_matches += 1

        for row in truth_rows:
            team_key = str(row.get("team_key") or "")
            alliance = str(row.get("alliance") or "")
            station = str(row.get("station") or "")
            if not team_key or alliance not in {"red", "blue"}:
                continue
            if (match_key, team_key) in non_tba_findings_by_team_match:
                skipped_due_existing_findings += 1
                continue

            auto_points_raw = _as_float(row.get("auto_points"))
            auto_points = max(0.0, float(auto_points_raw)) if auto_points_raw is not None else None
            teleop_points_raw = _as_float(row.get("teleop_points"))
            teleop_points = max(0.0, float(teleop_points_raw or 0.0))
            teleop_score_count = _as_float(row.get("teleop_score_count"))
            climb_points = max(0.0, float(_as_float(row.get("climb_points")) or 0.0))
            climb_success = bool(row.get("climb_success"))

            # A published zero is a known zero (a shutout counts in averages); only an
            # absent breakdown field is missing.
            if teleop_score_count is not None and teleop_score_count > 0.0:
                scoring_proxy = teleop_score_count
            elif teleop_points_raw is not None or teleop_score_count is not None:
                scoring_proxy = teleop_points
            else:
                scoring_proxy = None
            fuel_scoring_rate_raw = (
                (max(0.0, float(scoring_proxy)) / teleop_sec) * 60.0
                if scoring_proxy is not None
                else None
            )
            fuel_scoring_rate = (
                max(0.0, float(fuel_scoring_rate_raw))
                if fuel_scoring_rate_raw is not None
                else None
            )
            climb_success_prob = 1.0 if climb_success else (0.35 if climb_points > 0.0 else 0.0)
            status_payload = row.get("status") if isinstance(row.get("status"), dict) else {}
            wanted.setdefault(match_key, {})[team_key] = {
                "team_key": team_key,
                "alliance": alliance,
                "station": station or None,
                "source": TBA_SCOREBREAKDOWN_SOURCE,
                "fuel_scoring_rate": round(float(fuel_scoring_rate), 4) if fuel_scoring_rate is not None else None,
                "cycle_time_sec": None,
                "auto_contribution": round(auto_points, 4) if auto_points is not None else None,
                "climb_success_prob": round(climb_success_prob, 4),
                "defensive_engagement_sec": None,
                "reliability_score": None,
                "summary": {
                    "source": TBA_SCOREBREAKDOWN_SOURCE,
                    "official_score_breakdown": True,
                    "red_score": red_score if isinstance(red_score, int) else None,
                    "blue_score": blue_score if isinstance(blue_score, int) else None,
                    "season_year": season_year,
                    "status": status_payload,
                    "cycle_time_source": "unknown_from_alliance_breakdown",
                },
            }
            matched_rows += 1

    runs_by_match, findings_by_run = _stored_truth(db, event_key)
    stale_run_ids: list[int] = []
    changed: set[str] = set()
    for match_key in runs_by_match.keys() | wanted.keys():
        run_ids = runs_by_match.get(match_key, [])
        if len(run_ids) == 1 and findings_by_run[run_ids[0]] == wanted.get(match_key):
            unchanged_matches += 1
            continue
        stale_run_ids += run_ids
        if match_key in wanted:
            changed.add(match_key)
    _delete_truth_runs(db, stale_run_ids)
    new_runs = {
        match_key: models.AnalysisRun(
            match_key=match_key,
            version=TBA_SCOREBREAKDOWN_RUN_VERSION,
            run_kind=RUN_KIND_OFFICIAL_TRUTH,
            status="completed",
        )
        for match_key in wanted
        if match_key in changed
    }
    db.add_all(new_runs.values())
    db.flush()
    for match_key, run_row in new_runs.items():
        db.add(
            models.AnalysisRunContext(
                run_id=run_row.id,
                match_key=match_key,
                event_key=event_key,
                analysis_version=TBA_SCOREBREAKDOWN_RUN_VERSION,
                params_hash=TBA_SCOREBREAKDOWN_RUN_VERSION,
            )
        )
        for values in wanted[match_key].values():
            db.add(models.TeamMatchFinding(analysis_run_id=run_row.id, match_key=match_key, event_key=event_key, **values))
            inserted_findings += 1
        inserted_runs += 1

    if inserted_runs > 0:
        logger.info(
            "event_ingest.score_breakdown_truth event=%s runs=%s findings=%s unchanged=%s skipped_existing=%s",
            event_key,
            inserted_runs,
            inserted_findings,
            unchanged_matches,
            skipped_due_existing_findings,
        )
    return {
        "cleared_runs": len(stale_run_ids),
        "parsed_matches": int(parsed_matches),
        "matched_rows": int(matched_rows),
        "unchanged_matches": int(unchanged_matches),
        "inserted_runs": int(inserted_runs),
        "inserted_findings": int(inserted_findings),
        "skipped_due_existing_findings": int(skipped_due_existing_findings),
    }

def upsert_event_team_stats_from_tba(
    db: Session,
    tba: TBAClient,
    event_key: str,
) -> tuple[int, str]:
    # Fetch and upsert OPR/DPR/CCWM stats from TBA for an event.
    try:
        payload = tba.event_oprs(event_key)
    except Exception:
        return 0, "remote_unavailable"

    if not isinstance(payload, dict):
        return 0, "invalid_payload"

    oprs = payload.get("oprs") if isinstance(payload.get("oprs"), dict) else {}
    dprs = payload.get("dprs") if isinstance(payload.get("dprs"), dict) else {}
    ccwms = payload.get("ccwms") if isinstance(payload.get("ccwms"), dict) else {}

    all_team_keys = set(oprs.keys()) | set(dprs.keys()) | set(ccwms.keys())
    if not all_team_keys:
        return 0, "empty"

    upserts = 0
    # merge() finds rows that are already loaded; otherwise it queries for each one.
    _stored = db.query(models.EventTeamStat).filter(models.EventTeamStat.event_key == event_key).all()
    for team_key in all_team_keys:
        if not isinstance(team_key, str) or not team_key:
            continue
        db.merge(
            models.EventTeamStat(
                event_key=event_key,
                team_key=team_key,
                opr=float(oprs[team_key]) if isinstance(oprs.get(team_key), (int, float)) else None,
                dpr=float(dprs[team_key]) if isinstance(dprs.get(team_key), (int, float)) else None,
                ccwm=float(ccwms[team_key]) if isinstance(ccwms.get(team_key), (int, float)) else None,
                source="tba_opr",
            )
        )
        upserts += 1

    db.commit()
    return upserts, "tba"

def ingest_event(
    event_key: str,
    tba: TBAClient,
    db: Session,
    *,
    run_post_compute: bool | None = None,
) -> dict[str, Any]:
    # Ingest event data from TBA into the database.
    #
    # This is the core business logic, free of HTTP concerns.
    # The API route handler wraps this with auth checks and error handling.
    started = time.perf_counter()
    logger.info("event_ingest.start event=%s", event_key)
    event = tba.event(event_key)
    teams = tba.event_teams(event_key)
    matches = tba.event_matches(event_key)

    # Fetch once before opening a database transaction: TBA can take seconds.
    auto_fuel_copr_by_team: dict[str, float] | None = None
    if int(event.get("year") or 0) == REBUILT_SEASON_YEAR:
        try:
            coprs = tba.event_coprs(event_key)
            auto_fuel_copr_by_team = extract_2026_auto_fuel_coprs(coprs)
        except Exception:
            logger.warning("event_ingest.auto_copr_unavailable event=%s", event_key, exc_info=True)

    write_event(db, event["key"], event)
    db.flush()
    team_keys_from_event = write_teams(db, teams)

    # Some events occasionally return matches with a team not present in event_teams.
    # Pre-upsert those fallback teams so foreign keys on match_teams/event_teams stay valid.
    team_keys_from_matches = set()
    for match in matches:
        for alliance in ("red", "blue"):
            alliance_payload = (match.get("alliances") or {}).get(alliance) or {}
            team_keys_from_matches.update(alliance_payload.get("team_keys") or [])

    extra_team_keys = team_keys_from_matches - team_keys_from_event
    for team_key in sorted(extra_team_keys):
        # B teams (frc2403B) are only in match alliances, never in TBA's team list, so they have
        # no nickname to fetch; their number is the key's.
        db.merge(models.Team(team_key=team_key, team_number=team_number_from_team_key(team_key), nickname=None))

    db.flush()

    all_event_team_keys = team_keys_from_event | extra_team_keys
    # Loaded so the merges below find them without a query each.
    _stored = (
        db.query(models.EventTeam).filter(models.EventTeam.event_key == event_key).all(),
        db.query(models.Match).filter(models.Match.event_key == event_key).all(),
    )
    for team_key in all_event_team_keys:
        db.merge(models.EventTeam(event_key=event_key, team_key=team_key))
    db.flush()

    for match in matches:
        db.merge(
            models.Match(
                match_key=match["key"],
                event_key=event_key,
                comp_level=match["comp_level"],
                set_number=match["set_number"],
                match_number=match["match_number"],
                **match_times_from_payload(match),
            )
        )
    db.flush()

    linked_match_teams = write_match_lineups(
        db,
        event_key,
        (
            (match["key"], team_key, alliance, f"{alliance[0]}{idx}")
            for match in matches
            for alliance in ("red", "blue")
            for idx, team_key in enumerate(((match.get("alliances") or {}).get(alliance) or {}).get("team_keys") or [], start=1)
        ),
    )


    season_year = int(event.get("year") or 0)
    from app.services.ratings.state_serving import declared as state_served
    if not has_rules_adapter(season_year) and state_served(season_year):
        # A season rated by the state recipe before its rules adapter exists. Per-robot truth
        # would be REBUILT's, so none is written; the alliance totals below (score, fouls) are the
        # same TBA fields every year and are all the recipe rates on. Any other unknown season
        # still fails loudly here.
        logger.warning("event_ingest.no_rules_adapter event=%s season=%s: alliance totals only", event_key, season_year)
        score_breakdown_truth = {"skipped": "no_rules_adapter"}
    else:
        score_breakdown_truth = upsert_score_breakdown_truth(
            db,
            event_key=event_key,
            season_year=season_year,
            matches=[match for match in matches if isinstance(match, dict)],
            auto_fuel_copr_by_team=auto_fuel_copr_by_team,
        )
    alliance_results = upsert_alliance_results(
        db,
        event_key=event_key,
        season_year=int(event.get("year") or 0),
        matches=[match for match in matches if isinstance(match, dict)],
    )

    stats_upserted, stats_source = upsert_event_team_stats_from_tba(db, tba, event_key)
    if stats_upserted == 0:
        db.commit()
    ratings_recompute: dict[str, Any] = {
        "triggered": False,
        "ok": False,
        "detail": None,
        "model_version": None,
        "count": 0,
    }
    should_run_post_compute = (
        bool(run_post_compute)
        if isinstance(run_post_compute, bool)
        else settings.events_ingest_run_post_compute
    )
    if should_run_post_compute and not settings.public_readonly_mode:
        # The same rebuild refresh_event runs, so there is one implementation of it.
        from app.services.events.pipeline import post_compute_event

        rebuilt = post_compute_event(db, event_key=event_key)
        ratings_payload = rebuilt["ratings"] if isinstance(rebuilt.get("ratings"), dict) else {}
        ratings_recompute = {
            "triggered": True,
            "ok": bool(ratings_payload.get("ok", False)),
            "detail": ratings_payload.get("detail"),
            "model_version": ratings_payload.get("model_version"),
            "count": int(ratings_payload.get("count", 0) or 0),
            "quality_gate": ratings_payload.get("quality_gate"),
        }
    elif should_run_post_compute and settings.public_readonly_mode:
        ratings_recompute = {
            "triggered": False,
            "ok": False,
            "detail": "Skipped in public mode.",
            "model_version": None,
            "count": 0,
        }

    _ingest_elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
    logger.info(
        "event_ingest.completed event=%s elapsed_ms=%.1f "
        "teams=%d matches=%d stats_upserted=%d "
        "ratings_ok=%s",
        event_key,
        _ingest_elapsed_ms,
        len(teams),
        len(matches),
        stats_upserted,
        ratings_recompute.get("ok"),
    )
    return {
        "ok": True,
        "event_key": event_key,
        "teams": len(teams),
        "matches": len(matches),
        "match_team_links": linked_match_teams,
        "event_team_stats_upserted": stats_upserted,
        "event_team_stats_source": stats_source,
        "score_breakdown_truth": score_breakdown_truth,
        "alliance_results": alliance_results,
        "run_post_compute": should_run_post_compute,
        "ratings_recompute": ratings_recompute,
    }
