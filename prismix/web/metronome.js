// A metronome that clicks on the song's own beats, not on a fixed tempo: the beats and bars the analysis found carry every tempo drift,
// the downbeat of each bar is accented, and it stays locked to the stems through speed and key changes, seeks and loops.
// The clicks are made on the audio thread, in an AudioWorklet: it is told where the song is heard (the player's anchor: song position
// and audio time, speed, loop) and places each click on the exact sample the beat falls on. Nothing on the page's main thread (drawing,
// scrolling, a busy tab) can make a click late, bunch two together or skip one, which a timer-scheduled metronome cannot promise.

import { songStart } from './skips.js';

const KEY = 'prismix.metronome';
const AT_START = 1; // seconds into the song that still count as its start
const SOUNDS = {
  click: { type: 'square', hi: 2400, lo: 1600, decay: 0.028 },
  wood: { type: 'sine', hi: 1320, lo: 880, decay: 0.06 },
  beep: { type: 'sine', hi: 1175, lo: 880, decay: 0.09 },
};

/**
 * The beat tracker reports where each beat was heard, give or take a few tens of milliseconds, which makes a click track that follows it
 * sound uneven. Every beat is moved to a straight line fitted through its neighbours (seven beats around it): a steady grid that still
 * carries a tempo drift or a gradual change, and sits on the song, not on the tracker's noise.
 */
export function smoothBeats(beats, reach = 4) {
  const n = beats.length;
  if (n < 4) return beats.slice();
  // A sudden tempo change (a clear step in the beat spacing that holds on both sides) ends one stretch and starts the next: a line fitted
  // across it would round the corner off and put the clicks late.
  const d = beats.slice(1).map((t, i) => t - beats[i]);
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const steady = (a, m) => a.every((x) => Math.abs(x - m) / m < 0.14);
  const starts = [0];
  for (let k = 4; k + 4 <= d.length; k++) {
    const left = d.slice(k - 4, k), right = d.slice(k, k + 4), ml = med(left), mr = med(right);
    if (Math.abs(mr - ml) / ml > 0.1 && steady(left, ml) && steady(right, mr) && (!starts.length || k - starts.at(-1) >= 4)) starts.push(k);
  }
  const seg = (i) => { let a = 0; for (const s of starts) if (s <= i) a = s; const e = starts.find((s) => s > i); return [a, e == null ? n - 1 : e - 1]; };
  return beats.map((_, i) => {
    const [a, e] = seg(i);
    const lo = Math.max(a, i - reach), hi = Math.min(e, i + reach);
    const m = hi - lo + 1;
    if (m < 3) return beats[i];
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let q = lo; q <= hi; q++) { const x = q - i; sx += x; sy += beats[q]; sxx += x * x; sxy += x * beats[q]; }
    const den = m * sxx - sx * sx;
    const fit = den ? (sy - ((m * sxy - sx * sy) / den) * sx) / m : beats[i];
    // never far from where the beat was heard: where the music is irregular (a break, a held note) the line is no better than the tracker
    const limit = Math.min(0.04, 0.08 * (d[Math.min(i, d.length - 1)] || 0.5));
    return beats[i] + Math.max(-limit, Math.min(limit, fit - beats[i]));
  });
}

/** Every click of a song in time order: song seconds and a kind (0 beat, 1 first beat of a bar, 2 half beat), from the analysis' beats and bar starts. */
export function clickList(structure, sub = false) {
  const beats = structure?.beats || [];
  const bars = new Set(structure?.bars || []);
  const at = [], kind = [];
  beats.forEach((t, i) => {
    at.push(t);
    kind.push(bars.has(i) ? 1 : 0);
    if (sub && i + 1 < beats.length) { at.push((t + beats[i + 1]) / 2); kind.push(2); }
  });
  return { at, kind };
}

