import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"

SCRIPT = """
import * as at from %r;
import { toAlphaTex } from %r;
const parse = (tex) => { const i = new at.importer.AlphaTexImporter(); i.initFromString(tex, new at.Settings()); return i.readScore(); };
const guitar = [64, 59, 55, 50, 45, 40];
const cases = {
  fx: { kind: 'guitar', name: 'G', tuning: guitar, bars: [
    { len: 1, mark: 'Intro', n: [[0, 0.25, [[2, 5]]], [0.25, 0.25, [[2, 7, 'h']]], [0.5, 0.125, [[1, 3, 's'], [2, 5]]], [0.625, 0.375, [[0, 0, 'x']]]] },
    { len: 1, n: [] },
    { len: 0.75, n: [[0, 0.5, [[3, 2, 'm']]], [0.5, 0.2, [[3, 2, 't']]]] },
    { len: 0.875, n: [[0, 0.875, [[3, 2]]]] },
  ] },
  keys: { kind: 'keys', name: 'P', tuning: [84, 48, 12], bars: [{ len: 1, n: [[0, 0.5, [[1, 12], [1, 16]]], [0.5, 0.5, [[0, 0]]]] }] },
  // a section name right before a note named like a word (A4) must not swallow the note; a tie on a pitched staff is not written
  lead: { kind: 'other', name: 'Lead', tuning: guitar, bars: [{ len: 1, n: [] }, { len: 1, mark: 'Припев', n: [[0, 0.25, [[2, 5]]], [0.25, 0.25, [[2, 5, 't']]]] }] },
  bass: { kind: 'bass', name: 'B', tuning: [43, 38, 33, 28], bars: [{ len: 1, n: [[0, 0.0625, [[3, 0]]], [0.03, 0.0625, [[3, 1]]]] }] },
};
const chords = (i) => (i === 0 ? [{ name: 'A♭maj7', f: 0 }, { name: 'G', f: 0.5 }] : []);
const out = {};
for (const [k, p] of Object.entries(cases)) {
  const tex = toAlphaTex(p, { title: 'T', bpm: 100, chords });
  const score = parse(tex);
  out[k] = { bars: score.masterBars.length, beats: score.tracks[0].staves[0].bars.map((b) => b.voices[0].beats.length) };
}
const same = toAlphaTex({ kind: 'guitar', name: 'G', tuning: guitar, bars: [{ len: 1, n: [] }, { len: 1, n: [] }, { len: 1, n: [] }] }, { chords: (i) => [{ name: i < 2 ? 'Am' : 'G', f: 0 }] });
out.named = (same.match(/ch "/g) || []).length;
out.drums = toAlphaTex({ kind: 'drums', tuning: [], bars: [{ len: 1, n: [] }] });
console.log(JSON.stringify(out));
"""


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_every_kind_of_part_becomes_alphatex_that_alphatab_reads():
    script = SCRIPT % (str(WEB / "vendor/alphatab/alphaTab.core.min.mjs"), str(WEB / "alphatex.js"))
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60, check=True)
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["fx"]["bars"] == 4 and got["fx"]["beats"][1] == 1  # an empty bar is one rest
    assert got["lead"]["bars"] == 2 and got["lead"]["beats"][1] >= 2
    assert got["keys"]["beats"] == [2] and got["bass"]["bars"] == 1
    assert got["named"] == 2  # a chord that carries on over a barline is named once
    assert got["drums"] is None  # drums stay on the classic view


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_key_change_moves_the_frets_and_keeps_them_on_the_neck():
    script = """
import { transposeFrets } from "__PATH__";
const p = { kind: 'guitar', bars: [{ n: [[0, 0.25, [[0, 3], [1, 5, 'h']]]] }] };
const f = (x) => x.bars[0].n[0][2].map((n) => n.slice(0, 2).join(':'));
console.log(JSON.stringify([f(transposeFrets(p, 0)), f(transposeFrets(p, 2)), f(transposeFrets(p, -5)), f(transposeFrets(p, 23))]));
""".replace("__PATH__", str(WEB / "alphatex.js"))
    run = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == [["0:3", "1:5"], ["0:5", "1:7"], ["0:10", "1:12"], ["0:14", "1:16"]]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_guitar_part_becomes_a_treble_score_in_the_current_key():
    script = """
import * as at from "__AT__";
import { toAlphaTex, pianoPart, transposeFrets } from "__WEB__/alphatex.js";
import { partFifths } from "__WEB__/studio-staff.js";
const parse = (tex) => { const i = new at.importer.AlphaTexImporter(); i.initFromString(tex, new at.Settings()); return i.readScore(); };
const guitar = { kind: 'guitar', name: 'G', tuning: [64, 59, 55, 50, 45, 40], bars: [
  { len: 1, mark: 'Intro', n: [[0, 0.5, [[0, 0], [1, 1], [2, 0], [4, 3]]], [0.5, 0.5, [[0, 0, 't'], [1, 5], [3, 0, 'x']]]] },
  { len: 1, n: [[0, 1, [[5, 3, 'm']]]] }] };
const at_ = (by) => {
  const p = transposeFrets(pianoPart(guitar), by);
  const s = parse(toAlphaTex(p, { fifths: partFifths(p, { tonic: 0, mode: 'major' }, by), chords: () => [{ name: 'C', f: 0 }] }));
  return s.tracks[0].staves.map((st) => ({ tab: st.showTablature, ks: st.bars[0].keySignature, treble: st.bars[0].clef === at.model.Clef.G2,
    notes: st.bars.map((b) => b.voices[0].beats.map((x) => x.notes.map((n) => n.realValue).sort((a, b) => a - b))), tie: st.bars[0].voices[0].beats.some((x) => x.notes.some((n) => n.isTieDestination)) }));
};
console.log(JSON.stringify({ c: at_(0), eb: at_(3), low: at_(-5), kind: guitar.kind }));
""".replace("__AT__", str(WEB / "vendor/alphatab/alphaTab.core.min.mjs")).replace("__WEB__", str(WEB))
    run = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    got = json.loads(run.stdout.strip().splitlines()[-1])
    assert len(got["c"]) == 1
    staff = got["c"][0]
    assert not staff["tab"] and staff["treble"]
    assert staff["notes"] == [[[48, 55, 60, 64], [64]], [[43]]]  # the unison is one key, the dead note is gone
    assert staff["tie"] and staff["ks"] == 0
    assert len(got["eb"]) == 1 and got["eb"][0]["ks"] == -3 and got["eb"][0]["notes"][0][0] == [51, 58, 63, 67]
    assert len(got["low"]) == 1 and got["low"][0]["treble"] and got["low"][0]["notes"][1] == [[38]]  # treble clef even for low notes
    assert got["kind"] == "guitar"  # the tab itself is untouched
