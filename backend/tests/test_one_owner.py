# One concept, one function. A second copy is how a fix lands in one place and misses the other
# sixteen, so a copy fails here, even one with its names changed. The frontend's version of this
# is ScoutingApp/src/consistency.test.ts.
from __future__ import annotations

import ast
from collections import defaultdict
from pathlib import Path
import re

import pytest

APP = Path(__file__).resolve().parents[1] / "app"
# The rating research hashes its own source files, and its finished experiments stay as they ran.
SOURCES = {
    str(path.relative_to(APP)): path.read_text()
    for path in sorted(APP.rglob("*.py"))
    if "services/ratings/" not in path.as_posix()
}


class _Rename(ast.NodeTransformer):
    # Every argument and local becomes v0, v1, ... in the order it first appears.
    def __init__(self) -> None:
        self.names: dict[str, str] = {}

    def _new(self, name: str) -> str:
        return self.names.setdefault(name, f"v{len(self.names)}")

    def visit_arg(self, node: ast.arg) -> ast.arg:
        node.arg, node.annotation = self._new(node.arg), None
        return node

    def visit_Name(self, node: ast.Name) -> ast.Name:
        node.id = self._new(node.id) if isinstance(node.ctx, ast.Store) else self.names.get(node.id, node.id)
        return node


def _shape(function: ast.AST) -> str:
    function = ast.parse(ast.unparse(function)).body[0]
    function.name, function.returns, function.decorator_list = "f", None, []
    return ast.dump(_Rename().visit(function))


def _size(function: ast.AST) -> int:
    return sum(isinstance(node, ast.expr) for node in ast.walk(function))


def _twins(sources: dict[str, str]) -> list[list[str]]:
    by_shape = defaultdict(list)
    for name, text in sources.items():
        for node in ast.walk(ast.parse(text)):
            # Below this a function is a one-line call or a constructor, with nothing to drift.
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and _size(node) > 6:
                by_shape[_shape(node)].append(f"{name}:{node.lineno} {node.name}")
    return [places for places in by_shape.values() if len(places) > 1]


def test_no_function_is_written_twice():
    assert _twins(SOURCES) == []


def test_the_twin_check_sees_through_names_but_not_through_behaviour():
    first = "def clip(value, low, high):\n    kept = min(high, value)\n    return max(low, kept)\n"
    renamed = "def _bound(x: float, a: float, b: float) -> float:\n    y = min(b, x)\n    return max(a, y)\n"
    swapped = renamed.replace("min(b, x)", "min(a, x)")
    assert len(_twins({"a.py": first, "b.py": renamed})) == 1
    assert _twins({"a.py": first, "b.py": swapped}) == []


# What may be written only in the file that owns it.
RULES = {
    "a 404 for an unknown event (event_or_404)": (
        r'"Event \{event_key\} not found"',
        # The schedule importer knows the event is missing because TBA said so.
        {"api/common.py", "api/routes_matches.py"},
    ),
    "adding frc to a typed team (typed_team_key)": (r'startswith\("frc"\) else|f"frc\{t\}"', {"services/team_utils.py"}),
    "what a team key looks like (stored_team_key, TEAM_PATTERN)": (r"frc\)?\??\\d\{1,5\}", {"services/team_utils.py", "api/common.py"}),
    "what an event key looks like (EVENT_KEY_RE)": (r"\^\\d\{4\}\[a-z0-9\][^)]*\$\"", {"services/team_utils.py"}),
    "how a match is written (match_label)": (r'"(?:Qual|Playoff|Quals|Semis|Final) \{|f"(?:QM|SF|Q|M|F) ?\{', set()),
    "the order of the levels (match_sort_key)": (r'"qm": ?0', {"services/utils.py"}),
    "reading a UTC time (parse_utc, as_utc)": (r"replace\(tzinfo=timezone\.utc\)", {"services/utils.py"}),
    "counting toward a limit (count_up)": (
        # The ops check's lock streak is no limit: every sighting renews it.
        r"\.incr\(",
        {"services/ops_monitoring.py"},
    ),
    # Settings declares every name, type and default once; re-stating them is how two defaults drift apart.
    "reading a setting (settings.name)": (r"getattr\(\s*settings\b|\b(?:int|float|str)\(settings\.\w+\)", set()),
    "which season it is (CURRENT_SEASON_YEAR)": (r"load_game_config\(\)\.season_year", {"services/season_config.py"}),
    "building a team's intel (team_payload)": (r"def (?:build_team_intel_payload|build_event_teams_intel_payload)", {"services/intel/team_payload.py"}),
    "an unusable room table (_needs_table)": (r"Apply database migration", {"api/routes_scouting_rooms.py"}),
}


@pytest.mark.parametrize("what", RULES)
def test_only_the_owner_writes_it(what):
    pattern, owners = RULES[what]
    assert {name for name, text in SOURCES.items() if re.search(pattern, text)} <= owners
