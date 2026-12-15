// A metronome that clicks on the song's own beats, not on a fixed tempo: the beats and bars the analysis found carry every tempo drift,
// the downbeat of each bar is accented, and the clicks are scheduled on the same audio clock the stems play on, so they stay sample-locked
// through tempo changes, key changes, seeks and loops. A small look-ahead scheduler (driven by a worker timer, which a hidden tab does not throttle)
// places each click a fraction of a second before it sounds, with an oscillator envelope: no samples, no latency of its own.

const LOOK = 0.14; // seconds ahead that clicks are placed
const TICK_MS = 25;
const KEY = 'prismix.metronome';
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

/**
 * Clicks that fall in the song-time span [a, b): [{ sec, accent, sub }] from the analysis' beats and bar starts.
 * `sub` adds a softer click halfway between two beats.
 */
export function beatsIn(structure, a, b, sub = false) {
  const beats = structure?.beats || [];
  if (!beats.length || b <= a) return [];
  const bars = new Set(structure.bars || []);
  let lo = 0, hi = beats.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (beats[mid] < a) lo = mid + 1; else hi = mid; }
  const out = [];
  for (let i = Math.max(0, lo - 1); i < beats.length && beats[i] < b; i++) {
    if (beats[i] >= a) out.push({ sec: beats[i], accent: bars.has(i), sub: false });
    if (sub && i + 1 < beats.length) {
      const mid = (beats[i] + beats[i + 1]) / 2;
      if (mid >= a && mid < b) out.push({ sec: mid, accent: false, sub: true });
    }
  }
  return out;
}

/**
 * What to sound now: the clicks between the song position `from` and `to` (song seconds) with the delay in seconds from `now` at which each
 * is heard, given the speed the song plays at and an optional loop that carries on from its start.
 */
export function plan(structure, { from, to, speed, loop = null, sub = false }) {
  const out = [];
  const at = (sec, wrapped) => (wrapped ? loop.b - from + (sec - loop.a) : sec - from) / speed;
  if (loop && from < loop.b) {
    for (const c of beatsIn(structure, from, Math.min(to, loop.b), sub)) out.push({ ...c, dt: at(c.sec, false) });
    if (to > loop.b) for (const c of beatsIn(structure, loop.a, loop.a + (to - loop.b), sub)) out.push({ ...c, dt: at(c.sec, true) });
    return out;
  }
  return beatsIn(structure, from, to, sub).map((c) => ({ ...c, dt: at(c.sec, false) }));
}

