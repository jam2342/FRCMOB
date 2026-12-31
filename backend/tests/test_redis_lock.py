from __future__ import annotations

import itertools
import threading
from unittest import mock

import pytest

from app.services import redis_lock, scheduler


class ClockRedis:
    # The four commands the lock uses, with Redis's meaning, on a clock the test moves.
    def __init__(self) -> None:
        self.now = 0.0
        self.data: dict[str, tuple[str, float]] = {}

    def get(self, key):
        value, ends = self.data.get(key, (None, 0.0))
        return value if value is not None and self.now < ends else None

    def set(self, key, value, *, nx, px):
        assert nx
        if self.get(key) is not None:
            return None
        self.data[key] = (value, self.now + px / 1000)
        return True

    def delete(self, key):
        return self.data.pop(key, None) is not None

    def eval(self, script, _numkeys, key, token, *args):
        if self.get(key) != token:
            return 0
        if script is redis_lock._RENEW:
            self.data[key] = (token, self.now + args[0] / 1000)
            return 1
        return int(self.delete(key))


@pytest.fixture
def conn():
    fake = ClockRedis()
    # Renewing belongs to real time; these tests move the clock by hand.
    with mock.patch.object(scheduler, "_runtime_metrics_redis", return_value=fake), \
            mock.patch.object(redis_lock.threading, "Thread"):
        yield fake


def runs(conn, *, every, offsets, intervals):
    # Every worker ticks each `every` seconds from its own offset; the times the job ran.
    ran = []
    for at in sorted(offset + every * n for offset in offsets for n in range(intervals)):
        conn.now = at
        mine, lock = scheduler._acquire_job_lock("job", max_hold_sec=600, every_sec=every)
        if mine:
            ran.append(at)
            lock.release()
    return ran


@pytest.mark.parametrize("every", [5, 60, 180, 86400])
@pytest.mark.parametrize("spread", [0.0, 0.01, 0.5, 0.89])
def test_a_job_runs_once_per_interval_however_many_workers_tick(conn, every, spread):
    # Four workers started within `spread` of an interval: one run each interval, so N
    # intervals give N runs, not 4N.
    offsets = [every * spread * k / 3 for k in range(4)]
    assert len(runs(conn, every=every, offsets=offsets, intervals=50)) == 50


def test_two_runs_are_never_closer_than_nine_tenths_of_an_interval(conn):
    # Any phases at all, including workers restarted at different times.
    for offsets in itertools.product((0, 17, 33, 59), repeat=3):
        conn.data.clear()
        times = runs(conn, every=60, offsets=offsets, intervals=30)
        gaps = [b - a for a, b in itertools.pairwise(times)]
        assert min(gaps) >= 54 and max(gaps) < 54 + 60


def test_a_run_longer_than_its_interval_is_not_overlapped_and_the_next_follows_it(conn):
    mine, lock = scheduler._acquire_job_lock("job", max_hold_sec=600, every_sec=30)
    assert mine
    for at in (30, 45):
        conn.now = at
        assert scheduler._acquire_job_lock("job", max_hold_sec=600, every_sec=30) == (False, None)
    lock.release()
    conn.now = 46
    assert scheduler._acquire_job_lock("job", max_hold_sec=600, every_sec=30)[0]


def test_a_dead_holder_blocks_the_job_for_a_minute_not_a_day(conn):
    # Nothing renews or releases it, as after SIGKILL.
    assert redis_lock.RedisLock(conn, "k", max_hold_sec=24 * 3600).acquire()
    conn.now = redis_lock.LOCK_TTL_SEC - 1
    assert not redis_lock.RedisLock(conn, "k", max_hold_sec=24 * 3600).acquire()
    conn.now = redis_lock.LOCK_TTL_SEC
    assert redis_lock.RedisLock(conn, "k", max_hold_sec=24 * 3600).acquire()


def test_a_late_holder_cannot_release_or_renew_the_next_ones_lock(conn):
    late, current = (redis_lock.RedisLock(conn, "k", max_hold_sec=600) for _ in range(2))
    assert late.acquire()
    conn.now = redis_lock.LOCK_TTL_SEC
    assert current.acquire()
    late.release()
    assert conn.get("k") == current.token
    assert conn.eval(redis_lock._RENEW, 1, "k", late.token, 60_000) == 0


def test_a_live_holder_keeps_its_lock_past_the_ttl_until_its_limit():
    # Real threads and time: 0.2 s lock, held for 1 s, allowed 0.6 s.
    import time

    class RealTimeRedis(ClockRedis):
        now = property(lambda self: time.monotonic(), lambda self, _value: None)

    conn = RealTimeRedis()
    lock = redis_lock.RedisLock(conn, "k", max_hold_sec=0.6, ttl_sec=0.2)
    assert lock.acquire()
    time.sleep(0.4)
    assert conn.get("k") == lock.token
    time.sleep(0.6)
    assert conn.get("k") is None  # a hung job doesn't hold it for ever
    lock.release()
    assert not [t for t in threading.enumerate() if t.name == "lock-k"]
