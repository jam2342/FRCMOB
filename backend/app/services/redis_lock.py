# The one Redis lock for work only a single worker may do at a time.
from __future__ import annotations

import logging
import threading
import time
import uuid

import redis

logger = logging.getLogger(__name__)

# Short, and renewed while the holder is alive: a lock that had to outlast the longest
# run stayed behind for up to 24 h when a deploy or crash killed the worker holding it.
LOCK_TTL_SEC = 60.0
_RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end"
_RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"


class RedisLock:
    def __init__(self, conn: redis.Redis, key: str, *, max_hold_sec: float, ttl_sec: float = LOCK_TTL_SEC) -> None:
        self.conn = conn
        self.key = key
        self.token = uuid.uuid4().hex
        # A hung holder stops renewing here, so it can't keep the job from ever running again.
        self.max_hold_sec = max_hold_sec
        self.ttl_ms = max(1, int(min(ttl_sec, max_hold_sec) * 1000))
        self._stop = threading.Event()

    def acquire(self) -> bool:
        if not self.conn.set(self.key, self.token, nx=True, px=self.ttl_ms):
            return False
        threading.Thread(target=self._renew, daemon=True, name=f"lock-{self.key}").start()
        return True

    def _renew(self) -> None:
        deadline = time.monotonic() + self.max_hold_sec - self.ttl_ms / 1000
        while not self._stop.wait(self.ttl_ms / 4000) and time.monotonic() < deadline:
            try:
                if not self.conn.eval(_RENEW, 1, self.key, self.token, self.ttl_ms):
                    return
            except redis.RedisError as exc:
                # Three more tries fit before the lock runs out.
                logger.warning("redis_lock.renew_failed key=%s error=%s", self.key, exc)

    def release(self) -> None:
        self._stop.set()
        self.conn.eval(_RELEASE, 1, self.key, self.token)
