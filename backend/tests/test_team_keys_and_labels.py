# A team has one key however it was typed, and a match one name wherever it is shown. A B team
# (frc100B) is stored with a capital letter and compared in lowercase; five screens used to
# reject it.
from __future__ import annotations

import asyncio
from datetime import datetime
from itertools import product
import json
from pathlib import Path
import re
from unittest import mock

from sqlalchemy.orm import sessionmaker

from app.api import routes_matches, routes_picklists, routes_push, routes_scouting_rooms
from app.services.intel import team_payload
from app.api.common import TEAM_PATTERN
from app.api.teams.head_to_head import get_team_head_to_head
from app.api.teams.history import get_team_rating_history
from app.api.teams.season_story import get_team_season_story
from app.db import models
from app.db.base import Base
from app.services.events import roster
from app.services.scouting_rooms.note_tags import SCOUT_NOTE_TAG_SET
from app.services.team_utils import stored_team_key, team_key_sort_key, team_number_from_team_key, typed_team_key
from app.services.utils import COMP_LEVEL_ORDER, _COMP_LEVEL_LABEL, match_label, match_sort_key
from tests.conftest import DBTestCase, _make_test_engine

TEAMS = [(number, letter) for number in (1, 7, 100, 254, 9999, 12345) for letter in ("", "B", "C")]


def test_every_way_to_type_a_team_is_the_same_team():
    assert typed_team_key("frc0254") == "frc254"
    keys = set()
    for number, letter in TEAMS:
        typed = {
            f"{space}{prefix}{number}{suffix}{space}"
            for space, prefix, suffix in product(("", " ", "  "), ("", "frc", "FRC"), {letter, letter.lower()})
        }
        assert all(re.fullmatch(TEAM_PATTERN, text.strip()) for text in typed)
        assert {typed_team_key(text) for text in typed} == {f"frc{number}{letter.lower()}"}
        assert {stored_team_key(typed_team_key(text)) for text in typed} == {f"frc{number}{letter}"}
        assert team_number_from_team_key(f"frc{number}{letter}") == number
        keys.add(typed_team_key(f"{number}{letter}"))
    # Different teams stay different, and reading a key twice changes nothing.
    assert len(keys) == len(TEAMS)
    assert all(typed_team_key(key) == key for key in keys)
    assert sorted(keys, key=team_key_sort_key) == [f"frc{n}{letter.lower()}" for n, letter in TEAMS]


def test_what_is_not_a_team_is_never_turned_into_one():
    assert typed_team_key("frcabc") == "frcabc"
    for text in ("", "frc", "abc", "frcabc", "254BB", "123456", "25 4", "frc254; drop"):
        assert stored_team_key(typed_team_key(text)) is None


def test_a_match_has_one_name_and_names_never_collide():
    matches = [("qm", 1, n) for n in range(1, 130)]
    matches += [(level, s, n) for level in ("ef", "qf", "sf", "f") for s in range(1, 15) for n in range(1, 4)]
    names = [match_label(*match) for match in matches]
    assert len(set(names)) == len(matches)
    assert match_label("qm", 1, 12) == "QM 12" and match_label("SF", 3, 1) == "SF 3-1"
    # Listed here in playing order, and sorting any mix gives that order back.
    assert sorted(reversed(matches), key=lambda match: match_sort_key(*match)) == matches


def test_the_app_and_the_server_name_a_match_the_same_way():
    source = (Path(__file__).resolve().parents[2] / "ScoutingApp/src/utils/matchLabel.ts").read_text()
    levels = re.search(r"const LEVELS[^{]*(\{[^}]*\})", source).group(1)
    assert json.loads(re.sub(r"(\w+):", r'"\1":', levels).replace("'", '"')) == _COMP_LEVEL_LABEL
    assert set(_COMP_LEVEL_LABEL) <= set(COMP_LEVEL_ORDER)


def test_a_b_team_can_be_picked_followed_and_flagged():
    slot = routes_picklists._normalize_slot({"team_key": "frc100B"})
    assert slot["team_key"] == "frc100b"
    assert routes_push._normalize_team_keys(["frc100B", "frc100b", "frc7", "nope"]) == ["frc100b", "frc7"]
    flag = {"tag": min(SCOUT_NOTE_TAG_SET), "team_key": "frc100B", "match_key": "2026mndu_qm7"}
    assert routes_scouting_rooms._live_flag_message(flag, room_key="r", scout_profile="s")["team_key"] == "frc100b"
    assert routes_scouting_rooms._live_flag_message(flag | {"team_key": "frc1x2"}, room_key="r", scout_profile="s") is None


def _season_with(team_key: str):
    engine = _make_test_engine()
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    db.add(models.Event(event_key="2026mndu", name="Duluth", year=2026))
    for key in (team_key, "frc7", "frc8"):
        db.add(models.Team(team_key=key, team_number=team_number_from_team_key(key), nickname="Robots"))
        db.add(models.EventTeam(event_key="2026mndu", team_key=key))
        db.add(models.EventTeamRating(
            event_key="2026mndu", team_key=key, rating_0_100=80 if key == team_key else 50, model_version="t",
            details_json={"matches_here": 2, "expected_points": {"total": 30}}, updated_at=datetime(2026, 3, 1),
        ))
    for number, sides in ((1, ((team_key, "frc7"), ("frc8",))), (2, ((team_key,), ("frc7", "frc8")))):
        match_key = f"2026mndu_qm{number}"
        db.add(models.Match(match_key=match_key, event_key="2026mndu", comp_level="qm", set_number=1, match_number=number, time=100 * number))
        for alliance, side, score, result in (("red", sides[0], 50, "win"), ("blue", sides[1], 40, "loss")):
            db.add(models.MatchAllianceResult(
                match_key=match_key, alliance=alliance, event_key="2026mndu", season_year=2026, team_keys=list(side), total_score=score, result=result,
            ))
            for station, key in enumerate(side, start=1):
                db.add(models.MatchTeam(match_key=match_key, team_key=key, event_key="2026mndu", alliance=alliance, station=f"{alliance[0]}{station}"))
    db.commit()
    return db


