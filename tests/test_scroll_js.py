import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node not installed")

# A pane as Chromium reports it: rects in zoomed pixels, offsetHeight/scrollTop/clientHeight in unzoomed ones.
SETUP = """
const Z = %s, TOP = 100;
globalThis.innerHeight = 2000;
globalThis.document = { documentElement: { style: { zoom: String(Z) } }, getElementById: () => null, querySelector: () => null };
const box = { offsetHeight: 401, clientHeight: 401, scrollTop: 9000, getBoundingClientRect: () => ({ top: TOP, bottom: TOP + 400.6 * Z, height: 400.6 * Z }) };
const row = (y, h) => ({ getBoundingClientRect: () => ({ top: TOP + (y - box.scrollTop) * Z, height: h * Z }) });
"""


def node(script):
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize("zoom", [0.4, 0.8, 1, 1.3, 1.6])
def test_a_row_far_down_is_found_at_the_same_place_at_any_page_scale(zoom):
    got = node(SETUP % zoom + f"""
const s = await import({(WEB / 'scroll.js').as_uri()!r});
console.log(JSON.stringify({{ mid: s.middleIn(box, row(16000, 120)), anchor: s.anchorAt(box, 0.5) }}));""")
    assert got["mid"] == pytest.approx(16060, abs=0.01)
    assert got["anchor"] == pytest.approx(200.3, abs=0.5)


def test_a_scroll_by_hand_holds_every_pane_until_playback_runs_on():
    got = node(f"""
const {{ holdFor }} = await import({(WEB / 'scroll.js').as_uri()!r});
const p = new EventTarget(); p.playing = false;
let now = 0; Date.now = () => now;
const a = holdFor(p), b = holdFor(p), out = [a === b];
a.grab(6000); now = 60000; out.push(b.held()); // paused: stays where it was left
p.playing = true; p.dispatchEvent(new Event('state')); out.push(b.held());
a.grab(6000); now += 5000; out.push(b.held()); now += 1001; out.push(b.held());
a.grab(6000); p.dispatchEvent(new Event('seek')); out.push(b.held());
console.log(JSON.stringify(out));""")
    assert got == [True, True, False, True, False, False]