// The audio-thread half. It is plain text so it can be loaded as a module and also run in tests.
export const WORKLET = `
class MetronomeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.at = new Float64Array(0);
    this.kind = new Uint8Array(0);
    this.map = null; // { t0, p0, rate, loopA, loopB }: song position p0 is heard at audio time t0, moving at rate
    this.cfg = { vol: 0.12, type: 'square', hi: 2400, lo: 1600, decay: 0.028, accent: true };
    this.voices = [];
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.at) { this.at = m.at; this.kind = m.kind; }
      if ('map' in m) this.map = m.map;
      if (m.cfg) this.cfg = { ...this.cfg, ...m.cfg };
    };
  }

  /** Index of the first click at or after song time x. */
  first(x) {
    let lo = 0, hi = this.at.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.at[mid] < x) lo = mid + 1; else hi = mid; }
    return lo;
  }

  /** The clicks whose sample falls in frames [f0, f0 + n): [{ frame, kind }]. */
  clicksIn(f0, n) {
    const m = this.map, out = [];
    if (!m || !this.at.length) return out;
    const sr = sampleRate;
    // song time (not wrapped by the loop) at the ends of this block
    const ua = m.p0 + (f0 / sr - m.t0) * m.rate, ub = m.p0 + ((f0 + n) / sr - m.t0) * m.rate;
    if (ub <= m.p0) return out; // not started yet
    const len = m.loopB > m.loopA ? m.loopB - m.loopA : 0;
    const emit = (lo, hi, shift) => { // clicks of the loop-domain span [lo, hi), heard at unwrapped song time + shift
      for (let i = this.first(lo); i < this.at.length && this.at[i] < hi; i++) {
        const u = this.at[i] + shift;
        if (u < m.p0) continue;
        const frame = Math.round((m.t0 + (u - m.p0) / m.rate) * sr);
        if (frame >= f0 && frame < f0 + n) out.push({ frame, kind: this.kind[i] });
      }
    };
    if (!len || ub <= m.loopB) { emit(ua, ub, 0); return out; }
    if (ua < m.loopB) emit(ua, m.loopB, 0);
    // past the loop end: the song carries on from the loop start, pass after pass
    const from = Math.max(ua, m.loopB);
    const k = Math.floor((from - m.loopA) / len); // which pass
    const lo = m.loopA + (from - m.loopA - k * len), hi = lo + (ub - from);
    emit(lo, Math.min(hi, m.loopB), k * len);
    if (hi > m.loopB) emit(m.loopA, m.loopA + (hi - m.loopB), (k + 1) * len);
    return out;
  }

  process(inputs, outputs) {
    const ch = outputs[0][0];
    if (!ch) return true;
    const n = ch.length;
    for (const c of this.clicksIn(currentFrame, n)) {
      const strong = c.kind === 1 && this.cfg.accent;
      this.voices.push({
        at: c.frame - currentFrame, phase: 0, freq: strong ? this.cfg.hi : this.cfg.lo,
        amp: (c.kind === 2 ? 0.35 : strong ? 1 : 0.7) * this.cfg.vol, k: Math.exp(-1 / (this.cfg.decay * (strong ? 1.3 : 1) * sampleRate / 4.6)),
      });
      this.port.postMessage({ frame: c.frame, strong });
    }
    const square = this.cfg.type === 'square';
    this.voices = this.voices.filter((v) => {
      for (let i = Math.max(0, v.at); i < n; i++) {
        const s = Math.sin(v.phase);
        ch[i] += v.amp * (square ? (s > 0 ? 0.6 : -0.6) : s);
        v.phase += (2 * Math.PI * v.freq) / sampleRate;
        v.amp *= v.k;
      }
      v.at -= n;
      return v.amp > 0.0005;
    });
    for (let i = 0; i < n; i++) ch[i] = Math.tanh(ch[i]); // loud settings round off instead of clipping
    return true;
  }
}
registerProcessor('prismix-metronome', MetronomeProcessor);
`;

/**
 * `ui: false` leaves the page's own controls to the caller (the phone page has its own, and in "Room only" they drive the host's metronome):
 * the caller reads `state()`, changes it with `set()`, hears about it in `onChange`, and blinks with `onBeat(strong)`.
 * `attach(player)` points it at another player (the phone makes a new one for every song).
 */
