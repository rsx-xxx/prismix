import json
import shutil
import subprocess
from pathlib import Path

import pytest

SYNC = Path(__file__).resolve().parents[1] / "prismix" / "web" / "sync.js"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node not installed")


def run(body):
    script = f"const {{ createClock, createServo, loopGap }} = await import({str(SYNC)!r});\n{body}"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_a_slow_exchange_does_not_move_the_clock():
    # true offset 5000: a clean 10 ms exchange, then a lopsided one of 300 ms (all the delay on the way back)
    out = run("""const c = createClock(); c.add(0, 10, 5005); const a = c.offset; c.add(1000, 1300, 6005); console.log(JSON.stringify([a, c.offset]));""")
    assert out == [5000, 5000]


def test_a_clock_that_really_jumped_is_taken_over_at_once():
    out = run("""const c = createClock(); c.add(0, 10, 5005); c.add(1000, 1020, 66010); console.log(JSON.stringify(c.offset));""")
    assert out == 65000


def test_the_gap_across_a_loop_end_is_the_short_way_round():
    out = run("""const l = { a: 10, b: 20 }; console.log(JSON.stringify([loopGap(9.9, l), loopGap(-9.9, l), loopGap(0.2, l), loopGap(9.9, null)]));""")
    assert [round(x, 6) for x in out] == [-0.1, 0.1, 0.2, 9.9]


def test_jitter_is_left_alone_and_a_small_gap_is_closed_without_a_jump():
    out = run("""
      const s = createServo(); const seen = [];
      for (const g of [0.01, -0.012, 0.3, 0.004, -0.01, 0.012]) seen.push(s.step(g, seen.length * 500));
      const t = createServo(); let gap = 0.1, jumps = 0, worst = 0, now = 0;
      for (let i = 0; i < 60; i++) { const a = t.step(gap + (i % 2 ? 0.01 : -0.01), now += 500); if (a.seek) jumps++; worst = Math.max(worst, Math.abs(a.rate - 1)); gap += (a.rate - 1) * 0.5; }
      console.log(JSON.stringify({ quiet: seen.every((x) => !x.seek && x.rate === 1), jumps, worst, gap }));""")
    assert out["quiet"]
    assert out["jumps"] == 0
    assert out["worst"] <= 0.0101
    assert abs(out["gap"]) < 0.02


def test_a_large_gap_jumps_once_and_a_host_seek_jumps_right_away():
    out = run("""
      const s = createServo(); const a = [1, 2, 3, 4].map((i) => !!s.step(0.8, i * 500).seek);
      const f = createServo(); f.reset(0);
      console.log(JSON.stringify({ a, soon: !!f.step(5, 100, true).seek, forced: !!f.step(5, 600, true).seek }));""")
    assert out["a"] == [False, False, True, False]
    assert out["forced"] and not out["soon"]
