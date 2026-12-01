// Lyrics, chord and tab views for the band cloud player. Follows the audio clock: the line, bar or tab bar being
// played is marked and kept in view.
import { fetchJson } from './lib.js';
import {
  DRUM_LANES, chordHue, chordName, drumLane, drumMark, floorIndex, partsOf, prepare, tabSpan,
} from './score.js';

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};

const TAB_BAR_MIN = 11; // rem a tab bar needs before a row takes one more
const KEY = 'band.view';
const remembered = () => { try { return localStorage.getItem(KEY) || 'lyrics'; } catch { return 'lyrics'; } };

/** `load(id, urls)` fetches the three published files; `update(seconds)` marks the current spot. */
export function createView(root, { fileOf }) {
  const stage = root.querySelector('.stage');
  const seg = root.querySelector('.seg');
  const parts = root.querySelector('.parts');
  const state = { data: null, view: remembered(), part: null, token: 0, marks: [], times: [], at: -2, seq: 0 };

  const names = { lyrics: 'Lyrics', chords: 'Chords', tab: 'Tab' };
  const available = () => {
    const d = state.data;
    return !d ? [] : [
      ...(d.lyrics ? ['lyrics'] : []),
      ...(d.structure ? ['chords'] : []),
      ...(d.tab ? ['tab'] : []),
    ];
  };

  function paintSeg() {
    const list = available();
    root.hidden = !list.length;
    if (!list.includes(state.view)) state.view = list[0] || 'lyrics';
    seg.replaceChildren(...list.map((v) => {
      const b = el('button', { type: 'button', role: 'tab', textContent: names[v] });
      b.dataset.view = v;
      b.setAttribute('aria-selected', String(v === state.view));
      return b;
    }));
    seg.hidden = list.length < 2;
    const keys = state.view === 'tab' ? partsOf(state.data.tab) : [];
    parts.replaceChildren(...keys.map((k) => {
      const p = state.data.tab.tracks[k];
      const label = (p.name || k).split('|').at(-1).trim() || k;
      const b = el('button', { type: 'button', className: 'chip part', textContent: label });
      b.dataset.part = k;
      b.setAttribute('aria-pressed', String(k === state.part));
      return b;
    }));
    parts.hidden = keys.length < 2;
  }

  function draw() {
    state.marks = [];
    state.times = [];
    state.at = -2;
    stage.replaceChildren();
    stage.scrollTop = 0;
    const d = state.data;
    if (!d) return;
    if (state.view === 'chords') chords(d); else if (state.view === 'tab') tab(d); else lyrics(d);
  }

  function lyrics(d) {
    const ly = d.lyrics;
    const synced = !!ly.synced;
    const box = el('div', { className: `ly${synced ? '' : ' plain'}` });
    let sec = null;
    ly.lines.forEach((ln) => {
      if (ln.sec && ln.sec !== sec) box.append(el('div', { className: 'sec', textContent: ln.sec }));
      sec = ln.sec || sec;
      const row = el('div', { className: 'ln', textContent: ln.text || '♪' });
      box.append(row);
      if (synced && ln.t != null) { state.marks.push(row); state.times.push(ln.t); }
    });
    stage.append(box);
  }

  const pill = (c, d) => {
    const p = el('span', { className: 'chord', textContent: chordName(c, d.flats) });
    p.style.setProperty('--h', chordHue(c));
    return p;
  };

  function chords(d) {
    const { bars } = d.structure;
    const first = bars[0] > 0 ? 0 : 1;
    const cs = d.chords;
    const endOf = (i) => (cs[i + 1] ? Math.min(cs[i].b + cs[i].d, cs[i + 1].b) : cs[i].b + cs[i].d);
    const secs = new Map();
    (d.lyrics?.lines || []).forEach((ln) => { if (ln.sec && d.lyrics.synced) secs.set(ln.t, ln.sec); });
    const secAt = (j) => {
      for (const [t, name] of secs) if (t >= d.barT[j] - 0.3 && t < (d.barT[j + 1] ?? Infinity) - 0.3) return name;
      return '';
    };
    const chart = el('div', { className: 'chart' });
    bars.forEach((b0, j) => {
      const b1 = bars[j + 1] ?? b0 + d.bpb;
      const cell = el('div', { className: 'bar' }, el('span', { className: 'n', textContent: String(j + first) }));
      const tag = secAt(j);
      if (tag) cell.append(el('span', { className: 'sec-tag', textContent: tag }));
      cs.forEach((c, i) => {
        const s = Math.max(c.b, b0), e = Math.min(endOf(i), b1);
        if (e - s < 0.2) return;
        const slot = el('div', { className: 'seg-c' });
        slot.style.setProperty('--w', String(e - s));
        slot.style.setProperty('--h', chordHue(c));
        slot.append(c.b >= b0 - 0.01 ? pill(c, d) : el('span', { className: 'tie' }));
        cell.append(slot);
      });
      chart.append(cell);
      state.marks.push(cell);
      state.times.push(d.barT[j]);
    });
    stage.append(chart);
  }

  function tab(d) {
    const t = d.tab, st = d.structure, part = t.tracks[state.part];
    if (!part) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const cols = Math.max(1, Math.floor(stage.clientWidth / (TAB_BAR_MIN * rem)));
    const { of, from, to } = tabSpan(t, part, st.bars.length);
    const drums = part.kind === 'drums';
    const strings = drums ? DRUM_LANES : part.tuning.length;
    const box = el('div', { className: 'tab', style: `--strings:${strings}` });
    box.append(el('p', { className: 'tab-src', textContent: `${(part.name || state.part).split('|').at(-1).trim()} · original key` }));
    let row = null;
    for (let j = from; j <= to; j++) {
      if (!row || (j - from) % cols === 0) {
        row = el('div', { className: 'trow', style: `--cols:${cols}` });
        box.append(row);
      }
      const tb = of.has(j) ? part.bars[of.get(j)] : null;
      const cell = el('div', { className: `bar tb${tb ? '' : ' blank'}` });
      cell.append(el('span', { className: 'n', textContent: String(j + (st.bars[0] > 0 ? 0 : 1)) }));
      if (tb?.mark) cell.append(el('span', { className: 'sec-tag', textContent: tb.mark }));
      const stf = el('div', { className: 'stf' });
      for (const [pos, , frets] of tb?.n || []) {
        for (const [s, f] of frets) {
          const lane = drums ? drumLane(f) : s;
          const n = el('span', { className: drums ? `f dr${lane ? '' : ' hat'}` : 'f', textContent: drums ? drumMark(f) : String(f) });
          n.style.left = `${pos * 100}%`;
          n.style.top = `calc(${lane} * var(--row))`;
          stf.append(n);
        }
      }
      cell.append(stf);
      row.append(cell);
      state.marks.push(cell);
      state.times.push(d.barT[j]);
    }
    stage.append(box);
  }

  function repaint() {
    paintSeg();
    draw();
  }

  seg.addEventListener('click', (e) => {
    const v = e.target.closest('button')?.dataset.view;
    if (!v || v === state.view) return;
    state.view = v;
    try { localStorage.setItem(KEY, v); } catch { /* the choice is a convenience */ }
    repaint();
  });
  parts.addEventListener('click', (e) => {
    const k = e.target.closest('button')?.dataset.part;
    if (!k || k === state.part) return;
    state.part = k;
    repaint();
  });

  return {
    clear() {
      state.seq++;
      state.data = null;
      root.hidden = true;
      stage.replaceChildren();
    },
    /** Fetch the song's published structure, lyrics and tab (whichever exist) and show them. */
    async load(id, manifest) {
      const seq = ++state.seq;
      state.data = null;
      root.hidden = true;
      const files = new Map((manifest?.files || []).map((f) => [f.path, f]));
      const get = (path) => (files.has(path)
        ? fetchJson(fileOf(id, path, files.get(path).sha256)).catch(() => null)
        : Promise.resolve(null));
      const [structure, lyrics, tabData] = await Promise.all([get('structure.json'), get('lyrics.json'), get('tab.json')]);
      if (seq !== state.seq) return;
      state.data = prepare({ structure, lyrics, tab: tabData });
      if (state.data.tab) {
        const keys = partsOf(state.data.tab);
        if (!state.data.tab.tracks[state.part]) state.part = keys[0] || null;
      }
      repaint();
    },
    /** Mark the line or bar playing at `t` seconds and bring it into view. */
    update(t) {
      if (!state.data || !state.times.length || root.hidden) return;
      const i = floorIndex(state.times, t + 0.05);
      if (i === state.at) return;
      state.at = i;
      state.marks.forEach((n, k) => {
        n.classList.toggle('now', k === i);
        n.classList.toggle('past', k < i);
      });
      const node = state.marks[i];
      if (!node) return;
      const box = stage.getBoundingClientRect(), r = node.getBoundingClientRect();
      if (r.top < box.top + 8 || r.bottom > box.bottom - 8) stage.scrollTo({ top: stage.scrollTop + r.top - box.top - box.height * 0.3, behavior: 'smooth' });
    },
  };
}
