#!/usr/bin/env python3
from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess  # nosec B404
import sys
import tempfile
import time
from typing import Any
from urllib.parse import quote

import httpx
import websockets


BACKEND_DIR = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
PORT_A = 8100
PORT_B = 8101


class BackendProcess:
    def __init__(self, port: int) -> None:
        self.port = port
        self.proc: subprocess.Popen[str] | None = None
        self.log_file = tempfile.NamedTemporaryFile(  # noqa: SIM115 - kept open for subprocess output.
            prefix=f"backend-{port}-",
            suffix=".log",
            delete=False,
        )

    def start(self, signing_secret: str) -> None:
        env = os.environ.copy()
        env.update(
            {
                # Local test servers share a throwaway key and must ignore strict .env defaults.
                "APP_ENV": "test",
                "STRICT_STARTUP_ENV_VALIDATION": "false",
                "ADMIN_API_KEY": "",
                "ADMIN_SESSION_TOKEN_SECRET": signing_secret,
                "TURNSTILE_SITE_KEY": "",
                "TURNSTILE_SECRET_KEY": "",
                "FIRST_LIVE_RESULTS_ENABLED": "false",
                "DATABASE_URL": env.get(
                    "DATABASE_URL",
                    "postgresql+psycopg://postgres:postgres@localhost:5432/frc",
                ),
                "REDIS_URL": env.get("REDIS_URL", "redis://localhost:6379/0"),
                "CORS_ALLOW_ORIGINS": "http://localhost:5173,http://localhost:3000",
                "ENFORCE_ADMIN_AUTH_FOR_WRITES": "false",
                "AUTOMATION_REGIONAL_ENABLED": "false",
                "INTEL_SNAPSHOT_REFRESH_ENABLED": "false",
                "MEDIA_CLEANUP_ENABLED": "false",
                "STORAGE_CLEANUP_ENABLED": "false",
                "SCOUTING_ROOMS_REDIS_PUBSUB_ENABLED": "true",
                "LOG_LEVEL": "INFO",
            }
        )
        cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            HOST,
            "--port",
            str(self.port),
            "--log-level",
            "info",
        ]
        self.proc = subprocess.Popen(  # nosec B603
            cmd,
            cwd=str(BACKEND_DIR),
            env=env,
            stdout=self.log_file,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def stop(self) -> None:
        if self.proc is None:
            return
        if self.proc.poll() is not None:
            return
        self.proc.terminate()
        try:
            self.proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait(timeout=4)

    def read_log_tail(self, lines: int = 80) -> str:
        try:
            path = Path(self.log_file.name)
            content = path.read_text(encoding="utf-8", errors="replace").splitlines()
            return "\n".join(content[-lines:])
        except Exception:
            return "<log unavailable>"


async def wait_for_health(base_url: str, process: BackendProcess, *, timeout_sec: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_sec
    async with httpx.AsyncClient(timeout=2.0) as client:
        while time.monotonic() < deadline:
            if process.proc is not None and process.proc.poll() is not None:
                raise RuntimeError(f"Server at {base_url} exited with status {process.proc.returncode} before startup")
            try:
                response = await client.get(f"{base_url}/health")
                if response.status_code == 200:
                    return
            except httpx.TransportError:
                pass
            await asyncio.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for health at {base_url}")


async def recv_until(
    websocket: websockets.WebSocketClientProtocol,
    *,
    predicate,
    timeout_sec: float,
    label: str,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_sec
    seen: list[str] = []
    while time.monotonic() < deadline:
        remaining = max(0.1, deadline - time.monotonic())
        raw = await asyncio.wait_for(websocket.recv(), timeout=remaining)
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="replace")
        payload = json.loads(raw)
        message_type = str(payload.get("type") or "")
        if message_type:
            seen.append(message_type)
        if predicate(payload):
            return payload
    raise RuntimeError(f"Timed out waiting for {label}; saw message types: {seen}")


async def run() -> None:
    # SMOKE_BASE_A/SMOKE_BASE_B: two already-running instances (for example a throwaway
    # multi-worker test server) instead of starting two local ones. They must share a
    # database and Redis; the check creates its own "(delete me)"-style workspace.
    external_a, external_b = os.environ.get("SMOKE_BASE_A"), os.environ.get("SMOKE_BASE_B")
    base_a = external_a or f"http://{HOST}:{PORT_A}"
    base_b = external_b or f"http://{HOST}:{PORT_B}"

    process_a = BackendProcess(PORT_A)
    process_b = BackendProcess(PORT_B)
    try:
        if not (external_a and external_b):
            signing_secret = secrets.token_urlsafe(32)
            process_a.start(signing_secret)
            process_b.start(signing_secret)
        await wait_for_health(base_a, process_a)
        await wait_for_health(base_b, process_b)

        room_key = f"e2e-{secrets.token_hex(4)}"
        async with httpx.AsyncClient(timeout=8.0) as client:
            # Rooms belong to a team workspace; each scout joins it with the code
            # and acts under their own workspace access.
            team = await client.post(
                f"{base_a}/workspaces",
                json={"name": f"smoke {room_key}", "display_name": "SmokeTest"},
            )
            team.raise_for_status()
            join_code = team.json()["join_code"]
            workspace_by_profile = {"SmokeTest": team.json()["access"]["token"]}
            for scout_profile in ("ScoutA", "ScoutB"):
                member = await client.post(
                    f"{base_b}/workspaces/join",
                    json={"join_code": join_code, "display_name": scout_profile},
                )
                member.raise_for_status()
                workspace_by_profile[scout_profile] = member.json()["access"]["token"]

            created = await client.post(
                f"{base_a}/scouting/rooms",
                headers={"X-Workspace-Access": workspace_by_profile["SmokeTest"]},
                json={
                    "room_key": room_key,
                    "title": "multi instance e2e",
                    "scout_profile": "SmokeTest",
                    "create_if_missing": True,
                },
            )
            created.raise_for_status()
            access_by_profile: dict[str, dict[str, str]] = {}
            # ScoutB joins on A and connects its socket to B: under several workers the
            # join and the socket routinely land on different processes.
            for scout_profile, join_base_url in (
                ("ScoutA", base_a),
                ("ScoutB", base_a),
            ):
                joined = await client.post(
                    f"{join_base_url}/scouting/rooms",
                    headers={"X-Workspace-Access": workspace_by_profile[scout_profile]},
                    json={
                        "room_key": room_key,
                        "scout_profile": scout_profile,
                    },
                )
                joined.raise_for_status()
                access = joined.json().get("access") or {}
                token = str(access.get("room_access_token") or "")
                header = str(access.get("header") or "X-Scouting-Room-Access")
                if not token:
                    raise RuntimeError(f"Room access token missing for {scout_profile}")
                access_by_profile[scout_profile] = {
                    "token": token,
                    "header": header,
                    "workspace": workspace_by_profile[scout_profile],
                }

        ws_a_url = (
            f"{base_a.replace('http', 'ws', 1)}/scouting/rooms/{room_key}/ws"
            f"?scout_profile=ScoutA&client_id=client-a"
            f"&room_access={quote(access_by_profile['ScoutA']['token'], safe='')}"
            f"&workspace_access={quote(access_by_profile['ScoutA']['workspace'], safe='')}"
        )
        ws_b_url = (
            f"{base_b.replace('http', 'ws', 1)}/scouting/rooms/{room_key}/ws"
            f"?scout_profile=ScoutB&client_id=client-b"
            f"&room_access={quote(access_by_profile['ScoutB']['token'], safe='')}"
            f"&workspace_access={quote(access_by_profile['ScoutB']['workspace'], safe='')}"
        )

        async with AsyncExitStack() as stack:
            ws_a = await stack.enter_async_context(websockets.connect(ws_a_url, open_timeout=8.0))
            ws_b = await stack.enter_async_context(websockets.connect(ws_b_url, open_timeout=8.0))

            await recv_until(
                ws_a,
                predicate=lambda payload: payload.get("type") == "snapshot",
                timeout_sec=8.0,
                label="snapshot on instance A",
            )
            await recv_until(
                ws_b,
                predicate=lambda payload: payload.get("type") == "snapshot",
                timeout_sec=8.0,
                label="snapshot on instance B",
            )

            entry_id_a = f"entry-a-{secrets.token_hex(3)}"
            entry_id_b = f"entry-b-{secrets.token_hex(3)}"

            async with httpx.AsyncClient(timeout=8.0) as client:
                save_a = await client.post(
                    f"{base_a}/scouting/rooms/{room_key}/entries",
                    headers={
                        access_by_profile["ScoutA"]["header"]:
                            access_by_profile["ScoutA"]["token"],
                        "X-Workspace-Access": access_by_profile["ScoutA"]["workspace"],
                    },
                    json={
                        "scout_profile": "ScoutA",
                        "entry": {
                            "id": entry_id_a,
                            "team_key": "frc118",
                            "match_key": "2026test_qm1",
                            "points": {"total": 12},
                        },
                        "client_entry_id": entry_id_a,
                    },
                )
                save_a.raise_for_status()

            await recv_until(
                ws_a,
                predicate=lambda payload: payload.get("type") == "entry_saved"
                and (payload.get("entry") or {}).get("id") == entry_id_a,
                timeout_sec=8.0,
                label="entry_saved on instance A websocket",
            )
            await recv_until(
                ws_b,
                predicate=lambda payload: payload.get("type") == "entry_saved"
                and (payload.get("entry") or {}).get("id") == entry_id_a,
                timeout_sec=8.0,
                label="cross-instance entry_saved on instance B websocket",
            )

            async with httpx.AsyncClient(timeout=8.0) as client:
                save_b = await client.post(
                    f"{base_b}/scouting/rooms/{room_key}/entries",
                    headers={
                        access_by_profile["ScoutB"]["header"]:
                            access_by_profile["ScoutB"]["token"],
                        "X-Workspace-Access": access_by_profile["ScoutB"]["workspace"],
                    },
                    json={
                        "scout_profile": "ScoutB",
                        "entry": {
                            "id": entry_id_b,
                            "team_key": "frc148",
                            "match_key": "2026test_qm2",
                            "points": {"total": 18},
                        },
                        "client_entry_id": entry_id_b,
                    },
                )
                save_b.raise_for_status()

            await recv_until(
                ws_b,
                predicate=lambda payload: payload.get("type") == "entry_saved"
                and (payload.get("entry") or {}).get("id") == entry_id_b,
                timeout_sec=8.0,
                label="entry_saved on instance B websocket",
            )
            await recv_until(
                ws_a,
                predicate=lambda payload: payload.get("type") == "entry_saved"
                and (payload.get("entry") or {}).get("id") == entry_id_b,
                timeout_sec=8.0,
                label="cross-instance entry_saved on instance A websocket",
            )

        # The same member opening the room on a second device whose socket lands on the
        # other instance takes over; the older socket is closed as replaced.
        ws_a_second_url = ws_a_url.replace(f":{PORT_A}/", f":{PORT_B}/").replace("client-a", "client-a2")
        async with websockets.connect(ws_a_url, open_timeout=8.0) as first:
            await recv_until(first, predicate=lambda p: p.get("type") == "snapshot", timeout_sec=8.0, label="first socket snapshot")
            async with websockets.connect(ws_a_second_url, open_timeout=8.0) as second:
                await recv_until(second, predicate=lambda p: p.get("type") == "snapshot", timeout_sec=8.0, label="takeover socket snapshot")
                deadline = time.monotonic() + 8.0
                while first.close_code is None and time.monotonic() < deadline:
                    try:
                        await asyncio.wait_for(first.recv(), timeout=0.5)
                    except asyncio.TimeoutError:
                        continue
                    except websockets.ConnectionClosed:
                        break
                if first.close_code != 4403:
                    raise RuntimeError(f"older socket on instance A was not replaced (close code {first.close_code})")

        print(
            json.dumps(
                {
                    "ok": True,
                    "room_key": room_key,
                    "instances": [
                        {"base_url": base_a, "port": PORT_A},
                        {"base_url": base_b, "port": PORT_B},
                    ],
                    "checks": [
                        "join_on_a_socket_on_b",
                        "second_device_takeover_across_instances",
                        "instance_a_local_broadcast",
                        "instance_b_receives_a",
                        "instance_b_local_broadcast",
                        "instance_a_receives_b",
                    ],
                },
                indent=2,
            )
        )
    finally:
        process_a.stop()
        process_b.stop()
        if process_a.proc and process_a.proc.returncode not in (None, 0, -signal.SIGTERM):
            print("\n[instance A log tail]\n" + process_a.read_log_tail(), file=sys.stderr)
        if process_b.proc and process_b.proc.returncode not in (None, 0, -signal.SIGTERM):
            print("\n[instance B log tail]\n" + process_b.read_log_tail(), file=sys.stderr)


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        raise
    except Exception as exc:
        print(f"Smoke test failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
