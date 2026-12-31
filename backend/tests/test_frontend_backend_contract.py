from __future__ import annotations

import re
from pathlib import Path

from app.main import app

ROOT_DIR = Path(__file__).resolve().parents[2]
FRONTEND_API_TS = ROOT_DIR / "ScoutingApp" / "src" / "api.ts"

# api.ts's request helpers, and the method each uses when the call doesn't name one.
_CALLER_METHODS = {
    "apiFetch": "GET",
    "apiJson": "GET",
    "getIntel": "GET",
    "postToRoom": "POST",
    "seedGetCache": "GET",
    "withLiveVersion": "GET",
    "workspaceCall": "GET",
}
_FRONTEND_FETCH_CALL = re.compile(
    r"\b(" + "|".join(_CALLER_METHODS) + r")(?:<[^()`]*>)?\(\s*`(\$\{API\}[^`]*)`\s*(?:,\s*(\{[\s\S]*?\})\s*,?)?\s*[,)]",
)
_FRONTEND_METHOD = re.compile(r'method\s*:\s*"(GET|POST|PUT|PATCH|DELETE)"')

def _normalize_path(path: str) -> str:
    value = str(path or "").strip()
    value = re.sub(r"\$\{[^}]+\}", "{var}", value)
    value = re.sub(r"\{[^}]+\}", "{var}", value)
    value = re.sub(r"/+", "/", value)
    value = value.rstrip("/") or "/"
    if not value.startswith("/"):
        value = f"/{value}"
    return value

def _normalize_frontend_api_path(path: str) -> str:
    value = str(path or "")
    if "?" in value:
        value = value.split("?", 1)[0]
    while True:
        suffix_match = re.search(r"\$\{[^}]+\}$", value)
        if not suffix_match:
            break
        if suffix_match.start() > 0 and value[suffix_match.start() - 1] != "/":
            value = value[: suffix_match.start()]
            continue
        break
    return _normalize_path(value)

def _frontend_http_contract() -> set[tuple[str, str]]:
    text = FRONTEND_API_TS.read_text()
    routes: set[tuple[str, str]] = set()
    for match in _FRONTEND_FETCH_CALL.finditer(text):
        caller, template, options_blob = match.groups()
        method_match = _FRONTEND_METHOD.search(options_blob or "")
        method = method_match.group(1) if method_match else _CALLER_METHODS[caller]
        route = template.split("${API}", 1)[1]
        routes.add((method, _normalize_frontend_api_path(route)))
    return routes

def _backend_http_contract() -> set[tuple[str, str]]:
    return {
        (method.upper(), _normalize_path(path))
        for path, operations in app.openapi()["paths"].items()
        for method in operations
    }

def test_frontend_http_routes_exist_in_backend_contract() -> None:
    frontend_routes = _frontend_http_contract()
    backend_routes = _backend_http_contract()
    # Every URL in api.ts is read, so a new request helper can't slip past the pattern.
    text = FRONTEND_API_TS.read_text()
    assert len(_FRONTEND_FETCH_CALL.findall(text)) == len(re.findall(r"`\$\{API\}/\w", text))
    missing = sorted(frontend_routes - backend_routes)
    assert not missing, f"Frontend API routes missing in backend: {missing}"

def test_scouting_room_websocket_path_is_wired() -> None:
    frontend_text = FRONTEND_API_TS.read_text()
    assert re.search(r"scouting/rooms/\$\{[^}]+\}/ws", frontend_text), (
        "Frontend websocket URL builder path missing from api.ts"
    )
    assert app.url_path_for("scouting_room_ws", room_key="x") == "/scouting/rooms/x/ws"
