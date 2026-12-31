from __future__ import annotations

import time
from unittest.mock import patch

from app.db import models
from app.services.events.match_times import refresh_match_times
from app.services.push import match_alerts
from tests.conftest import DBTestCase

EVENT = "2026txhou"


class MatchTimesAndAlertsTests(DBTestCase):
    def test_unknown_subscriber_events_never_trigger_upstream_requests(self):
        for index in range(3):
            self.db.add(models.PushSubscription(endpoint=f"https://fcm.googleapis.com/fake-{index}",
                                               keys={}, event_key=f"2026invented{index}", enabled=True))
        self.db.commit()
        with patch.object(match_alerts, "push_configured", return_value=True), \
                patch.object(match_alerts, "TBAClient") as upstream:
            result = match_alerts.run_match_alert_tick(self.db)
        upstream.assert_not_called()
        self.assertEqual(result["sent"], 0)

    def test_upstream_event_work_is_bounded_per_tick(self):
        now = int(time.time())
        for index in range(match_alerts.MAX_EVENTS_PER_TICK + 5):
            key = f"2026event{index}"
            self.db.add(models.Event(event_key=key, name="Disposable", year=2026))
            self.db.add(models.Match(match_key=f"{key}_qm1", event_key=key, comp_level="qm",
                                     set_number=1, match_number=1, time=now + 300))
            self.db.add(models.PushSubscription(endpoint=f"https://fcm.googleapis.com/fake-{index}",
                                               keys={}, event_key=key, enabled=True))
        self.db.commit()
        with patch.object(match_alerts, "push_configured", return_value=True), \
                patch.object(match_alerts, "TBAClient") as upstream:
            upstream.return_value.event_matches.return_value = []
            match_alerts.run_match_alert_tick(self.db)
        self.assertEqual(upstream.return_value.event_matches.call_count, match_alerts.MAX_EVENTS_PER_TICK)

    def _seed(self, *, scheduled: int, predicted: int | None = None, actual: int | None = None) -> None:
        self.db.add(models.Event(event_key=EVENT, name="Houston", year=2026))
        self.db.add(models.Team(team_key="frc118", team_number=118, nickname="Robonauts"))
        self.db.add(models.Match(
            match_key=f"{EVENT}_qm1", event_key=EVENT, comp_level="qm", set_number=1, match_number=1,
            time=scheduled, predicted_time=predicted, actual_time=actual,
        ))
        self.db.add(models.MatchTeam(
            match_key=f"{EVENT}_qm1", team_key="frc118", event_key=EVENT, alliance="red", station="r1",
        ))
        self.db.add(models.PushSubscription(
            endpoint="https://push.example/1", keys={}, event_key=EVENT, team_keys=["frc118"],
            prefs={"match_lead_minutes": 10}, enabled=True, notified={},
        ))
        self.db.commit()

    def _tick(self, tba_matches: list[dict]) -> list[dict]:
        sent: list[dict] = []

        class _TBA:
            def event_matches(self, _event_key):
                return tba_matches

        with (
            patch.object(match_alerts, "push_configured", return_value=True),
            patch.object(match_alerts, "TBAClient", _TBA),
            patch.object(match_alerts, "send_web_push", side_effect=lambda _db, _sub, body: sent.append(body) or "sent"),
        ):
            match_alerts.run_match_alert_tick(self.db)
        return sent

    def test_refresh_writes_only_changed_times_and_leaves_the_schedule(self):
        now = int(time.time())
        self._seed(scheduled=now + 3600)
        changed = refresh_match_times(
            self.db,
            event_key=EVENT,
            tba_matches=[{"key": f"{EVENT}_qm1", "time": 1, "predicted_time": now + 4000, "actual_time": None}],
        )
        match = self.db.get(models.Match, f"{EVENT}_qm1")
        self.assertEqual(changed, 1)
        self.assertEqual(match.time, now + 3600)
        self.assertEqual(match.predicted_time, now + 4000)
        self.assertIsNone(match.actual_time)
        self.assertEqual(refresh_match_times(self.db, event_key=EVENT, tba_matches=[{"key": f"{EVENT}_qm1", "predicted_time": now + 4000}]), 0)

    def test_alert_follows_the_predicted_time_when_the_field_runs_late(self):
        now = int(time.time())
        # Scheduled in 5 minutes, but the field is 40 minutes behind: no alert yet.
        self._seed(scheduled=now + 300)
        sent = self._tick([{"key": f"{EVENT}_qm1", "time": now + 300, "predicted_time": now + 2700}])
        self.assertEqual(sent, [])

    def test_alert_fires_on_the_predicted_time(self):
        now = int(time.time())
        # Scheduled an hour out, but the field is running early.
        self._seed(scheduled=now + 3600)
        sent = self._tick([{"key": f"{EVENT}_qm1", "time": now + 3600, "predicted_time": now + 420}])
        self.assertEqual(len(sent), 1)
        self.assertIn("Team 118 plays soon", sent[0]["title"])

    def test_no_alert_once_the_match_has_started(self):
        now = int(time.time())
        self._seed(scheduled=now + 300)
        sent = self._tick([{"key": f"{EVENT}_qm1", "time": now + 300, "actual_time": now - 30}])
        self.assertEqual(sent, [])


