# Laws for the two helpers every limit and every sign-in goes through.
from __future__ import annotations

import time
from unittest import mock

import jwt
import pytest

from app.core import security
from app.core.config import settings
from app.services.cache import count_up


class _Redis:
    # What the Lua script does, on a clock the test moves.
    def __init__(self) -> None:
        self.now, self.counters = 0, {}

    def eval(self, _script, _numkeys, key, ttl):  # noqa: ANN001
        count, ends = self.counters.get(key, (0, 0))
        if self.now >= ends:
            count, ends = 0, self.now + ttl
        self.counters[key] = (count + 1, ends)
        return count + 1


def test_a_counter_counts_every_call_apart_from_other_keys_and_resets_after_its_window():
    redis = _Redis()
    for n in range(1, 50):
        assert count_up(redis, "a", 60) == n
        assert count_up(redis, "b", 60) == n
    # Counting doesn't push the window back: it ends 60 s after the first call, not the last.
    redis.now = 59
    assert count_up(redis, "a", 60) == 50
    redis.now = 60
    assert count_up(redis, "a", 60) == 1


def test_without_a_working_redis_the_caller_decides():
    broken = mock.Mock()
    broken.eval.side_effect = ConnectionError("down")
    assert count_up(None, "a", 60) is None
    assert count_up(broken, "a", 60) is None


ISSUERS = {
    "admin": (lambda ttl: security.issue_admin_session_token(ttl_sec=ttl), 60, 24 * 3600),
    "room": (lambda ttl: security.issue_room_access_token(room_key="r", scout_profile="s", ttl_sec=ttl), 300, 7 * 24 * 3600),
    "workspace": (lambda ttl: security.issue_workspace_access_token(workspace_id=1, member_key="m", ttl_sec=ttl), 3600, 400 * 24 * 3600),
}
PARSERS = {
    "admin": security.parse_admin_session_token,
    "room": security.parse_room_access_token,
    "workspace": security.parse_workspace_access_token,
}


@pytest.mark.parametrize("kind", ISSUERS)
def test_a_token_opens_only_its_own_kind_and_lives_as_long_as_it_says(kind):
    issue, shortest, longest = ISSUERS[kind]
    for asked in (1, shortest - 1, shortest, shortest + 1, longest - 1, longest, longest + 1, 10**10):
        before = int(time.time())
        issued = issue(asked)
        ttl = min(max(asked, shortest), longest)
        assert issued["ttl_sec"] == ttl
        assert before + ttl <= issued["expires_at_unix"] <= int(time.time()) + ttl
        assert {name for name, parse in PARSERS.items() if parse(issued["token"])} == {kind}


@pytest.mark.parametrize("kind", ISSUERS)
def test_a_token_dies_with_its_time_and_with_any_changed_character(kind):
    token = ISSUERS[kind][0](None)["token"]
    claims = jwt.decode(token, options={"verify_signature": False})
    expired = jwt.encode({**claims, "exp": int(time.time()) - 1}, security._token_secret_bytes(), algorithm="HS256")
    assert PARSERS[kind](expired) is None
    head, body, signature = token.split(".")
    for part in (0, 1, 2):
        pieces = [head, body, signature]
        pieces[part] = ("A" if pieces[part][0] != "A" else "B") + pieces[part][1:]
        assert PARSERS[kind](".".join(pieces)) is None
    with mock.patch.object(settings, "admin_session_token_secret", "another secret, as long as the first one"):
        assert PARSERS[kind](token) is None
