import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"


def run(script: str):
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_clicks_follow_the_songs_beats_and_accent_the_bars_at_any_speed():
    got = run(f"""
const {{ plan, beatsIn }} = await import({str(WEB / 'metronome.js')!r});
const s = {{ beats: [0, 0.5, 1.0, 1.5, 2.0, 2.4, 2.8, 3.2, 3.6], bars: [0, 4, 8] }}; // the tempo speeds up after two seconds
const normal = plan(s, {{ from: 0.2, to: 2.1, speed: 1 }});
const slow = plan(s, {{ from: 0.2, to: 2.1, speed: 0.5 }});
const sub = plan(s, {{ from: 0, to: 1.0, speed: 1, sub: true }});
const loop = plan(s, {{ from: 1.8, to: 2.9, speed: 1, loop: {{ a: 0, b: 2.2 }} }});
console.log(JSON.stringify({{
  secs: normal.map((c) => c.sec), accents: normal.map((c) => c.accent),
  dt: normal.map((c) => +c.dt.toFixed(3)), slow: slow.map((c) => +c.dt.toFixed(3)),
  sub: sub.map((c) => [c.sec, c.sub]),
  loop: loop.map((c) => [c.sec, +c.dt.toFixed(3)]),
  none: beatsIn(s, 5, 6).length + beatsIn(null, 0, 1).length,
}}));
""")
    assert got["secs"] == [0.5, 1.0, 1.5, 2.0] and got["accents"] == [False, False, False, True]
    assert got["dt"] == [0.3, 0.8, 1.3, 1.8]
    assert got["slow"] == [0.6, 1.6, 2.6, 3.6]  # half speed: every click comes twice as late
    assert got["sub"] == [[0, False], [0.25, True], [0.5, False], [0.75, True]]
    # the loop ends at 2.2: the beat at 2.0 sounds, then the song carries on from the loop start (0, 0.5 ...) without a gap
    assert got["loop"][0] == [2.0, 0.2] and got["loop"][1][0] == 0 and got["loop"][1][1] == 0.4
    assert got["none"] == 0


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_beats_are_smoothed_to_a_steady_grid_that_still_follows_a_tempo_change():
    got = run(f"""
const {{ smoothBeats }} = await import({str(WEB / 'metronome.js')!r});
let seed = 5; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
const truth = Array.from({{ length: 60 }}, (_, i) => (i < 30 ? i * 0.5 : 15 + (i - 30) * 0.4)); // 120 BPM, then 150
const heard = truth.map((t) => t + rnd() * 0.05); // +-25 ms of tracker noise
const sm = smoothBeats(heard);
const err = (a) => Math.sqrt(a.reduce((s, t, i) => s + (t - truth[i]) ** 2, 0) / a.length);
const spread = (a) => {{ const d = a.slice(1).map((t, i) => t - a[i]); const m = d.reduce((x, y) => x + y) / d.length; return Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / d.length); }};
console.log(JSON.stringify({{ before: err(heard), after: err(sm), n: sm.length, tiny: smoothBeats([1, 2]).length }}));
""")
    assert got["after"] < got["before"] * 0.7  # closer to the true grid than the raw beats
    assert got["n"] == 60 and got["tiny"] == 2
