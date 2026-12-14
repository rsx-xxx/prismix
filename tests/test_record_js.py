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
def test_notes_are_paired_and_held_notes_end_with_the_take():
    got = run(f"""
globalThis.document = {{ getElementById: () => null }};
const {{ pairNotes }} = await import({str(WEB / 'record.js')!r});
const ev = [{{ on: true, n: 60, ch: 0, pos: 1 }}, {{ on: true, n: 64, ch: 0, pos: 1.5 }}, {{ on: false, n: 60, ch: 0, pos: 2 }}, {{ on: false, n: 99, ch: 0, pos: 2.2 }}];
console.log(JSON.stringify(pairNotes(ev, 5)));
""")
    assert got == [{"pitch": 60, "a": 1, "b": 2}, {"pitch": 64, "a": 1.5, "b": 5}]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_pitch_finds_its_string_and_fret_on_keys_and_not_below_the_range():
    got = run(f"""
const {{ stringFret }} = await import({str(WEB / 'roll.js')!r});
const keys = [84, 48, 12];
console.log(JSON.stringify([stringFret(keys, 60), stringFret(keys, 90), stringFret(keys, 30), stringFret(keys, 5)]));
""")
    assert got == [[1, 12], [0, 6], [2, 18], None]
