from contextlib import contextmanager

import redis

from app.core.config import settings
from app.services.redis_lock import RedisLock


@contextmanager
def rating_lock(name, *, seconds=180):
    # Fail closed on Redis failure: a second full replay can starve the web workers.
    lock = RedisLock(redis.from_url(settings.redis_url), f"rating:{name}", max_hold_sec=seconds)
    acquired = lock.acquire()
    try:
        yield acquired
    finally:
        if acquired:
            lock.release()
