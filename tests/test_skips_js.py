import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"


def run(**kw):
    at = kw.get("at", 0)
    script = (
        "const { normalizeSkips, skipRangeAt, editedPosition, editedDuration } = await import("
        f"{str(WEB / 'skips.js')!r});"
        f"const r = normalizeSkips({json.dumps(kw.get('ranges', []))}, {kw.get('duration', 100)});"
        "console.log(JSON.stringify({ r,"
        f" at: {json.dumps(at)}, hit: skipRangeAt(r, {at}),"
        f" editedPos: editedPosition(r, {at}),"
        f" editedDur: editedDuration(r, {kw.get('duration', 100)}) }}));"
    )
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_ranges_are_sorted_merged_and_clamped_to_the_song():
    out = run(ranges=[{"s": 40, "e": 55}, {"s": 10, "e": 20}, {"s": 18, "e": 30}, {"s": -5, "e": 3}, {"s": 90, "e": 400}, {"s": 60, "e": 60.1}, {"s": "x", "e": 5}])
    assert out["r"] == [{"s": 0, "e": 3}, {"s": 10, "e": 30}, {"s": 40, "e": 55}, {"s": 90, "e": 100}]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_the_edited_clock_subtracts_the_skipped_stretches():
    ranges = [{"s": 10, "e": 30}, {"s": 40, "e": 55}]
    assert run(ranges=ranges, at=5, duration=100)["editedPos"] == 5
    assert run(ranges=ranges, at=35, duration=100)["editedPos"] == 15
    inside = run(ranges=ranges, at=50, duration=100)
    assert inside["editedPos"] == 20  # inside a skip it sits at that skip's edited start
    assert inside["hit"] == {"s": 40, "e": 55}
    end = run(ranges=ranges, at=100, duration=100)
    assert end["editedPos"] == 65 and end["editedDur"] == 65 and end["hit"] is None
