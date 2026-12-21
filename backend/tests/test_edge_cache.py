from __future__ import annotations

import asyncio
import re
from itertools import product
import unittest
from unittest import mock

from fastapi import FastAPI
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app.api import edge_cache
from app.core.config import settings

# Every GET route the app serves must be in exactly one of these. A new route that
# isn't fails test_every_get_route_is_classified, so nothing is cached by accident.
PUBLIC_ROUTES = {
    "/seasons/{season}/accuracy",
    "/events/search", "/events/suggested", "/events/{event_key}/awards", "/events/{event_key}/predictions",
    "/events/{event_key}/rankings", "/events/{event_key}/schedule-with-synergy",
    "/events/{event_key}/pick-values", "/events/{event_key}/forecast",
    "/events/{event_key}/alliance-outlook", "/events/{event_key}/selection-model", "/events/{event_key}/matchup", "/events/{event_key}/what-if",
    "/matches/event/{event_key}/alliances", "/matches/event/{event_key}/live-stream",
    "/matches/event/{event_key}/schedule", "/matches/event/{event_key}/team/{team_key}/calendar.ics", "/matches/event/{event_key}/team-live-form", "/matches/schedules",
    "/matches/{match_key}/phases", "/matches/{match_key}/practice", "/scouting/event/{event_key}/ratings", "/scouting/event/{event_key}/teams/history",
    "/scouting/team/{team_key}/breakdown", "/teams/event/{event_key}/intel", "/teams/search",
    "/teams/{team_key}/intel", "/teams/{team_key}/logo", "/teams/{team_key}/robot-image",
    "/teams/{team_key}/rating-history", "/teams/{team_key}/head-to-head", "/teams/{team_key}/season-story",
    "/tracks/heatmap/{team_key}", "/tracks/shift-play/{team_key}",
}
PRIVATE_ROUTES = {
    "/admin/rating/calibrations/{calibration_id}/preview",
    "/admin/rating/calibrations",
    "/", "/health", "/health/deep", "/automation/regional/season/{season}/status", "/maintenance/ops/dashboard",
    "/picklists", "/picklists/{picklist_id}", "/strategy-boards/{match_key}", "/pit-scouting", "/pit-scouting/assignments", "/push/public-key",
    "/scouting/auto-drafts/{event_key}/{match_key}/{team_key}", "/scouting/insights/coverage",
    "/scouting/insights/entries-export", "/scouting/insights/team-notes", "/scouting/rooms/team/{event_key}", "/scouting/rooms/{room_key}",
    "/scouting/rooms/{room_key}/entries", "/telemetry/vitals/summary", "/telemetry/csp/summary",
    "/tracks/on-device-sessions", "/workspaces/admin/list", "/workspaces/me",
    "/workspaces/signup-policy",
}
SAMPLES = {"season": "2027", "event_key": "2026arc", "team_key": "frc254", "match_key": "2026arc_qm1"}


def _get_routes(app: FastAPI):
    def walk(routes, prefix=""):
        for route in routes:
            if type(route).__name__ == "_IncludedRouter":
                yield from walk(route.original_router.routes, prefix + (getattr(route.include_context, "prefix", "") or ""))
            elif isinstance(route, APIRoute) and "GET" in route.methods:
                yield prefix + route.path
    return set(walk(app.routes))


def _sample_path(template: str) -> str:
    return re.sub(r"\{(\w+)\}", lambda m: SAMPLES.get(m.group(1), "x1"), template)


class RouteInventoryTests(unittest.TestCase):
    def test_every_get_route_is_classified(self):
        from app.main import app

        routes = _get_routes(app)
        self.assertEqual(routes - PUBLIC_ROUTES - PRIVATE_ROUTES, set(), "classify new GET routes in test_edge_cache.py")
        self.assertEqual(PUBLIC_ROUTES & PRIVATE_ROUTES, set())

    def test_public_routes_get_a_policy_and_private_ones_never_do(self):
        for template in PUBLIC_ROUTES:
            self.assertIsNotNone(edge_cache.policy_for(_sample_path(template), ""), template)
            self.assertIsNotNone(edge_cache.policy_for("/api" + _sample_path(template), ""), template)
        for template in PRIVATE_ROUTES:
            self.assertIsNone(edge_cache.policy_for(_sample_path(template), ""), template)


class PolicyTests(unittest.TestCase):
    def tearDown(self) -> None:
        edge_cache._settled = set()

    def test_private_query_flags_are_closed_under_repetition(self):
        values = ("1", "yes", "on", "true", "TRUE", "false", "")
        for key in ("include_workspace", "workspace_access", "refresh"):
            for length in (1, 2, 3):
                for flags in product(values, repeat=length):
                    query = "&".join(f"{key}={v}" for v in flags)
                    public = key == "refresh" and set(flags) == {"false"}
                    for path in ("/matches/event/2026arc/schedule", "/tracks/heatmap/frc254", "/api/tracks/shift-play/frc254"):
                        self.assertEqual(edge_cache.policy_for(path, "event_key=2026arc&" + query) is not None,
                                         public, (path, query))

    def test_finished_events_are_kept_longer(self):
        edge_cache._settled = {"2026arc"}
        self.assertEqual(edge_cache.policy_for("/events/2026arc/predictions", ""), edge_cache.SETTLED)
        self.assertEqual(edge_cache.policy_for("/teams/frc254/intel", "event_key=2026arc"), edge_cache.SETTLED)
        self.assertEqual(edge_cache.policy_for("/events/2026casac/predictions", ""), edge_cache.POLICIES["live"])
        self.assertEqual(edge_cache.policy_for("/teams/frc254/logo", "event_key=2026arc"), edge_cache.POLICIES["static"])


