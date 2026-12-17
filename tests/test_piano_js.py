"""Piano chord fingering: inversions, fingers and smooth voice leading (pure functions in web/theory.js)."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

NODE = shutil.which("node")
THEORY = Path(__file__).resolve().parent.parent / "prismix" / "web" / "theory.js"

SCRIPT = """
import { pianoInversions, pianoVoicing, pianoSequence, pianoFingers } from '%s';
const C = { r: 0, q: 'maj' }, F = { r: 5, q: 'maj' }, G = { r: 7, q: 'maj' }, Am = { r: 9, q: 'min' }, G7 = { r: 7, q: '7' };
console.log(JSON.stringify({
  cMaj: pianoInversions(C, 0).map((v) => [v.rh, v.fingers, v.lh]),
  g7: pianoInversions(G7, 0).map((v) => [v.rh, v.fingers]),
  up: pianoInversions(C, 2)[0].rh,
  seq: pianoSequence([C, Am, F, G, C], 0).map((v) => [v.inv, v.rh]),
  repeat: pianoSequence([C, C], 0).map((v) => v.inv),
  forced: pianoVoicing(Am, 0, { inv: 4 }).inv,
  fingers: [pianoFingers([60]), pianoFingers([60, 67]), pianoFingers([60, 62, 67, 70, 72])],
  bounds: [['maj', 'min', '7', 'maj7', 'dim7', 'sus4', 'aug'].every((q) => [...Array(12).keys()].every((r) => pianoInversions({ r, q }, 0).every((v) => v.rh[0] >= 60 && v.rh.at(-1) <= 83 && v.lh >= 48 && v.lh <= 59 && v.rh.every((m, i) => i === 0 || m > v.rh[i - 1]))))],
}));
"""


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_piano_voicings(tmp_path):
    f = tmp_path / "t.mjs"
    f.write_text(SCRIPT % THEORY.as_uri())
    got = json.loads(subprocess.run([NODE, f], capture_output=True, text=True, check=True).stdout)
    # C major: root position 1-3-5, first inversion 1-2-5, second inversion 1-3-5; the left hand takes the root below
    assert got["cMaj"] == [[[60, 64, 67], [1, 3, 5], 48], [[64, 67, 72], [1, 2, 5], 48], [[67, 72, 76], [1, 3, 5], 48]]
    # a seventh chord has four inversions, fingered 1-2-3-5
    assert [v[0][0] % 12 for v in got["g7"]] == [7, 11, 2, 5]
    assert got["g7"][0][1] == [1, 2, 3, 5]
    assert got["up"] == [62, 66, 69]  # transposed to D
    # C Am F G C is led smoothly, the hand barely moves: C, Am/C, F/C, G/D, C/E
    assert got["seq"] == [[0, [60, 64, 67]], [1, [60, 64, 69]], [2, [60, 65, 69]], [2, [62, 67, 71]], [1, [64, 67, 72]]]
    assert got["repeat"] == [0, 0]
    assert got["forced"] == 1  # inversion index wraps around a three-note chord
    assert got["fingers"] == [[1], [1, 5], [1, 2, 3, 4, 5]]
    assert got["bounds"] == [True]  # every chord stays between C4 and B5, bass between C3 and B3
