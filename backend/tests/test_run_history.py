from __future__ import annotations

from dataclasses import replace
import random
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.services.ratings import run_history, team_model_service as service
from app.services.ratings.strength import MatchPoints
from app.services.ratings.team_model import SeasonTeamModel
from tests.test_team_model import _season

GAP = 20


class ResumedReplayTests(unittest.TestCase):
    # A resumed run must be the run a replay from the start gives, whatever order the
    # results arrived in: the replay is a function of the sorted results alone.
    def setUp(self):
        service.clear_cache()
        self.addCleanup(service.clear_cache)
        self.results = _season(events=3, per_event=40).results
        gap = patch.object(run_history, "CHECKPOINT_GAP", GAP)
        gap.start()
        self.addCleanup(gap.stop)

    def _compute(self, results):
        observed = []
        real = SeasonTeamModel.observe
        with (
            patch.object(service, "load_season", return_value=SimpleNamespace(results=list(results))),
            patch.object(service, "season_prior_multipliers", return_value=({}, {})),
            patch.object(SeasonTeamModel, "observe", lambda model, r: (observed.append(r), real(model, r))[1]),
        ):
            return service._compute(MagicMock(), 2026, (len(results),)), len(observed)

    def _facts(self, run):
        return (run.before_match, run.played_total, run.played_here, run.changes, run.robots_here,
                {key: run.model.team_points(*key) for key in run.played_here})

    def _fresh(self, results):
        kept = dict(service._cache), dict(service._history)
        service.clear_cache()
        run, _ = self._compute(results)
        service._cache.update(kept[0])
        service._history.clear()
        service._history.update(kept[1])
        return self._facts(run)

    def test_results_arriving_in_any_order_give_exactly_the_full_replay(self):
        for seed in range(5):
            service.clear_cache()
            rng = random.Random(seed)
            # Each match posts up to 6 places late, like fields that report at different speeds.
            arrival = sorted(range(len(self.results)), key=lambda i: i + rng.uniform(0, 6))
            known = set(arrival[:60])
            self._compute([r for i, r in enumerate(self.results) if i in known])
            replayed = []
            for step in range(60, len(arrival), 3):
                known |= set(arrival[step:step + 3])
                results = [r for i, r in enumerate(self.results) if i in known]
                run, count = self._compute(results)
                replayed.append(count)
                if step % 15 == 0:
                    self.assertEqual(self._facts(run), self._fresh(results))
            # A checkpoint is one gap behind at first and always within two, plus the new ones.
            self.assertLessEqual(max(replayed), 3 * GAP)

    def test_new_auto_estimates_for_old_matches_do_not_restart_the_replay(self):
        # TBA re-estimates every earlier match's auto split after each result. The model
        # rates alliance totals, so only the per-robot points shown may change.
        def with_robots(result, value):
            card = result.card
            return replace(result, robots={
                team: MatchPoints(match_key=card.match_key, time=card.time, teleop=1.0, auto=value, climb=0.0)
                for team in card.red + card.blue
            })

        self._compute([with_robots(r, 1.0) for r in self.results[:-1]])
        moved = [with_robots(r, 2.0) for r in self.results]
        run, count = self._compute(moved)
        self.assertEqual(count, 1)
        self.assertEqual({p.auto for points in run.robots_here.values() for p in points}, {2.0})
        self.assertEqual(self._facts(run), self._fresh(moved))

    def test_a_correction_is_never_lost(self):
        # At every depth, the resumed run has the corrected score, and older corrections
        # than any checkpoint replay from the start.
        self._compute(self.results[:-1])
        for depth in (1, GAP - 1, GAP + 1, len(self.results) - 1):
            corrected = list(self.results)
            old = corrected[-depth - 1]
            corrected[-depth - 1] = replace(old, red_score=old.red_score + 40, red_components={
                key: value + 40 if isinstance(value, (int, float)) and not isinstance(value, bool) else value
                for key, value in old.red_components.items()
            })
            run, count = self._compute(corrected)
            self.assertGreater(count, depth)
            self.assertEqual(self._facts(run), self._fresh(corrected))

    def test_published_runs_never_change(self):
        first, _ = self._compute(self.results[:-5])
        before = self._facts(first)
        self._compute(self.results[:-6] + self.results[-5:])
        self._compute(self.results)
        self.assertEqual(self._facts(first), before)
