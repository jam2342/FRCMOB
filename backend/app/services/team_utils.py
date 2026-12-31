# Shared team/event utility helpers used by multiple route modules.
#
# Extracted from routes_teams.py and routes_scouting.py to eliminate duplication.
from __future__ import annotations

import re

def _region_label(state_prov: str | None, country: str | None) -> str:
    normalized_country = (country or "").strip()
    if normalized_country in {"USA", "Canada"}:
        if state_prov and state_prov.strip():
            return state_prov.strip()
        return normalized_country
    if normalized_country:
        return normalized_country
    return "Unknown"

def _team_number_from_team_key(team_key: str) -> int:
    # The team number in a key like 'frc254' or a B team's 'frc254B' (254). 0 if it isn't one.
    normalized = (team_key or "").strip().lower()
    if normalized.startswith("frc"):
        normalized = normalized[3:]
    match = re.fullmatch(r"(\d{1,5})[a-z]?", normalized)
    return int(match.group(1)) if match else 0

_STORED_TEAM_KEY_RE = re.compile(r"^frc(\d{1,5})([A-Za-z]?)$")
_TYPED_TEAM_KEY_RE = re.compile(r"(?:frc)?0*(\d{1,5})([a-z]?)")

EVENT_KEY_RE = re.compile(r"^\d{4}[a-z0-9]{1,16}$")


def stored_team_key(raw: str | None) -> str | None:
    # TBA lowercases B-team keys (frc100b); our teams table keeps frc100B. None if not a team key.
    match = _STORED_TEAM_KEY_RE.match(str(raw or "").strip().lower())
    return f"frc{match.group(1)}{match.group(2).upper()}" if match else None


def typed_team_key(raw: str) -> str:
    # What someone types ("254", "FRC0254", "100B") as the lowercase key lookups compare with
    # ("frc254", "frc100b"). Anything else comes back as it was, and matches no team.
    value = raw.strip().lower()
    match = _TYPED_TEAM_KEY_RE.fullmatch(value)
    return f"frc{int(match.group(1))}{match.group(2)}" if match else value


def db_team_key(raw: str) -> str:
    # The same, spelled as the tables spell it, for a query: "100b" -> "frc100B".
    typed = typed_team_key(raw)
    return stored_team_key(typed) or typed


def typed_team_keys(raw: str) -> list[str]:
    return [typed_team_key(token) for token in raw.split(",") if token.strip()]


def team_key_sort_key(team_key: str) -> tuple[int, str]:
    # frc100 < frc100B < frc101
    match = _STORED_TEAM_KEY_RE.match(team_key.lower())
    return (int(match.group(1)), match.group(2).upper()) if match else (0, team_key)


# Public aliases — these functions are used across module boundaries.
region_label = _region_label
team_number_from_team_key = _team_number_from_team_key