class AlertDeliveryTests(DBTestCase):
    # Two events, one subscriber each, both teams playing in five minutes. Over any number
    # of ticks a subscriber gets each alert exactly once.
    def setUp(self) -> None:
        super().setUp()
        start = int(time.time()) + 300
        for number, event in ((1, "2026aaa"), (2, "2026bbb")):
            self.db.add(models.Event(event_key=event, name=event, year=2026))
            self.db.add(models.Team(team_key=f"frc{number}", team_number=number))
            self.db.flush()
            self.db.add(models.Match(match_key=f"{event}_qm1", event_key=event, comp_level="qm", set_number=1,
                                     match_number=1, time=start, predicted_time=start))
            self.db.flush()
            self.db.add(models.MatchTeam(match_key=f"{event}_qm1", team_key=f"frc{number}", event_key=event, alliance="red", station="r1"))
            self.db.add(models.PushSubscription(endpoint=f"https://fcm.googleapis.com/{event}", keys={}, event_key=event,
                                                team_keys=[f"frc{number}"], prefs={}, enabled=True, notified={}))
        self.db.commit()

    def _ticks(self, count: int, *, failing: str | None = None, outcomes=()) -> list[str]:
        delivered: list[str] = []
        planned = iter(outcomes)

        class _TBA:
            def event_matches(self, event_key):
                if event_key == failing:
                    raise RuntimeError("TBA answered 500")
                return []

        def send(_db, _sub, body):
            outcome = next(planned, "sent")
            if outcome == "sent":
                delivered.append(body["tag"])
            return outcome

        with (
            patch.object(match_alerts, "push_configured", return_value=True),
            patch.object(match_alerts, "TBAClient", _TBA),
            patch.object(match_alerts, "send_web_push", side_effect=send),
        ):
            for _ in range(count):
                match_alerts.run_match_alert_tick(self.db)
        return sorted(delivered)

    BOTH = ["team:2026aaa_qm1:frc1", "team:2026bbb_qm1:frc2"]

    def test_an_event_tba_cannot_answer_does_not_repeat_the_others_alerts(self):
        for failing in ("2026aaa", "2026bbb"):
            with self.subTest(failing=failing):
                self.db.query(models.PushSubscription).update({"notified": {}})
                self.db.commit()
                self.assertEqual(self._ticks(4, failing=failing), self.BOTH)

    def test_an_alert_the_push_service_could_not_take_is_sent_on_a_later_tick(self):
        self.assertEqual(self._ticks(4, outcomes=["unavailable"] * 4), self.BOTH)

    def test_a_refused_alert_is_not_sent_again(self):
        self.assertEqual(self._ticks(4, outcomes=["rejected"]), self.BOTH[1:])

    def test_only_refusals_count_toward_disabling_a_subscription(self):
        from requests.exceptions import ConnectTimeout

        from app.services.push import sender

        def answer(status):
            error = sender.WebPushException("no")
            error.response = type("Response", (), {"status_code": status})()
            return error

        sub = self.db.query(models.PushSubscription).first()
        for error, outcome, failures in (
            (ConnectTimeout(), "unavailable", 0), (answer(503), "unavailable", 0), (answer(429), "unavailable", 0), (answer(403), "rejected", 1),
        ):
            with patch.object(sender, "push_configured", return_value=True), \
                    patch.object(sender, "valid_subscription_keys", return_value=True), \
                    patch.object(sender, "webpush", side_effect=error):
                self.assertEqual(sender.send_web_push(self.db, sub, {}), outcome)
            self.assertEqual(sub.failure_count, failures)