def test_a_b_teams_pages_say_what_a_plain_teams_would():
    # The same season played by frc200 and by frc100B, asked for every way it can be typed:
    # only the name may differ. These pages used to come back empty for a B team.
    def _pages(db, typed):
        intel = asyncio.run(team_payload.build_team_intel_payload(
            db=db, team_key=typed, event_key=None, preferred_year=2026, fallback_year=2025,
            include_tba=False, allow_season_fallback=True, auto_heal_ratings=False,
        ))
        return {
            "history": get_team_rating_history(typed, db=db),
            "story": get_team_season_story(typed, season=2026, db=db),
            "against 7": get_team_head_to_head(typed, other="7", db=db),
            "7 against": get_team_head_to_head("7", other=typed, db=db),
            "team": intel["team"],
            "rating": intel["rating"],
        }

    with mock.patch.object(team_payload.settings, "tba_auth_key", ""):
        plain = _pages(_season_with("frc200"), "200")
        assert plain["story"]["totals"]["wins"] == 2 and plain["against 7"]["together"]["wins"] == 1
        assert plain["rating"]["available"] and plain["rating"]["rank"] == 1 and plain["history"]["seasons"]
        for typed in ("frc100B", "frc100b", "100b"):
            text = json.dumps(_pages(_season_with("frc100B"), typed), default=str, sort_keys=True)
            text = text.replace("frc100B", "frc200").replace('"team_number": 100', '"team_number": 200')
            assert text == json.dumps(plain, default=str, sort_keys=True)


class BTeamRowsTests(DBTestCase):
    def setUp(self):
        super().setUp()
        self.db.add(models.Event(event_key="2026mndu", name="Duluth", year=2026))
        self.db.add(models.Match(match_key="2026mndu_qm7", event_key="2026mndu", comp_level="qm", set_number=1, match_number=7, time=2_000_000_000))
        for station, key in enumerate(("frc100", "frc100B", "frc7"), start=1):
            self.db.add(models.Team(team_key=key, team_number=team_number_from_team_key(key)))
            self.db.add(models.MatchTeam(match_key="2026mndu_qm7", team_key=key, event_key="2026mndu", alliance="red", station=f"r{station}"))
        self.db.commit()

    def test_a_b_teams_practice_match_and_calendar_are_its_own(self):
        with mock.patch.object(routes_matches, "_match_video", return_value=None):
            for typed in ("100B", "frc100b"):
                self.assertEqual(routes_matches.get_match_practice("2026mndu_qm7", team=typed, db=self.db)["team_key"], "frc100b")
        body = routes_matches.get_team_match_calendar("2026mndu", "100B", db=self.db).body.decode()
        self.assertIn("SUMMARY:100b · QM 7 · Red", body)
        self.assertIn("With 100\\, 7 vs TBD.", body)

    def test_a_roster_from_tba_reuses_the_teams_we_have(self):
        event = {"key": "2026new", "name": " New event ", "year": 2026, "city": "Duluth"}
        teams = [{"key": "frc100b", "team_number": 100, "nickname": "B"}, {"key": "frc9", "team_number": 9}, {"key": " "}, None]
        tba = mock.Mock(event=mock.Mock(return_value=event), event_teams=mock.Mock(return_value=teams))
        before = {key for (key,) in self.db.query(models.Team.team_key)}
        with mock.patch.object(roster, "TBAClient", return_value=tba), \
                mock.patch.object(roster.settings, "tba_auth_key", "k"), \
                mock.patch.object(roster.settings, "public_readonly_mode", False):
            fetched, read, error = roster.fetch_roster_if_missing(self.db, "2026new")
            self.assertEqual((fetched.name, fetched.year, read, error), ("New event", 2026, True, None))
            self.assertEqual({key for (key,) in self.db.query(models.Team.team_key)} - before, {"frc9"})
            here = {key for (key,) in self.db.query(models.EventTeam.team_key).filter_by(event_key="2026new")}
            self.assertEqual(here, {"frc100B", "frc9"})
            # Once we have it, TBA isn't asked again.
            self.assertEqual(roster.fetch_roster_if_missing(self.db, "2026new")[1:], (False, None))
        self.assertEqual(tba.event.call_count, 1)

    def test_a_failed_roster_leaves_nothing_behind(self):
        tba = mock.Mock(event=mock.Mock(return_value={"name": "x"}), event_teams=mock.Mock(side_effect=RuntimeError("down")))
        with mock.patch.object(roster, "TBAClient", return_value=tba), \
                mock.patch.object(roster.settings, "tba_auth_key", "k"), \
                mock.patch.object(roster.settings, "public_readonly_mode", False):
            event, read, error = roster.fetch_roster_if_missing(self.db, "2026gone")
        self.assertEqual((event, read), (None, False))
        self.assertTrue(error)
        self.assertIsNone(self.db.get(models.Event, "2026gone"))
