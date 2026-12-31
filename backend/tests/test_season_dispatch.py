from __future__ import annotations

import unittest

from app.services.scoring.truth import _extract_score_breakdown_truth_rows
from app.services.season_config import UnsupportedSeasonRulesError


class SeasonDispatchTests(unittest.TestCase):
    def test_future_score_breakdown_rules_fail_closed(self):
        with self.assertRaisesRegex(UnsupportedSeasonRulesError, "season 2027"):
            _extract_score_breakdown_truth_rows(
                match={},
                season_year=2027,
                context={},
            )


if __name__ == "__main__":
    unittest.main()
