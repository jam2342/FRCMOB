# The public accuracy record: only forecasts the system actually showed before each match
# (locked, never backfilled), judged on official results. Rebuilding or re-tuning never
# rewrites it (prediction_log.py).
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import math

from sqlalchemy import and_
from sqlalchemy.orm import Session, aliased

from app.db import models
from app.services.ratings.prediction_log import stored_prediction

BINS = (.5, .6, .7, .8, .9, 1.0001)


def _summary(rows):
    if not rows:
        return {"matches": 0}
    decided = [r for r in rows if r["y"] != .5]
    out = {"matches": len(rows), "decided": len(decided)}
    if decided:
        out["accuracy"] = round(sum(1. if (r["p"] > .5) == (r["y"] == 1.) and r["p"] != .5 else .5 if r["p"] == .5 else 0. for r in decided)/len(decided), 4)
        out["brier"] = round(sum((r["p"]-r["y"])**2 for r in decided)/len(decided), 5)
        out["log_loss"] = round(sum(-math.log(max(1e-9, r["p"] if r["y"] else 1-r["p"])) for r in decided)/len(decided), 5)
    points = [e for r in rows for e in r["points_errors"]]
    if points:
        out["points_mae"] = round(sum(points)/len(points), 2)
    return out


def season_accuracy(db: Session, season: int) -> dict:
    # Start from the forecasts that count and read only the columns used. This loaded every match
    # and result of the season first, raw TBA breakdowns included: 5 s when there were no forecasts.
    log, match = models.MatchPredictionLog, models.Match
    red_side, blue_side = aliased(models.MatchAllianceResult), aliased(models.MatchAllianceResult)
    query = (
        db.query(log.final, log.first, log.final_at, log.first_shown_at, log.backfilled, match.actual_time, match.comp_level,
                 red_side.total_score.label("red_total"), blue_side.total_score.label("blue_total"),
                 red_side.score_without_fouls.label("red_own"), blue_side.score_without_fouls.label("blue_own"))
        .select_from(log)
        .join(match, match.match_key == log.match_key)
        .join(models.Event, and_(models.Event.event_key == match.event_key, models.Event.year == season))
        .join(red_side, and_(red_side.match_key == log.match_key, red_side.alliance == "red", red_side.season_year == season))
        .join(blue_side, and_(blue_side.match_key == log.match_key, blue_side.alliance == "blue", blue_side.season_year == season))
        .filter(log.season == season, log.backfilled.is_(False), log.locked_at.is_not(None), match.actual_time.is_not(None),
                red_side.total_score >= 0, blue_side.total_score >= 0)
    )
    rows = []
    for played in query:
        shown = stored_prediction(played, played)
        p = shown.get("red_win_prob") if shown.get("available", True) else None
        if p is None:
            continue
        red, blue = played.red_total, played.blue_total
        errors = []
        for color, own in (("red", played.red_own), ("blue", played.blue_own)):
            if shown.get(f"{color}_points") is not None and own is not None:
                errors.append(abs(float(own)-float(shown[f"{color}_points"])))
        week = datetime.fromtimestamp(played.actual_time, timezone.utc)
        rows.append({"p": float(p), "y": .5 if red == blue else float(red > blue), "points_errors": errors,
                     "week": (week-timedelta(days=week.weekday())).date().isoformat(), "playoff": (played.comp_level or "qm") != "qm"})
    calibration = []
    for lo, hi in zip(BINS, BINS[1:]):
        chosen = [r for r in rows if r["y"] != .5 and lo <= max(r["p"], 1-r["p"]) < hi]
        if chosen:
            calibration.append({"favourite_from": lo, "favourite_to": min(hi, 1.), "matches": len(chosen),
                                "predicted": round(sum(max(r["p"], 1-r["p"]) for r in chosen)/len(chosen), 4),
                                "won": round(sum((r["p"] >= .5) == (r["y"] == 1.) for r in chosen)/len(chosen), 4)})
    weeks = sorted({r["week"] for r in rows})
    return {"season": season, "available": bool(rows), "overall": _summary(rows),
            "qualifications": _summary([r for r in rows if not r["playoff"]]),
            "playoffs": _summary([r for r in rows if r["playoff"]]),
            "calibration": calibration, "by_week": [{"week": w, **_summary([r for r in rows if r["week"] == w])} for w in weeks],
            "source": "forecasts shown before each match, locked when it started; never backfilled or re-tuned"}
