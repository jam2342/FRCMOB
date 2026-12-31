import unittest

from app.services.scoring import breakdown


class RebuiltHubActivityWindowsTests(unittest.TestCase):
    def test_infers_shift1_active_alliance_from_auto_fuel_count(self):
        payload = {
            "score_breakdown": {
                "red": {"hubScore": {"autoCount": 14}},
                "blue": {"hubScore": {"autoCount": 9}},
            }
        }
        shift1_active_alliance, source = breakdown._infer_rebuilt_shift1_active_alliance(payload)
        self.assertEqual(shift1_active_alliance, "blue")
        self.assertEqual(source, "auto_fuel_count")

    def test_complementary_shifts(self):
        red = {"autoCount": 5, "shift1Count": 25, "shift2Count": 1}
        blue = {"autoCount": 5, "shift1Count": 1, "shift2Count": 20}
        payload = {"score_breakdown": {"red": {"hubScore": red}, "blue": {"hubScore": blue}}}
        self.assertEqual(breakdown._infer_rebuilt_shift1_active_alliance(payload), ("red", "shift_distribution"))

    def test_only_blue_shifts(self):
        blue = {"shift1Count": 25, "shift2Count": 1}
        payload = {"score_breakdown": {"red": {}, "blue": {"hubScore": blue}}}
        self.assertEqual(breakdown._infer_rebuilt_shift1_active_alliance(payload), ("blue", "shift_distribution_partial"))


if __name__ == "__main__":
    unittest.main()
