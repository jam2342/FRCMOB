from __future__ import annotations

import unittest
from decimal import Decimal, localcontext
from fractions import Fraction
from itertools import combinations_with_replacement

import pytest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import routes_events
from app.db import models
from app.db.base import Base
from app.services.events import win_probability as wp

RED = ["frc1", "frc2", "frc3"]
BLUE = ["frc4", "frc5", "frc6"]


def add_result(db, match_key, event_key, red_teleop, blue_teleop, red=RED, blue=BLUE):
    # An alliance result as ingest stores it (scoring/alliance_results.py).
    for alliance, teams, teleop, other in (("red", red, red_teleop, blue_teleop), ("blue", blue, blue_teleop, red_teleop)):
        db.add(models.MatchAllianceResult(
            match_key=match_key, alliance=alliance, event_key=event_key, season_year=2026,
            team_keys=list(teams), surrogate_team_keys=[], dq_team_keys=[],
            total_score=int(teleop), score_without_fouls=int(teleop),
            result="win" if teleop > other else "loss" if teleop < other else "tie",
            components={
                "teleop_hub_points": teleop, "auto_hub_points": 0,
                "robot_auto_tower_points": [0.0, 0.0, 0.0], "robot_endgame_tower_points": [0.0, 0.0, 0.0],
            },
            raw_breakdown={},
        ))
    db.commit()


class TeamModelWinProbabilityTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite+pysqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.db = sessionmaker(bind=engine, autoflush=False)()
        for n in range(1, 7):
            self.db.add(models.Team(team_key=f"frc{n}", team_number=n))
        for event_key, start in (("2026prior", 1_000), ("2026here", 10_000)):
            self.db.add(models.Event(event_key=event_key, name=event_key, year=2026))
            for number in (1, 2, 3):
                match_key = f"{event_key}_qm{number}"
                self.db.add(models.Match(match_key=match_key, event_key=event_key, comp_level="qm", set_number=1, match_number=number, time=start + number))
                for alliance, teams in (("red", RED), ("blue", BLUE)):
                    for team in teams:
                        self.db.add(models.MatchTeam(match_key=match_key, team_key=team, event_key=event_key, alliance=alliance, station=None))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def _predictions(self):
        order = [(f"2026here_qm{n}", RED, BLUE) for n in (1, 2, 3)]
        return wp.match_predictions(self.db, "2026here", order)

    def test_a_played_match_keeps_the_prediction_made_before_it(self):
        add_result(self.db, "2026here_qm1", "2026here", 300, 100)
        predictions = self._predictions()
        margin, sd, seen, _prediction, _features = predictions["2026here_qm1"]
        # Nothing known before the first match: six season priors, an even match.
        self.assertAlmostEqual(margin, 0.0)
        self.assertEqual(seen, 0)
        # The next match (not played yet) is forecast from what qm1 showed.
        margin2, sd2, seen2, _prediction2, _features2 = predictions["2026here_qm2"]
        self.assertGreater(margin2, 0.0)
        self.assertEqual(seen2, 1)
        self.assertLess(sd2, sd)

    def test_earlier_events_carry_into_this_one(self):
        add_result(self.db, "2026prior_qm1", "2026prior", 320, 90)
        add_result(self.db, "2026prior_qm2", "2026prior", 310, 100)
        margin, _sd, seen, _prediction, _features = self._predictions()["2026here_qm1"]
        self.assertGreater(margin, 100.0)
        self.assertEqual(seen, 0)

    def test_a_later_match_never_informs_an_earlier_one(self):
        # qm3 was played before qm2 (postponed qm2): qm2's result can't move qm3's prediction.
        self.db.get(models.Match, "2026here_qm3").actual_time = 10_001
        self.db.get(models.Match, "2026here_qm1").actual_time = 10_000
        self.db.get(models.Match, "2026here_qm2").actual_time = 10_050
        self.db.commit()
        add_result(self.db, "2026here_qm1", "2026here", 200, 200)
        add_result(self.db, "2026here_qm3", "2026here", 200, 200)
        before = self._predictions()["2026here_qm3"]
        add_result(self.db, "2026here_qm2", "2026here", 400, 50)
        after = self._predictions()["2026here_qm3"]
        self.assertEqual(before, after)

    def test_schedule_uses_the_team_model_and_keeps_the_rating_number(self):
        add_result(self.db, "2026here_qm1", "2026here", 300, 100)
        for team in RED + BLUE:
            self.db.add(models.EventTeamRating(event_key="2026here", team_key=team, rating_0_100=50.0, confidence_0_1=0.5))
        self.db.commit()
        payload = routes_events.get_event_schedule_with_synergy(
            event_key="2026here", db=self.db,
        )
        by_key = {row["match_key"]: row["prediction"] for row in payload["matches"]}
        self.assertEqual(by_key["2026here_qm1"]["source_label"], "deterministic_team_model_v3")
        self.assertAlmostEqual(by_key["2026here_qm1"]["red_win_prob"], 0.5)
        second = by_key["2026here_qm2"]
        margin, sd, seen, _prediction, _features = self._predictions()["2026here_qm2"]
        self.assertAlmostEqual(second["red_win_prob"], round(wp.red_win_prob(margin, sd, matches_seen=seen), 4))
        self.assertGreater(second["red_win_prob"], 0.5)
        self.assertEqual(second["red_win_prob_rating"], 0.5)
        self.assertEqual(payload["points_prediction_count"], 3)

    def test_schedule_ranks_each_alliance_against_the_season(self):
        add_result(self.db, "2026prior_qm1", "2026prior", 320, 90)
        add_result(self.db, "2026prior_qm2", "2026prior", 310, 100)
        add_result(self.db, "2026here_qm1", "2026here", 300, 100)
        payload = routes_events.get_event_schedule_with_synergy(event_key="2026here", db=self.db)
        second = {row["match_key"]: row["prediction"] for row in payload["matches"]}["2026here_qm2"]
        _margin, _sd, _seen, prediction, _features = self._predictions()["2026here_qm2"]
        self.assertEqual(second["red_points"], round(prediction.red_mean, 1))
        self.assertEqual(second["blue_points"], round(prediction.blue_mean, 1))
        # Red has outscored blue all season, so its expected points rank higher.
        self.assertGreater(second["red_strength_pct"], second["blue_strength_pct"])
        for key in ("red_strength_pct", "blue_strength_pct"):
            self.assertTrue(0.0 <= second[key] <= 100.0)


