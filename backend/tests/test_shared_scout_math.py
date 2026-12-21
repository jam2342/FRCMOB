import math
from fractions import Fraction
from itertools import product
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.services.auto_scout.common import _approx_track_coverage, _safe_float


@pytest.mark.parametrize("value, expected", [(None, None), ("", None), ("bad", None), ("1.25", 1.25), (0, 0.0)])
def test_shared_conversion_keeps_existing_missing_value_semantics(value, expected):
    assert _safe_float(value) == expected


def test_shared_conversion_keeps_nonfinite_input_behavior():
    # This refactor is not a new validation policy for existing predictors.
    assert math.isnan(_safe_float("nan"))
    assert _safe_float("inf") == math.inf


def test_track_coverage_is_normalized_diameter_independent_of_order_and_offset():
    for duration in (1, 100, 160):
        config = SimpleNamespace(phases=SimpleNamespace(total_sec=duration))
        with patch("app.services.auto_scout.common.load_game_config", return_value=config):
            for count in range(4):
                for times in product((0, 10, 30, 90, 100, 150, 160, 161), repeat=count):
                    span = max((abs(x - y) for x in times for y in times), default=0)
                    coverage = min(Fraction(span, duration), 1)
                    for offset in (0, 1000):
                        tracks = [SimpleNamespace(time_sec=t + offset) for t in times]
                        assert _approx_track_coverage(tracks) == (float(coverage), span)
