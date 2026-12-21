from __future__ import annotations

from fractions import Fraction
from itertools import product
from random import Random

import pytest

from app.services.simulation.event_sim import QualMatch, Standing, select_alliances, simulate, simulate_rank
from app.services.simulation.rank_trials import RankTrials


def test_draft_picks_are_extrema_of_the_remaining_field():
    teams = [f"frc{n}" for n in range(1, 31)]
    for best in teams:
        strength = dict(zip(teams, range(len(teams))))
        strength[best] = len(teams)
        alliances = select_alliances(teams, strength)
        available = set(teams)
        assert len(alliances) == 8
        for captain, first, _ in alliances:
            assert captain == min(available, key=teams.index)
            available.remove(captain)
            assert first == max(available, key=strength.get)
            available.remove(first)
        for _, _, second in reversed(alliances):
            assert second == max(available, key=strength.get)
            available.remove(second)


@pytest.mark.parametrize("size", [7, 8, 23, 24, 30, 75])
def test_rank_and_playoff_mass(size):
    teams = [str(n) for n in range(size)]
    standings = {t: Standing(int(t), 10, 100) for t in teams}
    # Powers of two give every alliance a unique total. The strongest team
    # outweighs the entire rest of the field.
    strength = {t: 2 ** int(t) for t in teams}

    def total(alliance):
        return sum(strength[t] for t in alliance)

    for win in (lambda a, b: 0.5, lambda a, b: float(total(a) > total(b))):
        result = simulate(teams, standings, [], strength, win, runs=100)
        for rank, team in enumerate(reversed(teams), 1):
            assert result[team]["expected_rank"] == rank
            assert result[team]["top8"] == (rank <= 8)
        for field, slots in (("top8", min(8, size)), ("captain", 8), ("on_alliance", 24), ("win_event", 3)):
            expected = slots if size >= 24 or field == "top8" else 0
            assert sum(Fraction(str(row[field])) for row in result.values()) == expected
    if size >= 24:
        champions = {t for t in teams if result[t]["win_event"] == 1}
        assert len(champions) == 3 and teams[-1] in champions


def test_qualification_points_and_rank_follow_the_win_and_bonus_totals():
    teams = [str(i) for i in range(30)]
    standings = {t: Standing(10, 5, 100) for t in teams}
    for wins, bonus in product(range(7), range(4)):
        matches = [
            QualMatch(tuple(teams[:3]), tuple(teams[3+3*i:6+3*i]), float(i < wins),
                      {str(j): float(j < bonus) for j in range(3)}, {"bonus": 0.0}, 200, 50)
            for i in range(6)
        ]
        result = simulate(teams, standings, matches, {}, lambda a, b: 0.5, runs=10)
        earned = 3 * wins + 6 * bonus
        for t in teams[:3]:
            assert result[t]["expected_rp"] == 10 + earned
        assert sum(r["expected_rp"] for r in result.values()) == 10 * len(teams) + 6 * 3 * (3 + bonus)
        if Fraction(10 + earned, 11) > Fraction(13, 6):
            assert all(result[t]["top8"] == 1 and result[t]["expected_rank"] <= 3 for t in teams[:3])


def deterministic_ranks():
    # Two matches with changing partners. Every team plays twice and
    # distinct alliance point sums resolve ties within each pair of sides.
    teams = list("abcdef")
    standings = {t: Standing(0, 1, i) for i, t in enumerate(teams)}
    matches = [QualMatch(tuple("abc"), tuple("def"), 0.5), QualMatch(tuple("ade"), tuple("bcf"), 0.5)]
    trials = RankTrials(teams, standings, matches, runs=17)
    for first, second in product((False, True), repeat=2):
        ranks = []
        for team in teams:
            row = trials.rank(team, {0: first, 1: second})
            counts = row["rank_counts"]
            assert sum(counts) == trials.runs and counts.count(trials.runs) == 1
            ranks.append(counts.index(trials.runs) + 1)
        yield first, second, ranks


def test_forced_matches_rank_by_wins_then_points():
    for first, second, ranks in deterministic_ranks():
        winners = ("abc" if first else "def") + ("ade" if second else "bcf")
        order = sorted("abcdef", key=lambda t: (winners.count(t), t), reverse=True)
        assert ranks == [order.index(t) + 1 for t in "abcdef"]


def test_rank_distribution_matches_exact_scores_for_every_choice():
    # Reconstruct each ballot from the seed with rational averages and a
    # stable sort. No NumPy, incremental win adjustments or cached results.
    teams = list("abcdefghij")
    standings = {t: Standing(i % 3, i % 3, i * (i % 3)) for i, t in enumerate(teams)}
    matches = [
        QualMatch(tuple("abc"), tuple("def"), 0.4, {"x": 0.8}, {"x": 0.3}, 33, 27),
        QualMatch(tuple("adg"), tuple("bch"), 0.7, {}, {"x": 0.1, "y": 0.6}, 42, 39),
        QualMatch(tuple("eia"), tuple("fgX"), 0.5, {"x": 1.0}, {}, 35, 31),
    ]
    runs, seed = 101, 17
    trials = RankTrials(teams, standings, matches, runs=runs, seed=seed)
    for choices in product((None, False, True), repeat=len(matches)):
        forced = {i: win for i, win in enumerate(choices) if win is not None}
        rng = Random(seed)
        ranks = {t: [] for t in teams}
        for _ in range(runs):
            scores = {t: [s.ranking_points, s.matches, s.points] for t, s in standings.items()}
            for i, m in enumerate(matches):
                red = forced.get(i, rng.random() < m.red_win)
                for side, won, bonuses, points in ((m.red, red, m.red_bonus, m.red_points),
                                                    (m.blue, not red, m.blue_bonus, m.blue_points)):
                    rp = 3 * won + sum(rng.random() < p for p in bonuses.values())
                    for t in side:
                        if t in scores:
                            scores[t][0] += rp
                            scores[t][1] += 1
                            scores[t][2] += points
            keys = {t: (-Fraction(rp, n or 1), -Fraction(pts, n or 1), rng.random())
                    for t, (rp, n, pts) in scores.items()}
            for rank, t in enumerate(sorted(teams, key=keys.get), 1):
                ranks[t].append(rank)

        for t, sample in ranks.items():
            sample.sort()
            expected = {
                "expected_rank": round(sum(sample) / runs, 2),
                "top8": round(sum(r <= 8 for r in sample) / runs, 4),
                "top4": round(sum(r <= 4 for r in sample) / runs, 4),
                "rank_likely_best": sample[(runs - 1) // 10],
                "rank_likely_worst": sample[9 * (runs - 1) // 10],
                "rank_counts": [sample.count(r) for r in range(1, len(teams) + 1)],
            }
            assert trials.rank(t, forced) == expected, (t, choices)
            if not forced:
                assert simulate_rank(t, teams, standings, matches, runs=runs, seed=seed) == expected
