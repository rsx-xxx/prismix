// Chord fingerings shared by the computer and the phone: the diagram, the shapes a player has chosen (remembered), and the
// picker that offers the alternatives for one chord.
import { rankedVoicings, shapeChoiceKey, voicingId } from './theory.js';

const SVGNS = 'http://www.w3.org/2000/svg';

// ── settings that must outlive the window ──
// The desktop window is served from a new local port on every start, so the browser forgets its storage. The app's own server
// keeps what the player chose; a phone talking to a computer keeps it in the page (and in the app, see remote.js).
const LOCAL = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
let loaded = null;
/** What this computer remembers for its own window (empty anywhere else, and when the server does not answer). */
export function serverPrefs() {
  if (!LOCAL) return Promise.resolve({});
  loaded ||= fetch('/api/client/prefs', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return loaded;
}
export async function saveServerPrefs(patch) {
  if (!LOCAL) return;
  Object.assign(await serverPrefs(), patch);
  fetch('/api/client/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).catch(() => {});
}
export const hasServerPrefs = LOCAL;

/**
 * The fingering a player picked for each chord, by `shapeChoiceKey`. `read`/`write` are where this page keeps them;
 * with `remote` they also go to the computer's own store, which survives a restart.
 */
export function createChoices({ read, write, remote = false, onChange = () => {} }) {
  let map = {};
  try { map = read() || {}; } catch { /* nothing saved yet */ }
  if (remote) {
    serverPrefs().then((p) => {
      if (!p.fingerings || typeof p.fingerings !== 'object') return;
      map = { ...map, ...p.fingerings };
      try { write(map); } catch { /* storage blocked */ }
      onChange();
    });
  }
  return {
    get: (key) => map[key] || null,
    set(key, id) {
      if (id) map[key] = id; else delete map[key];
      try { write(map); } catch { /* storage blocked: lasts this session */ }
      if (remote) saveServerPrefs({ fingerings: map });
      onChange();
    },
  };
}

// ── drawing ──
/** One guitar chord as an SVG: nut or fret number, strings, barre, and the finger on every note. */
export function guitarDiagram({ frets, base, fingers, barre }, width = 64) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 56 74');
  svg.setAttribute('width', String(width));
  const add = (tag, attrs) => {
    const n = document.createElementNS(SVGNS, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    svg.append(n);
    return n;
  };
  const X = (s) => 8 + s * 8, Y = (f) => 14 + f * 12;
  for (let f = 0; f <= 4; f++) add('line', { x1: X(0), x2: X(5), y1: Y(f), y2: Y(f), stroke: 'currentColor', 'stroke-width': f === 0 && base === 1 ? 3 : 1, opacity: f === 0 && base === 1 ? 1 : 0.5 });
  for (let s = 0; s < 6; s++) add('line', { x1: X(s), x2: X(s), y1: Y(0), y2: Y(4), stroke: 'currentColor', 'stroke-width': 1, opacity: 0.5 });
  if (barre) {
    const y = Y(barre.fret - base + 1) - 6;
    add('rect', { x: X(barre.from) - 3.6, y: y - 3.6, width: X(barre.to) - X(barre.from) + 7.2, height: 7.2, rx: 3.6, fill: 'currentColor' });
  }
  frets.forEach((f, s) => {
    if (f < 0) { const t = add('text', { x: X(s), y: 9, 'text-anchor': 'middle', 'font-size': 9, fill: 'currentColor', opacity: 0.6 }); t.textContent = '×'; }
    else if (f === 0) add('circle', { cx: X(s), cy: 6, r: 2.4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1 });
    else {
      const cy = Y(f - base + 1) - 6;
      if (!(barre && f === barre.fret)) add('circle', { cx: X(s), cy, r: 3.8, fill: 'currentColor' });
      const t = add('text', { x: X(s), y: cy + 2.6, 'text-anchor': 'middle', 'font-size': 7, 'font-weight': 700, class: 'finger' });
      t.textContent = String(fingers[s]);
    }
  });
  if (base > 1) { const t = add('text', { x: 0, y: Y(1) - 2, 'font-size': 8, fill: 'currentColor', opacity: 0.7 }); t.textContent = String(base); }
  return svg;
}

/** A two-octave keyboard (C4 to B5) with the chord's keys lit and the finger on each. */
export function pianoDiagram({ rh, fingers, inv }) {
  const first = 60, last = 83; // C4 .. B5
  const W = 10, KH = 44, BH = 27, BW = 6.4, PAD = 9;
  const whites = [];
  for (let m = first; m <= last; m++) if ([0, 2, 4, 5, 7, 9, 11].includes(m % 12)) whites.push(m);
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${whites.length * W} ${KH + PAD}`);
  svg.setAttribute('class', 'piano');
  svg.setAttribute('role', 'img');
  const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const lit = new Map(rh.map((m, i) => [m, { f: fingers[i], hand: 'rh' }]));
  const label = [...lit.entries()].sort((a, b) => a[0] - b[0]).map(([m, { f }]) => `${NAMES[m % 12]} ${f}`).join(', ');
  svg.append(Object.assign(document.createElementNS(SVGNS, 'title'), { textContent: `${label}${inv ? ` · inversion ${inv}` : ''}` }));
  svg.setAttribute('aria-label', label);
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(SVGNS, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    if (text != null) n.textContent = text;
    svg.append(n);
    return n;
  };
  const dot = (x, y, m) => {
    const hit = lit.get(m);
    if (!hit) return;
    add('circle', { cx: x, cy: y, r: 3.6, class: `pk-dot ${hit.hand}` });
    add('text', { x, y: y + 2.5, 'text-anchor': 'middle', 'font-size': 6.6, 'font-weight': 700, class: 'pk-num' }, String(hit.f));
  };
  whites.forEach((m, i) => {
    const hit = lit.get(m);
    add('rect', { x: i * W + 0.5, y: 0.5, width: W - 1, height: KH - 1, rx: 1.4, class: `pk-w${hit ? ` on ${hit.hand}` : ''}` });
    if (m % 12 === 0) add('text', { x: i * W + W / 2, y: KH + 7, 'text-anchor': 'middle', 'font-size': 5.6, class: 'pk-c' }, `C${m / 12 - 1}`);
  });
  whites.forEach((m, i) => {
    if ([0, 2, 5, 7, 9].includes(m % 12) && m + 1 <= last) {
      const hit = lit.get(m + 1);
      add('rect', { x: (i + 1) * W - BW / 2, y: 0.5, width: BW, height: BH, rx: 1.2, class: `pk-b${hit ? ` on ${hit.hand}` : ''}` });
    }
  });
  // finger numbers go last so a black key never covers one
  whites.forEach((m, i) => { if (lit.has(m)) dot(i * W + W / 2, KH - 7, m); });
  whites.forEach((m, i) => { if ([0, 2, 5, 7, 9].includes(m % 12) && lit.has(m + 1)) dot((i + 1) * W, BH - 7, m + 1); });
  return svg;
}

// ── the picker ──
let dlg = null;
/**
 * Offers the ways to play one chord, the most convenient first, and remembers the one tapped. `chord` is the chord as shown
 * (root and quality), `semitones` how far its shape sits from it, `open` the tuning. `onChange` runs after a pick or a reset.
 */
export function pickFingering({ chord, label, semitones, open, easy = false, choices, onChange = () => {} }) {
  const list = rankedVoicings(chord, semitones, { easy, open }).slice(0, 9);
  if (!list.length) return;
  const key = shapeChoiceKey(chord, semitones, open);
  const chosen = choices.get(key);
  const current = list.find((v) => voicingId(v) === chosen) || list[0];
  dlg?.remove();
  dlg = document.createElement('dialog');
  dlg.className = 'fg-pick';
  const head = document.createElement('div');
  head.className = 'fg-pick-head';
  const title = Object.assign(document.createElement('b'), { textContent: `${label}: choose how to play it` });
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'fg-pick-x', textContent: '×', title: 'Close', ariaLabel: 'Close' });
  close.onclick = () => dlg.close();
  head.append(title, close);
  const grid = document.createElement('div');
  grid.className = 'fg-pick-grid';
  list.forEach((v, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `fg-opt${v === current ? ' on' : ''}`;
    b.setAttribute('aria-pressed', String(v === current));
    const tag = Object.assign(document.createElement('small'), { textContent: i === 0 ? 'Suggested' : v.barre ? 'Barre' : '' });
    b.append(guitarDiagram(v, 64), tag);
    b.onclick = () => { choices.set(key, voicingId(v)); dlg.close(); onChange(); };
    grid.append(b);
  });
  const foot = document.createElement('div');
  foot.className = 'fg-pick-foot';
  const note = Object.assign(document.createElement('span'), { textContent: chosen ? 'Your choice is remembered for every song.' : 'Tap one to use it from now on.' });
  foot.append(note);
  if (chosen) {
    const reset = Object.assign(document.createElement('button'), { type: 'button', className: 'fg-pick-reset', textContent: 'Use the suggested one' });
    reset.onclick = () => { choices.set(key, null); dlg.close(); onChange(); };
    foot.append(reset);
  }
  dlg.append(head, grid, foot);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { dlg?.remove(); dlg = null; });
  document.body.append(dlg);
  dlg.showModal();
}