class MiddlewareTests(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()

        @app.get("/events/{event_key}/rankings")
        def rankings(event_key: str):
            return {"event_key": event_key, "rankings": [1, 2, 3]}

        @app.get("/workspaces/me")
        def me():
            return {"workspace": "secret"}

        @app.get("/matches/event/{event_key}/schedule")
        def schedule(event_key: str):
            return JSONResponse({"missing": True}, status_code=404)

        @app.get("/media/pit_photos/x.jpg")
        def photo():
            return PlainTextResponse("jpeg-bytes")

        app.add_middleware(edge_cache.EdgeCacheMiddleware)
        patcher = mock.patch.object(edge_cache, "_maybe_refresh_settled")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = TestClient(app)

    def test_public_data_gets_cdn_rule_and_an_etag_and_revalidates_to_304(self):
        resp = self.client.get("/events/2026arc/rankings")
        self.assertEqual(resp.headers["cache-control"], "no-cache")
        self.assertEqual(resp.headers["cdn-cache-control"], "max-age=15, stale-while-revalidate=15")
        etag = resp.headers["etag"]
        self.assertTrue(etag.startswith('W/"'))
        again = self.client.get("/events/2026arc/rankings", headers={"If-None-Match": etag})
        self.assertEqual(again.status_code, 304)
        self.assertEqual(again.content, b"")
        self.assertEqual(again.headers["etag"], etag)
        changed = self.client.get("/events/2026casac/rankings", headers={"If-None-Match": etag})
        self.assertEqual(changed.status_code, 200)

    def test_every_credential_forces_private_caching_for_both_route_classes(self):
        headers = ("X-Admin-Session", "Authorization", "X-Workspace-Access", "X-Room-Access-Token", "X-Admin-Key")
        for path in ("/workspaces/me", "/events/2026arc/rankings"):
            for mask in range(1 << len(headers)):
                supplied = {key: "Bearer example" for i, key in enumerate(headers) if mask & (1 << i)}
                response = self.client.get(path, headers=supplied)
                self.assertEqual(response.status_code, 200)
                public = not supplied and path.startswith("/events/")
                self.assertEqual(response.headers["cache-control"], "no-cache" if public else "private, no-store")
                self.assertEqual("cdn-cache-control" in response.headers, public)
                self.assertEqual("etag" in response.headers, public)

    def test_errors_and_non_json_are_left_alone_or_private(self):
        missing = self.client.get("/matches/event/2026arc/schedule")
        self.assertEqual(missing.status_code, 404)
        self.assertNotIn("cdn-cache-control", missing.headers)
        self.assertNotIn("etag", missing.headers)
        photo = self.client.get("/media/pit_photos/x.jpg")
        self.assertEqual(photo.headers["cache-control"], "private, no-store")

    def test_header_name_is_configurable_for_other_hosts(self):
        with mock.patch.object(settings, "edge_cache_header", "Surrogate-Control"):
            resp = self.client.get("/events/2026arc/rankings")
        self.assertIn("surrogate-control", resp.headers)
        self.assertNotIn("cdn-cache-control", resp.headers)


async def cache_decisions():
    # Exercise all six inputs to EdgeCache.eligible through the ASGI boundary.
    # Split the same body before, at and beyond the ETag limit.
    for flags in product((False, True), repeat=6):
        enabled, credential, listed, ok, cookie, forbidden = flags
        scope = {
            "type": "http", "method": "GET", "query_string": b"",
            "path": "/events/2026arc/rankings" if listed else "/workspaces/me",
            "headers": [(b"x-workspace-access", b"example")] if credential else [],
        }
        headers = [(b"content-type", b"application/json"), (b"cdn-cache-control", b"max-age=30")]
        if cookie:
            headers.append((b"set-cookie", b"example=1"))
        if forbidden:
            headers.append((b"cache-control", b"no-store"))
        observed = set()
        for chunks in ((b"[]",), (b"[", b" ]"), (b"[", b"  ]"), (b"[   ", b"]")):
            messages = []

            async def app(scope, receive, send):
                await send({"type": "http.response.start", "status": 200 if ok else 404, "headers": headers})
                for i, part in enumerate(chunks):
                    await send({"type": "http.response.body", "body": part, "more_body": i + 1 < len(chunks)})

            async def collect(message):
                messages.append(message)

            with (
                mock.patch.object(settings, "edge_cache_enabled", enabled),
                mock.patch.object(edge_cache, "_maybe_refresh_settled"),
                mock.patch.object(edge_cache, "_MAX_BUFFER_BYTES", 3),
            ):
                await edge_cache.EdgeCacheMiddleware(app)(scope, None, collect)
            start, *body = messages
            assert start["type"] == "http.response.start"
            assert b"".join(m["body"] for m in body) == b"".join(chunks)
            assert [m.get("more_body", False) for m in body] == [True] * (len(body) - 1) + [False]
            result = dict(start["headers"])
            shared = b"cdn-cache-control" in result
            assert result[b"cache-control"] == (b"no-cache" if shared else b"private, no-store")
            assert (b"etag" in result) == (shared and sum(map(len, chunks)) <= 3)
            observed.add(shared)
        assert len(observed) == 1, flags
        yield flags, observed.pop()


def test_exactly_one_of_the_64_cache_states_permits_sharing():
    async def decisions():
        return {flags: shared async for flags, shared in cache_decisions()}

    states = asyncio.run(decisions())
    assert len(states) == 64
    assert {flags for flags, shared in states.items() if shared} == {(True, False, True, True, False, False)}
