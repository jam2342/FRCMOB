# Forecast and cache guarantees

## Check the running code against Lean

With the backend dependencies and Lean 4.37.1 installed through elan, run
the following from the repository root.

```sh
cd backend
APP_ENV=development .venv/bin/python -m pytest -q ../proofs/test_proofs.py
```

This command runs the actual middleware and rank calculator. It sends their
Boolean decisions and integer ranks to Lean as propositions. Lean checks
the 11 general theorems and uses `decide` to check 68 concrete results.
Lean warnings fail this command. The ordinary backend suite runs the numerical
and exhaustive Python checks without requiring Lean. Run the command above
separately for the Lean checks.

| Scope | Independent check | Limits |
| --- | --- | --- |
| Cache headers | The Lean decision table covers all 64 combinations of six flags. Python also checks four body splits per state. | URL parsing and infrastructure need their own checks. |
| Qualification rank | Lean computes six ranks for each of four possible winner pairs. | One schedule, equal match counts and distinct tiebreak points. |
| What-if distribution | Python recomputes scores with rational averages and a stable sort for 27 choices across three matches, 101 trials and ten ranked teams. | Depends on the draw order and the specified seed. |
| Online ratings | The estimated mean and covariance must solve the batch ridge regression equations after every prefix. | Zero process noise, three noise regimes, floating-point tolerance. |
| Win probabilities | Compare against 60-digit decimal odds across 6,762 inputs. | Checks the formula for the specified coefficients. Predictive accuracy needs held-out results. |
| Production startup | Enumerate 640 combinations of security settings, origin lists and credential lengths. | Uses synthetic configuration only. |

The API also checks mean rank from the sum of histogram tails.
`mean_numerator` proves this equals the rank-weighted sum for every finite
list of natural-number counts. The monotonicity theorems require each rival
to gain at most as much ranking score as the chosen team, with tiebreakers
fixed. Unequal match counts can invalidate that premise.

## Why these checks can catch errors

The rating check uses a matrix X with one row per alliance and one column
per team. A one records membership. With a constant prior mean m, prior
variance v, observation variance s and score vector y, define
P = I/v + XᵀX/s. After each match the online estimate must satisfy
Pμ = m·1/v + Xᵀy/s and PΣ = I. Positive v makes P invertible, so these
equations determine both the mean and the entire covariance matrix.
They do not repeat the incremental update in the application.

In disposable copies, removing the three-point adjustment broke the
distribution check. Reversing the points tiebreaker kept the forced ranks
deterministic but caused Lean to reject all four winner pairs. These checks
can detect a mismatch between the specification and the code. A rule that
both get wrong still needs independent review.

## Ranking one team

[Forecast.lean](Forecast.lean) covers the rank and point updates in
[RankTrials](../backend/app/services/simulation/rank_trials.py).
For a fixed trial, keep the same bonus and tie draws. Flipping a win changes
each red team's ranking points by 3 × (new red win − old red win), with the
opposite change for blue. Applying the identity once per changed match gives
the total adjustment. This relies on the current model, where forcing a
winner leaves bonus probabilities and predicted alliance points unchanged.

A team's rank is one plus the number of teams ahead of it. The ordering uses
ranking points per match, points per match, the random tie draw and finally
roster order. The proof assumes the sorted permutation respects that ordering.

For R trials and T teams, the scan visits RT rows. If the only way to learn
whether an opponent is ahead is to inspect its answer, even an adaptive
algorithm must inspect every opponent on the all-false input. Any missed
answer could change the rank. With independent answers across trials this
gives a worst-case lower bound of R(T − 1). The scan therefore has optimal
asymptotic order in that model. An index, correlated outcomes or previously
known ranks change the assumptions.

Preparing the trials still costs O(R(M + T)) for M remaining matches with
fixed alliance sizes and bounded bonuses. A follow-up costs O(M + R(T + F))
for F forced matches, excluding database access. The cache holds up to 16
events per process, with up to 2 MiB of retained trial arrays each. This
excludes event metadata, temporary arrays and work in flight.

## Local measurements

The baseline was commit `85bdc94`. Both versions ran on the same Mac with
Python 3.11.16, NumPy 2.4.6 and PostgreSQL 17.12. Each isolated database
schema contained one event's roster and qualification schedule in match
number order. Only the first 25 qualifications for 2026bcvi had results.
The other two events started before qualifications. The season model was
loaded before timing. The table excludes network and HTTP serialization.

| Event | Teams | Remaining | First what-if, ms | Follow-up median, ms | Speedup on follow-ups | Full forecast, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2026caasv | 34 | 68 | 297.71 → 20.85 | 332.09 → 2.80 | 118× | 1191.79 → 427.24 |
| 2026bcvi | 44 | 49 | 305.02 → 14.83 | 294.53 → 2.41 | 122× | 954.89 → 270.83 |
| 2026arc | 75 | 125 | 772.96 → 23.47 | 690.32 → 3.49 | 198× | 1611.66 → 752.55 |

Each series used the first red team in the next match. For requests i = 0
through 12, force wins for its first i mod 5 matches and losses for floor(i/5)
matches starting at its sixth. Time the route including session cleanup.
The median uses requests 1–12. Run one full forecast after the series.
All 39 responses and three full forecasts matched after excluding the
forecast timer. These are quiet-machine measurements. During a concurrent
Redis build the optimized route took up to 95 ms on a follow-up.

## Cache safety

[EdgeCache.lean](EdgeCache.lean) models the response phases in
[edge_cache.py](../backend/app/api/edge_cache.py). Once classified private,
a response stays private for every possible sequence of chunk sizes.
The retained body prefix never exceeds the configured limit. This bound
excludes the incoming chunk, Python object overhead and ETag processing.

The proofs assume correct input classification, finite scores, whole ranking
points within the exact range of binary64, and equivalent random draws.
They do not verify the Python runtime, the random generator state transfer,
database isolation, CDN behavior or wall-clock latency.
