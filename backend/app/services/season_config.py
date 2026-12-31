# The season the app is in, and the 2026 REBUILT hub timing.
from __future__ import annotations

from app.core.config import settings
from app.services.game_config import load_game_config

# What season it is comes from the game config, so a season swap is one number
# (season_template.json: season_year). A missing or broken config stops the start, and
# with it the deploy: guessing a season would serve the wrong game's numbers.
CURRENT_SEASON_YEAR: int = load_game_config().season_year
PREVIOUS_SEASON_YEAR: int = CURRENT_SEASON_YEAR - 1

# ── REBUILT 2026 timing constants ──────────────────────────────────────────────
REBUILT_SEASON_YEAR: int = 2026
REBUILT_TRANSITION_SHIFT_SEC: float = 10.0
REBUILT_HUB_SCORE_GRACE_SEC: float = 3.0


class UnsupportedSeasonRulesError(RuntimeError):
    pass


def has_rules_adapter(season_year: int) -> bool:
    return int(season_year) <= REBUILT_SEASON_YEAR


def require_known_season_rules(season_year: int, *, feature: str) -> None:
    """Fail closed when future games have not received an explicit rules adapter."""
    year = int(season_year)
    if year > REBUILT_SEASON_YEAR:
        raise UnsupportedSeasonRulesError(
            f"{feature} has no rules adapter for season {year}; "
            f"latest supported season is {REBUILT_SEASON_YEAR}"
        )


def regional_automation_season() -> int:
    # The season the regional automation refreshes: the configured override, else the
    # game config's season. Never the calendar year: on 1 January that would point
    # the automation at a game the backend doesn't know yet.
    configured = settings.automation_regional_halfday_season
    return configured if 2015 <= configured <= 2100 else CURRENT_SEASON_YEAR

# ── Hub duration calculation ───────────────────────────────────────────────────

def rebuilt_active_hub_duration_sec(
    *,
    auto_sec: float,
    teleop_sec: float,
    endgame_sec: float,
    include_post_deactivate_grace: bool = True,
) -> float:
    # Compute the total seconds an alliance hub is actively scorable.
    #
    # This accounts for the transition period, half-active shift band (each
    # alliance is active 50 % of the shift time), endgame, and optional 3 s
    # grace windows after each deactivation boundary (2026 Manual 6.5).
    auto_end = max(0.0, float(auto_sec))
    teleop = max(0.0, float(teleop_sec))
    total_sec = max(auto_end, auto_end + teleop)
    endgame_start = max(auto_end, total_sec - max(0.0, float(endgame_sec)))

    transition_end = min(endgame_start, auto_end + REBUILT_TRANSITION_SHIFT_SEC)
    shift_band = max(0.0, endgame_start - transition_end)
    active_shift_duration = max(0.0, shift_band * 0.5)
    endgame_duration = max(0.0, total_sec - endgame_start)

    duration = max(1.0, (transition_end - auto_end) + active_shift_duration + endgame_duration)
    if include_post_deactivate_grace:
        # 2026 Manual 6.5: per alliance, 3 HUB deactivation boundaries add grace each.
        duration += 3.0 * REBUILT_HUB_SCORE_GRACE_SEC
    return max(1.0, duration)

def rebuilt_active_hub_duration_from_phases(
    phases: dict[str, float],
    *,
    include_post_deactivate_grace: bool = True,
) -> float:
    # Convenience wrapper accepting a *phases* dict (as used by score_truth).
    #
    # The dict may contain either ``teleop_sec`` directly or ``total_sec``
    # (from which ``teleop_sec`` is derived as ``total_sec - auto_sec``).
    auto_sec = float(phases.get("auto_sec") or 20.0)
    if "teleop_sec" in phases:
        teleop_sec = float(phases["teleop_sec"] or 140.0)
    else:
        total_sec = float(phases.get("total_sec") or 160.0)
        teleop_sec = max(0.0, total_sec - auto_sec)
    return rebuilt_active_hub_duration_sec(
        auto_sec=auto_sec,
        teleop_sec=teleop_sec,
        endgame_sec=float(phases.get("endgame_sec") or 30.0),
        include_post_deactivate_grace=include_post_deactivate_grace,
    )
