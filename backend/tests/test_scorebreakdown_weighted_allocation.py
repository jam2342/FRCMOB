from fractions import Fraction
from itertools import permutations, product

import pytest

from app.services.scoring.truth import _parse_2026_alliance_truth, _truth_context

TEAMS = ["frc1", "frc2", "frc3"]


def test_auto_conserves_hub_fuel_and_credits_only_the_climbing_robot():
    context = _truth_context()
    for weights in product((-5, 0, 7, 30, 60), repeat=3):
        total = sum(w for w in weights if w > 0)
        for climber in range(1, 4):
            rows = _parse_2026_alliance_truth(
                team_keys=TEAMS, alliance="red", context=context,
                breakdown={"hubScore": {"autoPoints": 90}, f"autoTowerRobot{climber}": "Level1"},
                auto_fuel_copr_by_team=dict(zip(TEAMS, weights)),
            )
            assert [r["team_key"] for r in rows] == TEAMS
            if not total:
                assert all(r["auto_points"] is None and r["status"]["auto_allocation"] == "unknown" for r in rows)
                continue
            shares = [r["auto_points"] - 15 * (i == climber) for i, r in enumerate(rows, 1)]
            assert sum(shares) == pytest.approx(90, abs=1e-12)
            for share, w, row in zip(shares, weights, rows):
                assert share == pytest.approx(float(Fraction(90 * max(0, w), total)), abs=1e-12)
                assert row["status"]["auto_allocation"] == "event_auto_fuel_copr"


def test_incomplete_auto_evidence_never_identifies_individual_scores():
    for mask in range(7):
        rows = _parse_2026_alliance_truth(
            team_keys=TEAMS, alliance="blue", context=_truth_context(),
            breakdown={"hubScore": {"autoPoints": 90}},
            auto_fuel_copr_by_team={t: 60 // (i + 1) for i, t in enumerate(TEAMS) if mask & (1 << i)},
        )
        assert len(rows) == len(TEAMS)
        assert all(r["auto_points"] is None and r["status"]["auto_allocation"] == "unknown" for r in rows)


def test_teleop_proportions_conserve_both_totals_on_each_side_of_the_cap():
    context = _truth_context()
    for weights in (None, (4, 1, 1), (1, 2, 4)):
        by_team = dict(zip(TEAMS, weights)) if weights else None
        ratios = dict(zip(TEAMS, weights or (1, 1, 1)))
        for order in permutations(TEAMS):
            for points, count in ((120, 60), (60, 62), (60, 63), (60, 64), (60, 90)):
                rows = _parse_2026_alliance_truth(
                    team_keys=list(order), alliance="red", context=context,
                    breakdown={"hubScore": {"teleopCount": count, "teleopPoints": points}, "totalTeleopPoints": points},
                    team_weight_by_key=by_team,
                )
                capped = 20 * count > 21 * points
                for field, total in (("teleop_points", points), ("teleop_score_count", points if capped else count)):
                    assert sum(r[field] for r in rows) == pytest.approx(total, abs=1e-12)
                    for row in rows:
                        share = Fraction(total * ratios[row["team_key"]], sum(ratios.values()))
                        assert row[field] == pytest.approx(float(share), abs=1e-12)
                        assert row["status"]["teleop_count_capped_to_points"] == capped
