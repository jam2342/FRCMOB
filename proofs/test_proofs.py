import asyncio
from pathlib import Path
import subprocess

from tests.test_edge_cache import cache_decisions
from tests.test_event_sim import deterministic_ranks


def verify(file, examples):
    source = Path(__file__).with_name(file).read_text()
    subprocess.run(
        ["lean", "+leanprover/lean4:v4.37.1", "-DwarningAsError=true", "--stdin"],
        input=source + "\n" + "\n".join(examples), text=True, check=True,
    )


def test_lean_checks_cache_decisions():
    async def certificates():
        examples = []
        async for flags, shared in cache_decisions():
            values = ", ".join(str(bool(flag)).lower() for flag in flags)
            result = str(bool(shared)).lower()
            examples.append(f"example : EdgeCache.eligible ⟨{values}⟩ = {result} := by decide")
        return examples

    examples = asyncio.run(certificates())
    assert len(examples) == 64
    verify("EdgeCache.lean", examples)


def test_lean_checks_forced_ranks():
    examples = []
    for first, second, ranks in deterministic_ranks():
        outcomes = f"{str(first).lower()} {str(second).lower()}"
        examples.append(f"example : Forecast.twoMatchRanks {outcomes} = {list(map(int, ranks))} := by decide")
    assert len(examples) == 4
    verify("Forecast.lean", examples)