export function createMetronome({ player: first = null, $, ui = true, onChange, onBeat }) {
  let player = first;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const st = { on: !!saved.on, vol: Number.isFinite(saved.vol) ? saved.vol : 0.35, sound: SOUNDS[saved.sound] ? saved.sound : 'click', accent: saved.accent !== false, sub: !!saved.sub, countIn: saved.countInAtStart !== false };
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...st, countInAtStart: st.countIn })); } catch { /* storage blocked */ } };
  let structure = null;
  let node = null; // the worklet node of the current audio context
  let nodeCtx = null;
  let loading = null;
  let flashes = [];
  let raf = 0;
  let url = null;
  let countNodes = [];
  let countTimers = [];
  let counting = false;
  let countGrid = null;

  const btn = ui ? $('metro-btn') : null;
  const level = () => st.vol * st.vol * 2.6; // perceptual taper, with headroom: the worklet soft-clips what goes past full scale
  const cfg = () => ({ vol: level(), accent: st.accent, ...SOUNDS[st.sound] });

  /** The worklet node for the player's current audio context (made once per context). */
  async function ensure() {
    const ctx = player?.ctx;
    if (!ctx) return null;
    if (node && nodeCtx === ctx) return node;
    if (loading?.ctx === ctx) return loading.promise;
    const promise = (async () => {
      url ??= URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      if (player.ctx !== ctx) return null; // the song changed while it loaded
      const n = new AudioWorkletNode(ctx, 'prismix-metronome', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      n.connect(player.out || ctx.destination); // past the song's volume: the click has its own
      n.port.onmessage = (e) => { flashes.push({ t: e.data.frame / ctx.sampleRate, strong: e.data.strong }); };
      node?.disconnect();
      node = n;
      nodeCtx = ctx;
      sendList();
      push();
      return n;
    })().finally(() => { loading = null; });
    loading = { ctx, promise };
    return promise;
  }

  function sendList() {
    if (!node || !structure) return;
    const { at, kind } = clickList(structure, st.sub);
    node.port.postMessage({ at: new Float64Array(at), kind: new Uint8Array(kind), cfg: cfg() });
  }

  /** Tells the worklet where the song is heard right now, or that nothing is playing. */
  function push() {
    if (!node || !player) return;
    const c = player.clock;
    const on = st.on && !!structure && c.playing && c.rate > 0;
    node.port.postMessage({ map: on ? { t0: c.t, p0: c.pos, rate: c.rate, loopA: c.loop?.a ?? 0, loopB: c.loop?.b ?? 0 } : null });
  }

  // the button blinks with the beat the speakers are playing: the click's audio time plus the output delay
  function flash() {
    cancelAnimationFrame(raf);
    const loop = () => {
      const ctx = player?.ctx;
      if (!ctx || !st.on) { flashes = []; return; }
      const heard = ctx.currentTime - player.outLatency;
      while (flashes.length && flashes[0].t <= heard) {
        const f = flashes.shift();
        if (heard - f.t < 0.12) {
          if (btn) { btn.classList.remove('tick', 'tick-strong'); void btn.offsetWidth; btn.classList.add(f.strong ? 'tick-strong' : 'tick'); }
          onBeat?.(!!f.strong);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  async function sync() {
    paint();
    if (st.on && structure) {
      try { await ensure(); } catch (e) { console.warn('metronome', e); if (btn) { btn.disabled = true; btn.title = 'Metronome: this browser cannot run it'; } return; }
      flash();
    }
    push();
  }

  // whoever mirrors this state (the band hub, the phone's controls) hears only about real changes, not every player event
  let sig = '';
  function announce() {
    const next = `${st.on}|${st.vol}|${st.sound}|${st.accent}|${st.sub}|${st.countIn}|${!!structure?.beats?.length}`;
    if (next !== sig) { sig = next; onChange?.(); }
  }

  function paint() {
    const ready = !!structure?.beats?.length;
    announce();
    if (!ui) return;
    btn.disabled = !player?.ctx;
    btn.setAttribute('aria-pressed', String((st.on || st.countIn) && ready));
    btn.title = ready ? 'Metronome: clicks on the song\'s own beats' : 'Metronome: analyse the song first';
    $('metro-on').setAttribute('aria-pressed', String(st.on));
    $('metro-on').textContent = st.on ? 'On' : 'Off';
    $('metro-vol').value = String(Math.round(st.vol * 100));
    $('metro-sound').value = st.sound;
    $('metro-accent').checked = st.accent;
    $('metro-sub').checked = st.sub;
    const ci = $('metro-countin');
    if (ci) ci.checked = st.countIn;
    const bpm = structure?.bpm ? Math.round(structure.bpm * player.tempo) : 0;
    $('metro-info').textContent = ready ? `${bpm} BPM · ${structure.timeSig?.[0] || 4}/${structure.timeSig?.[1] || 4} · follows the song, its tempo changes and your speed` : 'Without a beat grid the count-in uses 4/4 at 120 BPM.';
  }

  const change = (patch) => { Object.assign(st, patch); store(); if ('sub' in patch) sendList(); node?.port.postMessage({ cfg: cfg() }); sync(); };
  if (ui) {
    btn.addEventListener('click', () => change({ on: !st.on }));
    $('metro-on').addEventListener('click', () => change({ on: !st.on }));
    $('metro-vol').addEventListener('input', (e) => { st.vol = Number(e.target.value) / 100; store(); node?.port.postMessage({ cfg: cfg() }); announce(); });
    $('metro-sound').addEventListener('change', (e) => change({ sound: e.target.value }));
    $('metro-accent').addEventListener('change', (e) => change({ accent: e.target.checked }));
    $('metro-sub').addEventListener('change', (e) => change({ sub: e.target.checked }));
    $('metro-countin')?.addEventListener('change', (e) => change({ countIn: e.target.checked }));
  }

  function cancelCountIn() {
    if (!counting && !countNodes.length && !countTimers.length) return;
    counting = false;
    for (const id of countTimers) clearTimeout(id);
    countTimers = [];
    for (const osc of countNodes) { try { osc.stop(); osc.disconnect(); } catch { /* ignore */ } }
    countNodes = [];
    if (ui) {
      const pb = $('play');
      if (pb) { pb.classList.remove('counting'); pb.removeAttribute('data-count'); }
    }
  }

  function beatPeriod() {
    const beats = structure?.beats || [];
    const pos = player?.position || 0;
    let i = beats.findIndex((b) => b >= pos);
    if (i < 0) i = beats.length - 1;
    let dt = i > 0 ? beats[i] - beats[i - 1] : (beats.length > 1 ? beats[1] - beats[0] : (structure?.bpm ? 60 / structure.bpm : 0.5));
    if (!Number.isFinite(dt) || dt <= 0.1 || dt > 2.5) dt = structure?.bpm ? 60 / structure.bpm : 0.5;
    return dt / (player?.tempo || 1);
  }

  async function playWithCountIn(shared = null) {
    if (!player?.ctx || player.playing) return;
    // scrubbing to the start rarely lands on 0:00 exactly: anything within the first second of what is played is the start
    const start = songStart(player.skips);
    const replay = player.position >= player.duration - 0.05 && !player.loop?.a;
    const fromStart = replay || (player.position <= start + AT_START && !player.loop?.a) || player.position <= 0.01;
    if (!shared && (!st.countIn || !fromStart)) { await player.play(); return; }
    if (!shared && Math.abs(player.position - start) > 0.01) player.seek(start);
    cancelCountIn();
    const ctx = player.ctx;
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    if (player.ctx !== ctx || player.playing) return;
    const meter = Number(shared?.beats ?? structure?.timeSig?.[0]);
    const n = Number.isInteger(meter) && meter > 0 && meter <= 32 ? meter : 4;
    const period = shared?.period ?? beatPeriod();
    const dt = Number.isFinite(period) && period > 0 && period <= 10 ? period : 0.5;
    const t0 = shared ? ctx.currentTime + shared.remaining - n * dt : ctx.currentTime + 0.15;
    countGrid = { beats: n, period: dt };
    const snd = SOUNDS[st.sound] || SOUNDS.click;
    const vol = Math.min(0.85, Math.max(0.08, level()));
    counting = true;
    const pb = ui ? $('play') : null;
    for (let k = 0; k < n; k++) {
      const when = t0 + k * dt;
      if (when < ctx.currentTime) continue;
      const strong = k === 0 && st.accent;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = snd.type;
      osc.frequency.setValueAtTime(strong ? snd.hi : snd.lo, when);
      gain.gain.setValueAtTime(vol * (strong ? 1 : 0.6), when);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + snd.decay);
      osc.connect(gain);
      gain.connect(player.out || ctx.destination);
      osc.start(when);
      osc.stop(when + snd.decay + 0.01);
      countNodes.push(osc);
      const delayMs = Math.max(0, (when - ctx.currentTime) * 1000);
      countTimers.push(setTimeout(() => {
        if (!counting) return;
        if (btn) { btn.classList.remove('tick', 'tick-strong'); void btn.offsetWidth; btn.classList.add(strong ? 'tick-strong' : 'tick'); }
        if (pb) { pb.classList.add('counting'); pb.dataset.count = String(k + 1); }
        onBeat?.(strong);
      }, delayMs));
    }
    const endAt = t0 + n * dt;
    countTimers.push(setTimeout(() => {
      counting = false;
      countNodes = [];
      countTimers = [];
      if (pb) { pb.classList.remove('counting'); pb.removeAttribute('data-count'); }
    }, Math.max(0, (endAt - ctx.currentTime) * 1000)));
    try { await player.play({ at: endAt }); }
    finally { if (!player.playing) cancelCountIn(); }
  }

  function toggle() {
    if (!player) return;
    if (counting) { cancelCountIn(); player.pause(); return; }
    if (player.playing) { player.pause(); return; }
    playWithCountIn();
  }

  // every change of where the song is heard (play, pause, seek, speed, key, loop) is sent on, after the player has settled its anchor
  const onPlayer = (e) => {
    if (counting && (e?.type === 'seek' || !player.playing)) cancelCountIn();
    paint();
    if (st.on) ensure().then(push).catch(() => {}); else push();
  };
  const EVENTS = ['state', 'seek', 'tune', 'loop', 'rate'];
  const listen = (p, on) => { if (p) for (const ev of EVENTS) p[on ? 'addEventListener' : 'removeEventListener'](ev, onPlayer); };
  listen(player, true);

  return {
    setStructure(s) { structure = s?.beats?.length ? { ...s, beats: smoothBeats(s.beats) } : null; sendList(); sync(); },
    /** Another player (or none): the click node belongs to the old one's audio context and is dropped. */
    attach(p) {
      if (p === player) return;
      cancelCountIn();
      listen(player, false);
      cancelAnimationFrame(raf);
      node?.disconnect(); node = null; nodeCtx = null; flashes = [];
      player = p;
      listen(player, true);
      sync();
    },
    toggle,
    play: playWithCountIn,
    countGrid: () => counting ? countGrid : null,
    cancelCountIn,
    state: () => ({ ...st, ready: !!structure?.beats?.length }),
    /** Change any of on, vol (0..1), sound, accent, sub, countIn; anything else or out of range is ignored. */
    set(v) {
      const patch = {};
      if (typeof v?.on === 'boolean') patch.on = v.on;
      if (Number.isFinite(v?.vol)) patch.vol = Math.min(1, Math.max(0, v.vol));
      if (SOUNDS[v?.sound]) patch.sound = v.sound;
      if (typeof v?.accent === 'boolean') patch.accent = v.accent;
      if (typeof v?.sub === 'boolean') patch.sub = v.sub;
      if (typeof v?.countIn === 'boolean') patch.countIn = v.countIn;
      if (Object.keys(patch).length) change(patch);
    },
    dispose() { cancelCountIn(); cancelAnimationFrame(raf); listen(player, false); node?.disconnect(); node = null; nodeCtx = null; },
  };
}
