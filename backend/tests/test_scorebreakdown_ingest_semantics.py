from __future__ import annotations

import copy

from app.db import models
from app.services.events.ingest import upsert_score_breakdown_truth
from tests.conftest import DBTestCase


class ScoreBreakdownIngestSemanticsTests(DBTestCase):
    def setUp(self) -> None:
        super().setUp()
        assert self.db is not None
        self.db.add(models.Event(event_key="2026test", name="Test", year=2026))
        self.db.add(models.Match(match_key="2026test_qm1", event_key="2026test", comp_level="qm", set_number=1, match_number=1))
        for number in range(1, 7):
            self.db.add(models.Team(team_key=f"frc{number}", team_number=number, nickname=f"Team {number}"))
        self.db.flush()

    def _match(self) -> dict:
        return {
            "key": "2026test_qm1",
            "alliances": {
                "red": {"team_keys": ["frc1", "frc2", "frc3"], "score": 301},
                "blue": {"team_keys": ["frc4", "frc5", "frc6"], "score": 250},
            },
            "score_breakdown": {
                "red": {"hubScore": {"autoPoints": 90, "teleopPoints": 150, "teleopCount": 150}},
                "blue": {"hubScore": {"autoPoints": 0, "teleopPoints": 90, "teleopCount": 90}},
            },
        }

    def test_copr_estimates_auto_and_does_not_invent_batch_cycle_time(self):
        assert self.db is not None
        old_run = models.AnalysisRun(
            match_key="2026test_qm1",
            version="tba_score_breakdown_v1",
            run_kind="official_truth",
            status="completed",
        )
        self.db.add(old_run)
        self.db.flush()
        self.db.add(models.TeamMatchFinding(
            analysis_run_id=old_run.id,
            match_key="2026test_qm1",
            event_key="2026test",
            team_key="frc1",
            alliance="red",
            source="tba_score_breakdown",
            cycle_time_sec=1.5,
            auto_contribution=30.0,
        ))
        self.db.flush()
        self.db.expunge(old_run)
        result = upsert_score_breakdown_truth(
            self.db,
            event_key="2026test",
            season_year=2026,
            matches=[self._match()],
            auto_fuel_copr_by_team={
                "frc1": 60, "frc2": 30, "frc3": 0,
                "frc4": 10, "frc5": 10, "frc6": 10,
            },
        )
        self.db.flush()
        self.assertEqual(result["cleared_runs"], 1)
        self.assertEqual(result["inserted_findings"], 6)
        rows = {row.team_key: row for row in self.db.query(models.TeamMatchFinding).all()}
        self.assertEqual([rows[key].auto_contribution for key in ("frc1", "frc2", "frc3")], [60.0, 30.0, 0.0])
        self.assertTrue(all(row.cycle_time_sec is None for row in rows.values()))
        self.assertEqual(rows["frc1"].summary["status"]["auto_allocation"], "event_auto_fuel_copr")
        self.assertIsNotNone(rows["frc1"].fuel_scoring_rate)

    def test_official_final_scores_are_persisted_for_outcome_labels(self):
        assert self.db is not None
        upsert_score_breakdown_truth(
            self.db,
            event_key="2026test",
            season_year=2026,
            matches=[self._match()],
        )
        self.db.flush()
        finding = self.db.query(models.TeamMatchFinding).first()
        self.assertEqual(finding.summary["red_score"], 301)
        self.assertEqual(finding.summary["blue_score"], 250)

    def test_missing_copr_leaves_auto_unknown(self):
        assert self.db is not None
        upsert_score_breakdown_truth(
            self.db,
            event_key="2026test",
            season_year=2026,
            matches=[self._match()],
        )
        self.db.flush()
        rows = {row.team_key: row for row in self.db.query(models.TeamMatchFinding).all()}
        self.assertIsNone(rows["frc1"].auto_contribution)
        self.assertEqual(rows["frc1"].summary["status"]["auto_allocation"], "unknown")
        self.assertEqual(rows["frc4"].auto_contribution, 0.0)

    def test_zero_output_robot_still_counts_as_an_official_match(self):
        assert self.db is not None
        match = self._match()
        match["score_breakdown"]["blue"]["hubScore"] = {"autoPoints": 0, "teleopPoints": 0, "teleopCount": 0}
        result = upsert_score_breakdown_truth(
            self.db,
            event_key="2026test",
            season_year=2026,
            matches=[match],
        )
        self.db.flush()
        self.assertEqual(result["inserted_findings"], 6)
        blue = self.db.query(models.TeamMatchFinding).filter_by(team_key="frc4").one()
        self.assertEqual(blue.climb_success_prob, 0.0)
        self.assertIsNone(blue.cycle_time_sec)

    def _rows(self) -> dict[tuple[str, str], tuple]:
        # Columns, not objects: SQLite hands a deleted row's id to the next one.
        self.db.flush()
        f = models.TeamMatchFinding
        return {
            (match_key, team_key): tuple(values)
            for match_key, team_key, *values in self.db.query(
                f.match_key, f.team_key, f.alliance, f.station, f.fuel_scoring_rate, f.auto_contribution, f.climb_success_prob, f.summary)
        }

    def _ids(self) -> dict[str, set[int]]:
        ids: dict[str, set[int]] = {}
        for match_key, row_id in self.db.query(models.TeamMatchFinding.match_key, models.TeamMatchFinding.id):
            ids.setdefault(match_key, set()).add(row_id)
        return ids

    def _ingest(self, matches: list[dict], **coprs: float) -> dict:
        return upsert_score_breakdown_truth(
            self.db, event_key="2026test", season_year=2026, matches=matches,
            auto_fuel_copr_by_team={f"frc{n}": coprs.get(f"frc{n}", 10.0) for n in range(1, 7)},
        )

    def test_repeated_and_partial_ingests_end_where_one_ingest_of_the_last_payload_does(self):
        # f(f(x)) = f(x), and the stored rows depend only on the last payload, never the path.
        self.db.add(models.Match(match_key="2026test_qm2", event_key="2026test", comp_level="qm", set_number=1, match_number=2))
        self.db.flush()
        one, two = self._match(), {**self._match(), "key": "2026test_qm2"}
        corrected = copy.deepcopy(two)
        corrected["alliances"]["red"]["score"] = 341
        corrected["score_breakdown"]["red"]["hubScore"]["teleopCount"] = 190
        without_breakdown = {**two, "score_breakdown": None}

        self._ingest([one, two])
        first, ids = self._rows(), self._ids()
        again = self._ingest([one, two])
        self.assertEqual((again["inserted_runs"], again["cleared_runs"], again["unchanged_matches"]), (0, 0, 2))
        self.assertEqual((self._rows(), self._ids()), (first, ids))

        fixed = self._ingest([one, corrected])
        self.assertEqual((fixed["inserted_runs"], fixed["cleared_runs"], fixed["unchanged_matches"]), (1, 1, 1))
        self.assertEqual(self._ids()["2026test_qm1"], ids["2026test_qm1"])
        by_path = self._rows()
        self.assertEqual({key for key in by_path if by_path[key] != first[key]}, {("2026test_qm2", f"frc{n}") for n in range(1, 7)})
        clear = self._ingest([])
        self.assertEqual((clear["cleared_runs"], self._rows()), (2, {}))
        self._ingest([one, corrected])
        self.assertEqual(self._rows(), by_path)

        self._ingest([one, without_breakdown])
        self.assertEqual({key for key, _team in self._rows()}, {"2026test_qm1"})

        # The event's auto split moves every match that uses it, and only the auto column.
        self._ingest([one, two], frc1=60.0)
        moved = self._rows()
        self.assertEqual({key for key in moved if moved[key] != first[key]}, {(m, f"frc{n}") for m in ("2026test_qm1", "2026test_qm2") for n in (1, 2, 3)})
        self.assertEqual(self.db.query(models.AnalysisRun).count(), 2)
        self.assertEqual(self.db.query(models.AnalysisRunContext).count(), 2)
