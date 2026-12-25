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
def test_every_click_lands_on_the_sample_its_beat_falls_on_at_any_speed_and_through_a_loop():
    got = run(f"""
const SR = 48000;
globalThis.sampleRate = SR;
globalThis.currentFrame = 0;
let Proc = null;
globalThis.AudioWorkletProcessor = class {{ constructor() {{ this.port = {{ postMessage() {{}}, onmessage: null }}; }} }};
globalThis.registerProcessor = (_n, c) => {{ Proc = c; }};
const {{ WORKLET, clickList }} = await import({str(WEB / 'metronome.js')!r});
new Function(WORKLET)();
const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.4, 2.8, 3.2, 3.6]; // the tempo speeds up after two seconds
const list = clickList({{ beats, bars: [0, 4, 8] }}, false);
const sub = clickList({{ beats: [0, 1, 2], bars: [0] }}, true);
function frames(map, seconds, block) {{
  const p = new Proc();
  p.onmessage = null;
  p.at = new Float64Array(list.at); p.kind = new Uint8Array(list.kind); p.map = map;
  const out = [];
  for (let f = 0; f < seconds * SR; f += block) for (const c of p.clicksIn(f, block)) out.push([c.frame, c.kind]);
  return out;
}}
const base = {{ t0: 1, p0: 0, rate: 1, loopA: 0, loopB: 0 }};
const a = frames(base, 6, 128), b = frames(base, 6, 1000);
const slow = frames({{ ...base, rate: 0.5 }}, 10, 128);
const mid = frames({{ t0: 1, p0: 1.0, rate: 1, loopA: 0, loopB: 0 }}, 6, 128); // starts half way: earlier beats are not clicked
const loop = frames({{ t0: 1, p0: 1.8, rate: 1, loopA: 0, loopB: 2.2 }}, 5, 128);
console.log(JSON.stringify({{
  a: a.map((x) => x[0]), same: JSON.stringify(a) === JSON.stringify(b), kinds: a.map((x) => x[1]),
  slow: slow.map((x) => x[0]), mid: mid.map((x) => x[0]), loop: loop.slice(0, 5).map((x) => x[0]),
  sub: sub.kind,
}}));
""")
    sec = lambda t: round(t * 48000)  # noqa: E731
    assert got["a"] == [sec(1 + t) for t in (0, 0.5, 1.0, 1.5, 2.0, 2.4, 2.8, 3.2, 3.6)]
    assert got["same"]  # the result does not depend on the block size
    assert got["kinds"][0] == 1 and got["kinds"][4] == 1 and got["kinds"][1] == 0  # the bar starts are accented
    assert got["slow"] == [sec(1 + 2 * t) for t in (0, 0.5, 1.0, 1.5, 2.0, 2.4, 2.8, 3.2, 3.6)]  # half speed: twice as late
    assert got["mid"][0] == sec(1) and len(got["mid"]) == 7
    # position 1.8 at audio time 1; the loop ends at 2.2: the beat at 2.0 sounds, then the song carries on from the loop start (0, 0.5 ...)
    assert got["loop"][:3] == [sec(1.2), sec(1.4), sec(1.9)]
    assert got["sub"] == [1, 2, 0, 2, 0]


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


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_the_phone_drives_the_metronome_through_state_and_set_and_only_valid_values_apply():
    got = run(f"""
const mem = {{}};
globalThis.localStorage = {{ getItem: (k) => mem[k] ?? null, setItem: (k, v) => {{ mem[k] = v; }} }};
const {{ createMetronome }} = await import({str(WEB / 'metronome.js')!r});
let changes = 0;
const m = createMetronome({{ ui: false, onChange: () => {{ changes++; }} }});
const before = m.state();
m.set({{ on: true, vol: 5, sound: 'nope', accent: 'yes', sub: true }});
const after = m.state();
m.attach(null);
console.log(JSON.stringify({{ before, after, saved: JSON.parse(mem['prismix.metronome']), changes }}));
""")
    assert got["before"]["on"] is False and got["before"]["ready"] is False
    assert got["after"]["on"] is True and got["after"]["vol"] == 1 and got["after"]["sub"] is True
    assert got["after"]["sound"] == "click" and got["after"]["accent"] is True  # the invalid ones were ignored
    assert got["saved"]["on"] is True


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_one_bar_at_start_and_replay_but_no_count_on_resume():
    got = run(f"""
const {{createMetronome}} = await import({str(WEB / 'metronome.js')!r});
globalThis.cancelAnimationFrame = () => {{}};
const starts = [], clicks = [], wired = new Set();
const param = {{setValueAtTime(){{}}, exponentialRampToValueAtTime(){{}}}};
const ctx = {{currentTime: 0, state: 'running',
  createOscillator: () => ({{frequency:param, connect(){{}}, start(t){{clicks.push(t)}}, stop(){{}}, disconnect(){{}}}}),
  createGain: () => ({{gain:param, connect(to){{wired.add(to)}}}})}};
const player = Object.assign(new EventTarget(), {{ctx, master:'master', out:'out', duration:60, position:0, tempo:1, playing:false,
  async play(opts){{this.playing=true; starts.push(opts?.at ?? null)}}, pause(){{this.playing=false}}, seek(t){{this.position=t}}}});
const m = createMetronome({{ui:false, player}});
for (const pos of [0, 8, 60]) {{
  player.position=pos;
  await m.play();
  m.cancelCountIn(); player.pause();
}}
m.setStructure({{beats:[0,0.5,1,1.5],timeSig:[3,4]}});
player.position=0; player.tempo=1.5;
await m.play(); m.cancelCountIn(); player.pause();
m.set({{countIn:false}});
await m.play(); m.dispose();
console.log(JSON.stringify({{starts, clicks, wired:[...wired]}}));
""")
    assert got["starts"] == [2.15, None, 2.15, 1.15, None]
    assert len(got["clicks"]) == 11
    assert got["clicks"][:4] == pytest.approx([0.15, 0.65, 1.15, 1.65])
    assert got["wired"] == ["out"]  # past the song's volume knob


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_scrubbed_back_to_about_the_start_counts_in_from_where_the_song_begins():
    got = run(f"""
const {{createMetronome}} = await import({str(WEB / 'metronome.js')!r});
globalThis.cancelAnimationFrame = () => {{}};
const param = {{setValueAtTime(){{}}, exponentialRampToValueAtTime(){{}}}};
const ctx = {{currentTime: 0, state: 'running',
  createOscillator: () => ({{frequency:param, connect(){{}}, start(){{}}, stop(){{}}, disconnect(){{}}}}),
  createGain: () => ({{gain:param, connect(){{}}}})}};
const starts = [];
const player = Object.assign(new EventTarget(), {{ctx, out:'out', duration:60, position:0, tempo:1, playing:false, skips:[], loop:null,
  async play(opts){{this.playing=true; starts.push([this.position, opts?.at != null])}}, pause(){{this.playing=false}}, seek(t){{this.position=t}}}});
const m = createMetronome({{ui:false, player}});
const go = async (pos, skips = [], loop = null) => {{ Object.assign(player, {{position:pos, skips, loop}}); await m.play(); m.cancelCountIn(); player.pause(); }};
const opening = [{{s:0, e:12}}];
await go(0.6); await go(3); await go(0, opening); await go(12.4, opening); await go(20, opening); await go(60, opening);
await go(20.3, [], {{a:20, b:30}});
console.log(JSON.stringify(starts));
""")
    assert got == [[0, True], [3, False], [12, True], [12, True], [20, False], [12, True], [20.3, False]]
