import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node not installed")


def node(script):
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


CASES = [
    ("The Last Song of the Moon", "Faience Knife - Topic", "The Last Song of the Moon", "Faience Knife"),
    ("СЛОТ – Круги на воде (Official Music Video)", "theslot", "Круги на воде", "СЛОТ"),
    ("Обстоятельства - Маяк (Lyric video)", "Обстоятельства", "Маяк", "Обстоятельства"),
    ("Маяк (Live At Resonant Arts)", "Обстоятельства - Topic", "Маяк (Live At Resonant Arts)", "Обстоятельства"),
    ("Noize MC - Жвачка (неофициальный).", "AUTHOR", "Жвачка", "Noize MC"),
    ("Океан Ельзи - Обійми | Obijmy (2013, official video)", "Океан Ельзи", "Обійми", "Океан Ельзи"),
    ("Every Breath You Take - Music Travel Love (The Police Cover)", "Music Travel Love", "Every Breath You Take", "Music Travel Love"),
    ("Король и Шут - Проклятый старый дом [Official video] HD Remastered", "ХИТ ЗА ХИТОМ!", "Проклятый старый дом", "Король и Шут"),
    ('Falling In Reverse - "God Is A Weapon (feat. Marilyn Manson)"', "Epitaph Records", "God Is A Weapon (feat. Marilyn Manson)", "Falling In Reverse"),
    ("Планы на это лето (ремастер)", "Сироткин", "Планы на это лето (ремастер)", "Сироткин"),
    ("Video Killed the Radio Star", "The Buggles", "Video Killed the Radio Star", "The Buggles"),
    ("Mr. Brightside", "", "Mr. Brightside", ""),
]


def test_song_names():
    got = node(f"""
const n = await import({(WEB / 'names.js').as_uri()!r});
console.log(JSON.stringify({json.dumps([[a, b] for a, b, *_ in CASES])}.map(([t, c]) => {{ const r = n.songName(t, c); return [r.title, r.artist]; }})));""")
    assert got == [[t, a] for *_, t, a in CASES]


def test_uploads_keep_the_name_they_were_given():
    got = node(f"""
const n = await import({(WEB / 'names.js').as_uri()!r});
console.log(JSON.stringify(n.nameOf('u-0123456789'.slice(0, 11), {{ title: 'Demo - take 2 (audio)', channel: 'Uploaded file' }})));""")
    assert got["title"] == "Demo - take 2 (audio)"


def test_chords_only_move_apart_when_they_would_touch():
    got = node(f"""
globalThis.document = {{ getElementById: () => null, documentElement: {{ style: {{}} }}, addEventListener() {{}} }};
const l = await import({(WEB / 'lyrics.js').as_uri()!r});
const tl = l.timeLine('oh darling', 0, 4);
const w = (at) => (k) => (at.includes(k) ? '40px' : '');
console.log(JSON.stringify([[...l.chordRoom(tl, w([0]))], [...l.chordRoom(tl, w([0, 1]))]]));""")
    assert got[0] == []
    assert got[1] == [[1, "max(0px, calc(40px - 1.31em))"]]