def test_win_probability_matches_high_precision_odds():
    # The fitted coefficients are fixed inputs. Use odds at 60 digits and
    # independently check symmetry, monotonicity and the two saturation limits.
    with localcontext() as ctx:
        ctx.prec = 60
        for seen, playoff, scale in ((0, False, "1.827"), (1, False, "2.238"), (2, False, "2.238"),
                                     (3, False, "2.633"), (5, False, "2.633"), (0, True, "2.244"), (5, True, "2.244")):
            for sd in (0, 1, 30, 50, 90, 500):
                previous = 0.0
                for margin in range(-400, 401, 5):
                    exponent = Decimal(scale) * margin / max(Decimal(sd), Decimal("0.000001"))
                    odds = max(-Decimal(30), min(Decimal(30), exponent)).exp()
                    expected = float(odds / (1 + odds))
                    p = wp.red_win_prob(margin, sd, seen, playoff=playoff)
                    q = wp.red_win_prob(-margin, sd, seen, playoff=playoff)
                    assert p == pytest.approx(expected, rel=1e-14, abs=0)
                    assert 0 < p < 1 and p >= previous
                    assert abs(p + q - 1) <= 3e-16
                    previous = p


def test_percentile_equals_probability_of_beating_a_uniform_draw_with_half_credit_for_ties():
    for length in range(1, 8):
        for scale in combinations_with_replacement((10, 20, 30, 40), length):
            for value in (*range(5, 46, 5), 99):
                credits = sum(2 * (value > x) + (value == x) for x in scale)
                exact = Fraction(100 * credits, 2 * length)
                assert wp.strength_percentile(list(scale), value) == float(round(exact, 1))
    assert wp.strength_percentile([], 25) is None
    for value in (float("nan"), float("inf"), -float("inf")):
        assert wp.strength_percentile([10, 20, 30, 40], value) is None


if __name__ == "__main__":
    unittest.main()


class WinCorrectionTests(unittest.TestCase):
    def _row(self, z: float) -> list[float]:
        # 14 features: a red edge of z standard deviations, everything else neutral.
        return [z, z * 0.6, z * 0.6, 1.7 * z, z * 0.3, z * 0.2, 0.0, 0.0, 0.0, 0.5, 0.5, 0.5, 0.0, 0.5]

    def test_the_network_moves_with_the_margin_and_stays_a_probability(self):
        from unittest.mock import patch

        from app.services.ratings import win_correction

        with patch.object(win_correction, "CORRECTION_BLEND", 1.0):
            self.assertTrue(win_correction.active(2026))
            low, even, high = (win_correction.corrected(2026, 0.5, self._row(z)) for z in (-2.0, 0.0, 2.0))
            self.assertTrue(0.0 < low < even < high < 1.0)
            self.assertGreater(high, 0.8)
            # No weights for a season: the deterministic answer, untouched.
            self.assertFalse(win_correction.active(2031))
            self.assertEqual(win_correction.corrected(2031, 0.42, self._row(1.0)), 0.42)
        with patch.object(win_correction, "CORRECTION_BLEND", 0.0):
            self.assertEqual(win_correction.corrected(2026, 0.42, self._row(1.0)), 0.42)

    def test_shipped_weights_match_the_feature_count(self):
        import json
        from pathlib import Path

        import app.services.ratings.win_correction as module

        data = json.loads((Path(module.__file__).parent / "data" / "win_correction_2026.json").read_text())
        self.assertEqual(data["features"], len(self._row(0.0)))
        self.assertLess(data["report"]["holdout"]["corrected_brier"], data["report"]["holdout"]["team_model_brier"])
