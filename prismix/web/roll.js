// A piano roll for the parts the fret editor cannot show: keys and other pitched instruments (a recorded take included).
// Click an empty cell to add a note, click a note to remove it; Ctrl/⌘+Z undoes. The part's bars are changed in place and
// `onChange` is told, so the tab view saves them like any other edit.

const SLOT = 14; // px per sixteenth
const ROW = 12; // px per semitone
const GRID = 16; // slots per whole note
const LOW = 24, HIGH = 108; // C1..C8
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);

export const pitchOf = (tuning, s, f) => tuning[s] + f;
/** The "string" and fret that hold a pitch: the highest string base that is not above it (keys have three, an octave stack apart). */
export function stringFret(tuning, pitch) {
  let s = -1;
  tuning.forEach((base, k) => { if (base <= pitch && (s < 0 || base > tuning[s])) s = k; });
  return s < 0 || pitch - tuning[s] > 36 ? null : [s, pitch - tuning[s]];
}

export function openRoll({ part, title, onChange }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'roll-dlg';
  dlg.innerHTML = `<div class="pl-head"><h3></h3><button class="icon-btn" type="button" data-x aria-label="Close">×</button></div>
    <div class="roll-bar"><label>Note length <select data-len><option value="1">1/16</option><option value="2" selected>1/8</option><option value="4">1/4</option><option value="8">1/2</option></select></label>
    <button class="btn small ghost" type="button" data-undo>Undo</button><span class="muted" data-info></span></div>
    <div class="roll-scroll"><canvas class="roll"></canvas></div>`;
  document.body.append(dlg);
  dlg.querySelector('h3').textContent = title;
  const cv = dlg.querySelector('canvas'), g = cv.getContext('2d');
  const infoEl = dlg.querySelector('[data-info]');
  const lenEl = dlg.querySelector('[data-len]');
  const hist = [];
  const slotsOf = (b) => Math.max(1, Math.round(b.len * GRID));
  const offsets = [];
  const layout = () => { let x = 0; offsets.length = 0; for (const b of part.bars) { offsets.push(x); x += slotsOf(b) * SLOT; } return x; };
  let audio = null;
  const beep = (pitch) => {
    try {
      audio ??= new AudioContext();
      const o = audio.createOscillator(), v = audio.createGain();
      o.type = 'triangle';
      o.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
      v.gain.setValueAtTime(0.18, audio.currentTime);
      v.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
      o.connect(v).connect(audio.destination);
      o.start();
      o.stop(audio.currentTime + 0.36);
    } catch { /* no sound is fine */ }
  };

  function draw() {
    const w = layout(), h = (HIGH - LOW + 1) * ROW;
    const dpr = devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(dlg);
    const ink = css.getPropertyValue('--ink').trim() || '#222', line = css.getPropertyValue('--line').trim() || '#8884', accent = css.getPropertyValue('--accent').trim() || '#4a7';
    g.clearRect(0, 0, w, h);
    for (let p = LOW; p <= HIGH; p++) {
      const y = (HIGH - p) * ROW;
      g.fillStyle = BLACK.has(p % 12) ? 'rgba(128,128,128,.10)' : 'rgba(128,128,128,.03)';
      g.fillRect(0, y, w, ROW);
      if (p % 12 === 0) { g.fillStyle = line; g.fillRect(0, y + ROW - 1, w, 1); g.fillStyle = ink; g.font = '9px sans-serif'; g.fillText(`C${p / 12 - 1}`, 3, y + ROW - 2); }
    }
    part.bars.forEach((b, i) => {
      const x0 = offsets[i], n = slotsOf(b);
      for (let k = 0; k <= n; k++) { g.fillStyle = k === 0 || k === n ? ink : k % 4 === 0 ? line : 'rgba(128,128,128,.12)'; g.fillRect(x0 + k * SLOT, 0, 1, h); }
      g.fillStyle = ink; g.font = '10px sans-serif'; g.fillText(String(i + 1), x0 + 3, 10);
      for (const beat of b.n) {
        const x = x0 + Math.round(beat[0] * n) * SLOT, wd = Math.max(1, Math.round(beat[1] * n)) * SLOT - 1;
        for (const [s, f] of beat[2]) { g.fillStyle = accent; g.fillRect(x, (HIGH - pitchOf(part.tuning, s, f)) * ROW + 1, wd, ROW - 2); }
      }
    });
  }

  const at = (e) => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let i = offsets.findLastIndex((o) => o <= x);
    i = Math.max(0, i);
    const n = slotsOf(part.bars[i]);
    return { i, slot: Math.min(n - 1, Math.max(0, Math.floor((x - offsets[i]) / SLOT))), pitch: HIGH - Math.floor(y / ROW), n };
  };
  const remember = () => { hist.push(JSON.stringify(part.bars)); if (hist.length > 100) hist.shift(); };
  const changed = () => { draw(); onChange(); };

  cv.addEventListener('pointermove', (e) => { const p = at(e); infoEl.textContent = `Bar ${p.i + 1} · ${NAMES[p.pitch % 12]}${Math.floor(p.pitch / 12) - 1}`; });
  cv.addEventListener('click', (e) => {
    const { i, slot, pitch, n } = at(e);
    const bar = part.bars[i];
    const hit = bar.n.findIndex((b) => b[2].some(([s, f]) => pitchOf(part.tuning, s, f) === pitch) && slot >= Math.round(b[0] * n) && slot < Math.round(b[0] * n) + Math.max(1, Math.round(b[1] * n)));
    remember();
    if (hit >= 0) {
      const b = bar.n[hit];
      b[2] = b[2].filter(([s, f]) => pitchOf(part.tuning, s, f) !== pitch);
      if (!b[2].length) bar.n.splice(hit, 1);
    } else {
      const sf = stringFret(part.tuning, pitch);
      if (!sf) { hist.pop(); return; }
      const len = Math.min(Number(lenEl.value), n - slot);
      const pos = slot / n;
      const same = bar.n.find((b) => Math.abs(b[0] - pos) < 1e-6);
      if (same) same[2].push(sf);
      else { bar.n.push([pos, len / n, [sf]]); bar.n.sort((a, b) => a[0] - b[0]); }
      beep(pitch);
    }
    changed();
  });
  const undo = () => { const h = hist.pop(); if (h) { part.bars = JSON.parse(h); changed(); } };
  dlg.querySelector('[data-undo]').addEventListener('click', undo);
  dlg.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); } });
  dlg.querySelector('[data-x]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => { audio?.close().catch(() => {}); dlg.remove(); });
  dlg.showModal();
  draw();
  const pitches = part.bars.flatMap((b) => b.n.flatMap((n) => n[2].map(([s, f]) => pitchOf(part.tuning, s, f)))).sort((a, b) => a - b);
  const mid = pitches.length ? pitches[pitches.length >> 1] : 60;
  const box = dlg.querySelector('.roll-scroll');
  box.scrollTop = (HIGH - mid) * ROW - box.clientHeight / 2;
  return dlg;
}
