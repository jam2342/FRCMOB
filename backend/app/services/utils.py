# Shared utility functions across services.

import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

def pg_sqlstate_code(exc: Exception) -> str | None:
    # Extract the PostgreSQL SQLSTATE code from a SQLAlchemy or psycopg exception.
    candidate = getattr(exc, "orig", None) or exc
    code = getattr(candidate, "sqlstate", None) or getattr(candidate, "pgcode", None)
    return str(code).strip().upper() if code else None

def utc_now() -> datetime:
    return datetime.now(timezone.utc)

def as_utc(value: datetime) -> datetime:
    # SQLite hands back naive datetimes; every time we store is UTC.
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)

def parse_utc(value: Any) -> datetime | None:
    raw = str(value or "").strip()
    try:
        return as_utc(datetime.fromisoformat(raw.replace("Z", "+00:00"))) if raw else None
    except ValueError:
        return None

def sum_of(payload: dict[str, Any], keys: list[str]) -> float | None:
    # The total of the keys that hold a number; None when none does.
    values = [value for key in keys if (value := _as_float(payload.get(key))) is not None]
    return float(sum(values)) if values else None

def transfer_quota_exceeded(exc: Exception) -> bool:
    # Neon surfaces the quota breach as a connection-time message, not a SQLSTATE.
    return "data transfer quota" in str(exc).lower()

# ── Canonical project paths ────────────────────────────────────────────────
BACKEND_ROOT = Path(__file__).resolve().parents[2]
MEDIA_ROOT = BACKEND_ROOT / "media"

# ── FRC comp-level ordering (shared across routes/services) ────────────────
COMP_LEVEL_ORDER: dict[str, int] = {
    "qm": 0,
    "ef": 1,
    "qf": 2,
    "playoff": 2,
    "sf": 3,
    "f": 4,
}

_COMP_LEVEL_LABEL = {"qm": "QM", "ef": "EF", "qf": "QF", "sf": "SF", "f": "F"}

def match_sort_key(comp_level: str | None, set_number: int | None, match_number: int | None) -> tuple[int, int, int]:
    return COMP_LEVEL_ORDER.get(str(comp_level or "qm").lower(), 99), int(set_number or 0), int(match_number or 0)

def match_label(comp_level: str | None, set_number: int | None, match_number: int | None) -> str:
    # The one way a match is written, here and in the app (utils/matchLabel.ts): "QM 12", "SF 3-1".
    level = str(comp_level or "qm").lower()
    name = _COMP_LEVEL_LABEL.get(level, level.upper())
    return f"{name} {match_number or 0}" if level == "qm" else f"{name} {set_number or 0}-{match_number or 0}"

def _as_float(value: Any) -> float | None:
    # Convert *value* to float, returning ``None`` on failure.
    #
    # Booleans are rejected (``True`` / ``False`` are not treated as 1/0).
    # Non-finite values (NaN, Inf) also return ``None``.
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        result = float(value)
        return result if math.isfinite(result) else None
    if isinstance(value, str):
        token = value.strip()
        if not token:
            return None
        try:
            result = float(token)
        except ValueError:
            return None
        return result if math.isfinite(result) else None
    return None

def _as_int(value: Any) -> int | None:
    # Like :func:`_as_float`, cut to a whole number: "12", 12.0 and 12 are all 12.
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    number = _as_float(value)
    return int(number) if number is not None else None

def _safe_float(value: Any, default: float = 0.0) -> float:
    # Like :func:`_as_float` but returns *default* instead of ``None``.
    result = _as_float(value)
    return result if result is not None else default

def _round(value: float, digits: int = 3) -> float:
    # Round a floating point value to the specified number of digits.
    return round(value, digits)

def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    # Clamp value between low and high bounds.
    return max(low, min(high, value))

def _mean(values: list[float]) -> float | None:
    # Calculate arithmetic mean, return None if empty.
    if not values:
        return None
    return sum(values) / len(values)

def _std(values: list[float]) -> float | None:
    # Calculate standard deviation, return None if insufficient data.
    if len(values) < 2:
        return 0.0 if values else None
    avg = sum(values) / len(values)
    variance = sum((value - avg) ** 2 for value in values) / len(values)
    return math.sqrt(max(0.0, variance))

def automation_redis_key(scope: str, season: int, key_type: str) -> str:
    return f"automation:{scope}:season:{season}:{key_type}"

def decode_redis_float(raw: bytes | str | None) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="ignore")
    token = str(raw).strip()
    if not token:
        return None
    try:
        return float(token)
    except ValueError:
        return None