export function createMetronome({ player, $ }) {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const st = { on: !!saved.on, vol: Number.isFinite(saved.vol) ? saved.vol : 0.6, sound: SOUNDS[saved.sound] ? saved.sound : 'click', accent: saved.accent !== false, sub: !!saved.sub };
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* storage blocked */ } };
  let structure = null;
  let horizon = null; // song time up to which clicks are already placed
  let pending = []; // placed clicks that have not sounded yet: { osc, t }
  let out = null; // gain between the clicks and the player's master volume
  let outCtx = null;
  let timer = null;
  let flashes = [];
  let raf = 0;

  const btn = $('metro-btn');

  function gainNode() {
    const ctx = player.ctx;
    if (!ctx) return null;
    if (out && outCtx === ctx) return out;
    outCtx = ctx;
    out = ctx.createGain();
    out.connect(player.master || ctx.destination);
    return out;
  }
  const level = () => st.vol * st.vol; // perceptual taper

  function click(t, c) {
    const g = gainNode();
    if (!g) return;
    const ctx = player.ctx, s = SOUNDS[st.sound];
    const strong = c.accent && st.accent;
    const osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = s.type;
    osc.frequency.value = strong ? s.hi : s.lo;
    const peak = (c.sub ? 0.35 : strong ? 1 : 0.7) * level();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(Math.max(peak, 0.0002), t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + s.decay * (strong ? 1.3 : 1));
    osc.connect(env).connect(g);
    osc.start(t);
    osc.stop(t + s.decay * 2 + 0.02);
    const rec = { osc, t };
    pending.push(rec);
    osc.onended = () => { pending = pending.filter((p) => p !== rec); try { env.disconnect(); } catch { /* gone */ } };
    flashes.push({ t, strong });
  }

  function cancel() {
    const now = player.ctx?.currentTime ?? 0;
    for (const p of pending) if (p.t > now) { try { p.osc.stop(); p.osc.disconnect(); } catch { /* already over */ } }
    pending = pending.filter((p) => p.t <= now);
    flashes = flashes.filter((f) => f.t <= now);
    horizon = null;
  }

  function tick() {
    const ctx = player.ctx;
    if (!st.on || !structure || !ctx || !player.playing) return;
    const now = ctx.currentTime;
    const pos = player.heardPosition(now);
    const speed = Math.max(0.1, player.speed || 1);
    const loop = player.loop;
    if (horizon == null || horizon < pos - 0.05 || horizon > pos + 2 * LOOK * speed + 0.05) horizon = pos; // fell behind, or the song jumped
    const to = pos + LOOK * speed;
    if (to <= horizon) return;
    for (const c of plan(structure, { from: horizon, to, speed, loop, sub: st.sub })) {
      const t = now + c.dt;
      if (t >= now - 0.003) click(Math.max(t, now), c);
    }
    horizon = loop && to > loop.b ? loop.a + (to - loop.b) : to;
  }

  function startTimer() {
    if (timer) return;
    try {
      const src = `let id=0;onmessage=(e)=>{clearInterval(id);if(e.data)id=setInterval(()=>postMessage(0),e.data)}`;
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = tick;
      w.postMessage(TICK_MS);
      timer = { stop: () => { w.postMessage(0); w.terminate(); } };
    } catch {
      const id = setInterval(tick, TICK_MS);
      timer = { stop: () => clearInterval(id) };
    }
    tick();
    flash();
  }
  function stopTimer() { timer?.stop(); timer = null; cancel(); cancelAnimationFrame(raf); }

  // the button blinks with the beat the speakers are playing: the click's audio time plus the output delay
  function flash() {
    cancelAnimationFrame(raf);
    const loop = () => {
      const ctx = player.ctx;
      if (ctx && timer) {
        const heard = ctx.currentTime - player.outLatency;
        while (flashes.length && flashes[0].t <= heard) {
          const f = flashes.shift();
          if (heard - f.t < 0.12) { btn.classList.remove('tick', 'tick-strong'); void btn.offsetWidth; btn.classList.add(f.strong ? 'tick-strong' : 'tick'); }
        }
        raf = requestAnimationFrame(loop);
      }
    };
    raf = requestAnimationFrame(loop);
  }

  function sync() {
    const run = st.on && !!structure && player.playing;
    if (run) startTimer(); else stopTimer();
    paint();
  }

  function paint() {
    const ready = !!structure?.beats?.length;
    btn.disabled = !ready;
    btn.setAttribute('aria-pressed', String(st.on && ready));
    btn.title = ready ? 'Metronome: clicks on the song\'s own beats' : 'Metronome: analyse the song first';
    $('metro-on').setAttribute('aria-pressed', String(st.on));
    $('metro-on').textContent = st.on ? 'On' : 'Off';
    $('metro-vol').value = String(Math.round(st.vol * 100));
    $('metro-sound').value = st.sound;
    $('metro-accent').checked = st.accent;
    $('metro-sub').checked = st.sub;
    const bpm = structure?.bpm ? Math.round(structure.bpm * player.tempo) : 0;
    $('metro-info').textContent = ready ? `${bpm} BPM · ${structure.timeSig?.[0] || 4}/${structure.timeSig?.[1] || 4} · follows the song, its tempo changes and your speed` : 'Open an analysed song to use it.';
  }

  const change = (patch) => { Object.assign(st, patch); store(); if ('sound' in patch || 'accent' in patch || 'sub' in patch) cancel(); sync(); };
  btn.addEventListener('click', () => change({ on: !st.on }));
  $('metro-on').addEventListener('click', () => change({ on: !st.on }));
  $('metro-vol').addEventListener('input', (e) => { st.vol = Number(e.target.value) / 100; store(); });
  $('metro-sound').addEventListener('change', (e) => change({ sound: e.target.value }));
  $('metro-accent').addEventListener('change', (e) => change({ accent: e.target.checked }));
  $('metro-sub').addEventListener('change', (e) => change({ sub: e.target.checked }));

  for (const ev of ['seek', 'tune', 'loop', 'rate']) player.addEventListener(ev, () => { if (timer) { cancel(); tick(); } paint(); });
  player.addEventListener('state', sync);
  document.addEventListener('visibilitychange', () => { if (timer && !document.hidden) { cancel(); tick(); } });

  return {
    setStructure(s) { structure = s?.beats?.length ? { ...s, beats: smoothBeats(s.beats) } : null; cancel(); sync(); },
    dispose() { stopTimer(); out = null; outCtx = null; },
  };
}
