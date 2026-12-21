from __future__ import annotations

from itertools import product
from unittest.mock import patch

from app.core.config import settings
from app.main import _startup_env_validation_report


def _prod_patches(**overrides):
    base = {
        "app_env": "production",
        "database_url": "postgresql+psycopg://user:pass@example.test/db",
        "redis_url": "rediss://redis.example.test/0",
        "admin_api_key": "test-admin-key-at-least-32-bytes-long",
        "admin_session_token_secret": "test-session-secret-at-least-32-bytes",
        "enforce_admin_auth_for_writes": True,
        "strict_startup_env_validation": False,
        "cors_allow_origins": "https://example.test",
        "on_device_sync_require_signed_token": True,
    }
    base.update(overrides)
    return base


def test_production_accepts_only_the_intersection_of_safety_conditions():
    origins = ("https://example.test", "", " , ", "*", "https://example.test,*")
    lengths = (0, 31, 32, 33)
    for strict, auth, signed in product((False, True), repeat=3):
        for origin, admin, signing in product(origins, lengths, lengths):
            config = _prod_patches(
                strict_startup_env_validation=strict,
                enforce_admin_auth_for_writes=auth,
                on_device_sync_require_signed_token=signed,
                cors_allow_origins=origin,
                admin_api_key="x" * admin,
                admin_session_token_secret="y" * signing,
            )
            with patch.multiple(settings, **config):
                report = _startup_env_validation_report()
            valid_origin = origin == origins[0] or (not strict and origin in ("", " , "))
            allowed = auth and signed and admin >= 32 and signing >= 32 and valid_origin
            assert report["ok"] == allowed, (strict, auth, signed, origin, admin, signing)
            assert report["fail_startup"] == (not allowed)
            assert any("ON_DEVICE_SYNC_REQUIRE_SIGNED_TOKEN" in e for e in report["errors"]) == (not signed)
