# Carries a season replay on from the last run whose matches haven't changed, instead of
# starting over. Runs are never changed once published, so keeping an older one costs only
# its memory.
from __future__ import annotations

import threading
from typing import Any, Callable

from app.services.ratings.replay import MatchResult

# How far behind the newest run an older one is kept. Events post out of order: on the
# busiest day of 2026 (March 21, 38 events) 37 % of refreshes had a result that belonged
# before one already replayed, by 25 matches at most, and each replayed the whole season.
CHECKPOINT_GAP = 200


def _same_to_the_model(a: MatchResult, b: MatchResult) -> bool:
    # Everything but `robots`: per-robot points are only shown, and TBA re-estimates every
    # earlier match's auto split after each new one.
    return (
        a.card == b.card
        and (a.red_score, a.blue_score, a.red_points, a.blue_points) == (b.red_score, b.blue_score, b.red_points, b.blue_points)
        and a.red_components == b.red_components
        and a.blue_components == b.blue_components
    )


def _starts_with(results: list[MatchResult], earlier: list[MatchResult]) -> bool:
    return len(earlier) <= len(results) and all(map(_same_to_the_model, earlier, results))


class RunHistory:
    def __init__(self) -> None:
        self.runs: tuple[Any, ...] = ()  # oldest first; the last is the newest run
        self.lock = threading.Lock()  # held from resume() to add() by callers with no lock of their own

    def resume(self, results: list[MatchResult], usable: Callable[[Any], bool]) -> Any | None:
        # The longest earlier run that a replay of `results` would pass through.
        for run in reversed(self.runs):
            if usable(run) and _starts_with(results, run.results):
                return run
        return None

    def checkpoint_at(self, start: int, total: int) -> int | None:
        # Where a long replay should leave a checkpoint, so the next late result has one.
        at = total - CHECKPOINT_GAP
        return at if at > start else None

    def add(self, run: Any, resumed: Any | None, checkpoint: Any | None) -> None:
        kept: tuple[Any, ...] = ()
        if resumed is not None:
            at = next(i for i, known in enumerate(self.runs) if known is resumed)
            kept = self.runs[: at + 1]
        if checkpoint is not None:
            kept = (*kept, checkpoint)
        # Each kept run is a full gap behind the next, so the older of two always reaches back
        # past a late result, however recent the newer one is.
        spaced: tuple[Any, ...] = ()
        for candidate in kept:
            if not spaced or len(candidate.results) - len(spaced[-1].results) >= CHECKPOINT_GAP:
                spaced = (*spaced, candidate)
        spaced = spaced[-2:]
        for older in spaced:
            # The same matches, so one copy of them serves every kept run.
            older.results = run.results[: len(older.results)]
        self.runs = (*spaced, run)
