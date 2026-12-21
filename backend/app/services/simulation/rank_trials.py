from __future__ import annotations

import random
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from app.services.simulation.event_sim import QualMatch, Standing


class RankTrials:
    # One column per trial. Choices change win RP only, so every team and every
    # scenario can share the same bonuses, match counts, points and tie draws.
    def __init__(
        self, teams: list[str], standings: dict[str, Standing], remaining: list[QualMatch],
        *, runs: int, seed: int = 7,
    ):
        self.index = {team: i for i, team in enumerate(teams)}
        self.runs = runs
        self.remaining = remaining
        initial = [standings[t] for t in teams]
        matches = np.array([s.matches for s in initial])
        points = np.array([s.points for s in initial], dtype=float)
        rp = np.array([s.ranking_points for s in initial], dtype=float)
        self.rp = np.repeat(rp[:, None], runs, axis=1)
        self.red_won = np.empty((len(remaining), runs), dtype=bool)

        # Match _play_quals' MT19937 seed and draw order, including certain
        # outcomes. Generate in batches to cap temporary memory on large events.
        state = random.Random(seed).getstate()[1]
        rng = np.random.RandomState(0)
        rng.set_state(("MT19937", state[:-1], state[-1], 0, 0.0))
        width = len(teams) + sum(1 + len(m.red_bonus) + len(m.blue_bonus) for m in remaining)
        self.ties = np.empty_like(self.rp)
        batch = max(1, 512_000 // width)
        for start in range(0, runs, batch):
            stop = min(start + batch, runs)
            draws = iter(rng.random_sample((stop - start, width)).T)
            for i, m in enumerate(remaining):
                red = next(draws) < m.red_win
                self.red_won[i, start:stop] = red
                for side, won, bonus, pts in (
                    (m.red, red, m.red_bonus, m.red_points),
                    (m.blue, ~red, m.blue_bonus, m.blue_points),
                ):
                    earned = 3.0 * won
                    for p in bonus.values():
                        earned += next(draws) < p
                    for team in side:
                        j = self.index.get(team)
                        if j is None:
                            continue  # A lineup can include an unranked B team.
                        self.rp[j, start:stop] += earned
                        if start == 0:
                            matches[j] += 1
                            points[j] += pts
            for row in self.ties:
                row[start:stop] = next(draws)

        self.games = np.maximum(matches, 1)
        self.points = points / self.games
        self.rp[matches == 0] = 0
        self.points[matches == 0] = 0

        for array in (self.rp, self.ties, self.games, self.points, self.red_won):
            array.setflags(write=False)

    @property
    def nbytes(self) -> int:
        return sum(a.nbytes for a in (self.rp, self.ties, self.games, self.points, self.red_won))

    def rank(self, team: str, forced_red: dict[int, bool]) -> dict:
        # Never mutate the shared trials. An overturned win transfers three
        # points from each member of the old winning side to the new one.
        rp = self.rp.copy()
        for i, red_wins in forced_red.items():
            delta = 3.0 * red_wins - 3.0 * self.red_won[i]
            match = self.remaining[i]
            for side, change in ((match.red, delta), (match.blue, -delta)):
                for member in side:
                    if member in self.index:
                        rp[self.index[member]] += change

        rp /= self.games[:, None]
        target = self.index[team]
        # Count strictly better keys. Equal random draws retain roster order,
        # just as in Python's stable sort.
        better_tie = self.ties < self.ties[target]
        better_tie[:target] |= self.ties[:target] == self.ties[target]
        better_points = (self.points > self.points[target])[:, None]
        same_points = (self.points == self.points[target])[:, None]
        ahead = (rp > rp[target]) | ((rp == rp[target]) & (better_points | (same_points & better_tie)))
        ranks = np.count_nonzero(ahead, axis=0)
        counts = np.bincount(ranks, minlength=len(self.index))
        cumulative = counts.cumsum()

        def percentile(q: float) -> int:
            return int(cumulative.searchsorted(int(q * (self.runs - 1)), side="right")) + 1

        return {
            "expected_rank": round((self.runs + int(ranks.sum())) / self.runs, 2),
            "top8": round(int(counts[:8].sum()) / self.runs, 4),
            "top4": round(int(counts[:4].sum()) / self.runs, 4),
            "rank_likely_best": percentile(0.1),
            "rank_likely_worst": percentile(0.9),
            "rank_counts": counts.tolist(),
        }
