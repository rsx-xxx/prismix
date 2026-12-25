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


def js(expr):
    script = f"const m = await import({str(WEB / 'skips.js')!r}); console.log(JSON.stringify({expr}));"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


BARS = "[1, 3, 5, 7, 9, 11]"  # two-second bars after a one-second lead-in, in a 14-second song


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_skips_cover_whole_bars():
    assert js(f"m.snapRange({{ s: 3.4, e: 8.6 }}, {BARS}, 14)") == {"s": 3, "e": 9}
    assert js(f"m.snapRange({{ s: 5.2, e: 5.6 }}, {BARS}, 14)") == {"s": 5, "e": 7}  # less than a bar: the bar it is in
    assert js(f"m.snapRange({{ s: 0.2, e: 13.8 }}, {BARS}, 14)") == {"s": 0, "e": 14}
    assert js("m.snapRange({ s: 3.4, e: 8.6 }, [], 14)") == {"s": 3.4, "e": 8.6}  # no bars known yet


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_dragging_steps_from_bar_to_bar():
    r = "{ s: 3, e: 9 }"
    assert js(f"m.moveEdge({r}, 's', 5.8, {BARS}, 14)") == {"s": 5, "e": 9}
    assert js(f"m.moveEdge({r}, 's', 12, {BARS}, 14)") == {"s": 7, "e": 9}  # one bar always stays
    assert js(f"m.moveEdge({r}, 'e', 0, {BARS}, 14)") == {"s": 3, "e": 5}
    assert js(f"m.moveBlock({r}, 1.8, {BARS}, 14)") == {"s": 5, "e": 11}
    assert js(f"m.moveBlock({r}, 50, {BARS}, 14)") == {"s": 7, "e": 14}  # stops at the end with its three bars
    assert js("m.moveEdge({ s: 3, e: 9 }, 'e', 1, [], 14)") == {"s": 3, "e": 3.2}


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_border_labels_name_the_time_and_the_bar():
    assert js(f"m.edgeLabel(5, 's', {BARS})") == "0:05 · bar 3"
    assert js(f"m.edgeLabel(9, 'e', {BARS})") == "0:09 · end of bar 4"
    assert js(f"m.edgeLabel(14, 'e', {BARS})") == "0:14 · end of bar 6"
    assert js(f"m.edgeLabel(0, 's', {BARS})") == "0:00 · before bar 1"
    assert js("m.edgeLabel(65, 's', [])") == "1:05"
