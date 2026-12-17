"""Chord fingerings: the default is the convenient, standard way to play a chord, and a player's pick wins (pure functions in web/theory.js)."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

NODE = shutil.which("node")
THEORY = Path(__file__).resolve().parent.parent / "prismix" / "web" / "theory.js"

SCRIPT = """
import { voicing, rankedVoicings, voicingId, shapeChoiceKey, TUNINGS } from '%s';
const N = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const show = (v) => v.frets.map((f) => (f < 0 ? 'x' : f < 10 ? String(f) : `(${f})`)).join('');
const best = (r, q, semi = 0) => show(voicing({ r: N[r], q }, semi));
const G = { r: 7, q: 'maj' };
const second = rankedVoicings(G, 0)[1];
console.log(JSON.stringify({
  open: [best('C', 'maj'), best('D', 'maj'), best('E', 'maj'), best('G', 'maj'), best('A', 'maj'), best('A', 'min'), best('E', 'min'), best('D', 'min'), best('E', '7'), best('G', '7'), best('C', '7'), best('A', '7')],
  barre: [best('F', 'maj'), best('F', 'min'), best('B', 'min'), best('B', 'maj'), best('Bb', 'maj'), best('G', 'min'), best('C', 'min'), best('F#', 'min')],
  seventh: [best('C', 'maj7'), best('D', 'min7'), best('A', 'min7'), best('E', 'min7'), best('F', 'maj7')],
  capo: best('G', 'maj', -3) /* G shape read three semitones lower: an E shape */,
  all: [...Array(12).keys()].every((r) => ['maj', 'min', '7', 'min7', 'maj7', 'dim', 'aug', 'sus2', 'sus4', 'min6', 'maj6', 'dim7', 'm7b5', 'mmaj7'].every((q) => voicing({ r, q }, 0) !== null)),
  picked: show(voicing(G, 0, { pick: voicingId(second) })) === show(second),
  unknownPick: show(voicing(G, 0, { pick: '9,9,9,9,9,9' })) === best('G', 'maj'),
  key: shapeChoiceKey(G, 0, TUNINGS.guitar),
}));
"""


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_fingering_defaults_and_picks(tmp_path):
    f = tmp_path / "t.mjs"
    f.write_text(SCRIPT % THEORY.as_posix(), "utf-8")
    out = json.loads(subprocess.run([NODE, str(f)], capture_output=True, text=True, check=True).stdout)
    assert out["open"] == ["x32010", "xx0232", "022100", "320003", "x02220", "x02210", "022000", "xx0231", "020100", "320001", "x32310", "x02020"]
    assert out["barre"] == ["133211", "133111", "x24432", "x24442", "x13331", "355333", "x35543", "244222"]
    assert out["seventh"] == ["x32000", "xx0211", "x02010", "020000", "xx3210"]
    assert out["capo"] == "022100"  # a G shape lowered by 3 semitones is the E chord: the open E shape
    assert out["all"] and out["picked"] and out["unknownPick"]
    assert out["key"] == "40,45,50,55,59,64|7:maj"
