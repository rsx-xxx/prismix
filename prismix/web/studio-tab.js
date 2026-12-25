// Guitar and bass tab, staff notation for keys and other instruments, a drum score for drums (Songsterr or a Soundslice link, matched to the
// recording's bars on the server): bar by bar, with the chord above each bar,
// taking the place of the Chords box beside the lyrics and scrolling in step with them.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
import { cancelGlide, middleIn, offsetIn, scaleOf, lockstep, anchorAt, settle, unaim, holdFor, ROW_LEAD } from './scroll.js';
import { SCORE_KINDS, scoreLayout, paintScore, clefColumn, segmentsOf, movedKey, partFifths } from './studio-staff.js';
import { openRoll } from './roll.js';
import { toAlphaTex, timeline, transposeFrets, pianoPart } from './alphatex.js';
import { createNotation } from './notation.js';
import { nameHue } from './theory.js';
import { audibleKinds, instrumentIcon, partKind } from './instruments.js';
const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BAR_MIN = 11; // rem a bar needs before a row takes one more
const PART_KEY = 'stems:tab-part';
const KINDS = ['vocals', 'guitar', 'bass', 'keys', 'other', 'drums'];
const NEXT = 4; // bars before a drum pattern ends when the one after it appears below

const GRID = 16; // editing slots per whole note
const UNIT = 1.15; // rem a sixteenth note gets on a tab, wide enough for a two-digit fret

// Tab bars are spaced by their notes, not by the clock: every beat gets room for its fret, a longer one a little more.
// Returns the bar's width in units, the x (0..1) of each beat, and a map from the bar's time (0..1) to x for the playhead.
function spread(tb) {
  const n = tb.n;
  if (!n.length) return { units: 4, xs: [], map: [[0, 0], [1, 1]] };
  const lead = 0.9;
  let at = lead;
  const xs = n.map((b, k) => {
    const x = at, to = n[k + 1] ? n[k + 1][0] - b[0] : b[1];
    at += 1 + 0.9 * Math.log2(Math.max(1, to * tb.len * 16));
    return x;
  });
  const units = Math.max(at, 4);
  const fx = xs.map((x) => x / units);
  return { units, xs: fx, map: [[0, 0], ...n.map((b, k) => [b[0], fx[k]]), [1, 1]] };
}
const lerpX = (map, t) => {
  let k = 1;
  while (k < map.length - 1 && map[k][0] <= t) k++;
  const [p0, x0] = map[k - 1], [p1, x1] = map[k];
  return p1 > p0 ? x0 + ((x1 - x0) * (t - p0)) / (p1 - p0) : x1;
};
const kindOf = (k) => k.replace(/\d+$/, '');
const cap = (k) => k[0].toUpperCase() + k.slice(1);

function floorIndex(arr, x) {
  let lo = 0, hi = arr.length - 1, r = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) { r = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return r;
}


export function createTab({ player, chordsIn = () => [], shapeShift = () => 0, soundShift = () => 0 }) {
  const root = $('tabview'), body = $('tab-body'), credit = $('tab-credit'), pick = $('tab-part'), variants = $('tab-variant'), view = $('tab-view'), tools = $('tab-tools');
  let zoom = Number(localStorage.getItem('prismix.tabZoom')) || 1.25;
  const applyZoom = (d = 0) => {
    zoom = Math.min(2.5, Math.max(0.8, Math.round((zoom + d) * 20) / 20));
    body.style.setProperty('--z', String(zoom));
    try { localStorage.setItem('prismix.tabZoom', String(zoom)); } catch { /* ignore */ }
  };
  applyZoom();
  $('tab-zoom-in').addEventListener('click', () => { applyZoom(0.15); rerender(); });
  $('tab-zoom-out').addEventListener('click', () => { applyZoom(-0.15); rerender(); });
  let ro = null;
  let cur = null; // { id, tab, st, secs: bar start seconds, cells: [], row: -1 }
  let part = null;
  let lastId = null; // the song the tab view was last open on: a different song starts on its imported tab
  const hold = holdFor(player);
  let width = 0;
  const isPat = () => !!cur && cur.tab.tracks[part]?.kind === 'drums' && localStorage.getItem('stems:tab-pattern') !== '0';
  // Keys, voices and other pitched parts are always a score at sounding pitch; guitar and bass can be read as one too, a choice kept for every song.
  const asPiano = (p) => !!p && p.kind !== 'drums' && (SCORE_KINDS.has(p.kind) || (!editing && localStorage.getItem('prismix.tabPiano') === '1'));
  let editing = false;
  let sel = null; // { i: tab bar, slot, s: string } while editing
  let typed = { at: 0, fret: 0 };
  const hist = []; // [{ key, bars }] snapshots for undo
  let saveTimer = 0;
  let status = '';

  const beatSec = (beats, b) => {
    if (b <= 0) return beats[0] + b * (beats[1] - beats[0]);
    if (b >= beats.length - 1) return beats.at(-1) + (b - beats.length + 1) * (beats.at(-1) - beats.at(-2));
    const i = Math.floor(b);
    return beats[i] + (beats[i + 1] - beats[i]) * (b - i);
  };

  function close() {
    flush();
    destroyNotation();
    cur = null;
    editing = false;
    sel = null;
    hist.length = 0;
    root.hidden = true;
    body.replaceChildren();
    pick.replaceChildren();
    variants.replaceChildren();
    view.replaceChildren();
    tools.replaceChildren();
    credit.replaceChildren();
    delete root.dataset.kind;
    document.dispatchEvent(new Event('tab:kind'));
  }

  // ── notation view (alphaTab): the default for guitar, bass and keys; drums and the fret editor use the classic view below ──
  let at = null, atHost = null, atKey = '';
  const engine = () => (localStorage.getItem('prismix.tabEngine') === 'classic' ? 'classic' : 'notation');
  const failed = new Set(); // parts alphaTab could not read this session: they are drawn the classic way, the rest stay on notation
  const notationPart = (p) => engine() === 'notation' && !editing && p.kind !== 'drums' && !failed.has(failKey(p));
  const failKey = (p) => `${cur?.id}:${part}${p?.piano ? ':piano' : ''}`;
  function destroyNotation() { at?.destroy(); at = null; atHost = null; atKey = ''; if (cur) cur.at = false; }
  const hostTop = () => offsetIn(body, atHost) + body.scrollTop;
  /** Draws the part with alphaTab. False when it cannot (the caller then draws the classic view). */
  function renderNotation(p) {
    const { tab, st } = cur;
    const by = p.piano ? soundShift() : shapeShift(); // a piano is read as it sounds: no capo, no tuning
    const moved = transposeFrets(p, by);
    const hues = new Map();
    const tex = toAlphaTex(moved, {
      title: tab.title, artist: tab.artist, bpm: st.bpm, fifths: p.piano ? partFifths(moved, st.key, by) : null,
      chords: (i) => {
        const j = tab.map[i];
        const named = j != null ? chordsIn(j, p.piano) : [];
        return (named.length ? named : (p.piano && by ? [] : p.bars[i]?.ch || []).map(([f, name]) => ({ name, f, hue: nameHue(name) }))).map((c) => {
          if (c.hue != null) hues.set(c.name, c.hue);
          return { name: c.name, f: c.f };
        });
      },
    });
    if (!tex) return false;
    const scale = Math.round(zoom * 80) / 100;
    const key = `${part}|${scale}|${Math.round(body.clientWidth / 40)}|${tex}`;
    if (!(at && atHost?.isConnected && atKey === key)) {
      destroyNotation();
      atHost = el('div', { className: 'at-host' });
      body.replaceChildren(atHost);
      at = createNotation(atHost, {
        onRendered: () => { unaim(body); if (cur) { cur.now = -1; frame(player.position); } },
        onError: (e) => { console.warn('alphaTab', e); failed.add(failKey(p)); render(); },
      });
      atHost.addEventListener('click', (e) => {
        const r = atHost.getBoundingClientRect(), k = scaleOf(body), i = at.barAt((e.clientX - r.left) / k, (e.clientY - r.top) / k);
        if (i >= 0 && cur.secs[i] != null) document.dispatchEvent(new CustomEvent('tab:seek', { detail: cur.secs[i] }));
      });
      atKey = key;
      at.load(tex, scale, hues);
    } else if (!body.contains(atHost)) body.replaceChildren(atHost);
    cur.at = true;
    return true;
  }
  const atTrack = () => at?.systems().filter((s) => s.bars.length).map((s) => ({ y: hostTop() + s.y + s.h / 2, t: cur.secs[s.bars[0].index] ?? 0 })) ?? [];

  // A part the user brought in (their own file or a Soundslice slice) opens first, in the instrument they last used; every other part stays in the picker.
  function importedPart(tab, kind) {
    const mine = Object.keys(tab.tracks).filter((k) => !tab.tracks[k].auto && ['file', 'soundslice', 'recorded'].includes(tab.tracks[k].source || tab.source));
    return mine.find((k) => tab.tracks[k].kind === kind) || mine[0] || null;
  }
  async function open(id, focus) {
    close();
    let tab, st;
    try {
      const [a, b] = await Promise.all([fetch(`/api/tabdata/${id}`), fetch(`/media/${id}/structure.json`)]);
      if (!a.ok || !b.ok) return;
      [tab, st] = [await a.json(), await b.json()];
    } catch { return; }
    if (!tab?.found || !st?.bars?.length) return;
    cur = { id, tab, st, secs: [], ends: [], rec: st.bars.map((b) => beatSec(st.beats, b)), cells: [], rows: [], row: -1 };
    for (const [k, t] of Object.entries(tab.tracks)) t.kind ||= kindOf(k);
    const remembered = tab.tracks[localStorage.getItem(PART_KEY)];
    const imported = id !== lastId ? importedPart(tab, remembered?.kind || 'guitar') : null;
    lastId = id;
    if (focus && tab.tracks[focus]) part = focus;
    else if (imported) part = imported;
    else if (!tab.tracks[part]) part = tab.tracks[localStorage.getItem(PART_KEY)] ? localStorage.getItem(PART_KEY) : Object.keys(tab.tracks)[0];
    for (const [k, t] of Object.entries(tab.tracks)) t.kind ||= kindOf(k);
    root.hidden = false;
    render();
  }
  // With synced lyrics beside it, every bar sits in the row of the lyric line being sung: one line, one row.
  let lyricLines = null;
  const lyricKids = () => [...document.querySelectorAll('#lyrics .ly-lines > *')];
  const alignedMode = () => !!lyricLines?.synced && getComputedStyle($('panes')).display === 'grid' && !$('lyrics').hidden
    && !$('lyrics').classList.contains('off') && lyricKids().length >= lyricLines.lines.length + 2;

  function alignRows() {
    const box = body.querySelector('.tab.aligned');
    const shown = !!box && body.offsetParent !== null;
    const kids = lyricKids(), rows = shown ? [...box.children] : [];
    kids.forEach((k, i) => { if (shown || k.dataset.row === 'tab') { k.style.minHeight = ''; k.style.paddingBlock = ''; delete k.dataset.row; } if (rows[i]) rows[i].style.minHeight = ''; });
    if (!shown) return;
    kids.forEach((k, i) => {
      const r = rows[i];
      if (!r) return;
      r.hidden = k.offsetParent === null;
      if (r.hidden || !k.classList.contains('ly-line') || k.classList.contains('gap')) return; // intro, breaks and outro keep their own height
      // a line whose bars are much taller than its words is not stretched: the lyrics stay compact and the tab scrolls on alone
      r.dataset.free = r.offsetHeight > Math.max(k.offsetHeight * 2.5, 150) ? '1' : '';
      if (r.dataset.free) return;
      const h = Math.max(k.offsetHeight, r.offsetHeight);
      k.dataset.row = 'tab';
      k.style.paddingBlock = `${(h - k.offsetHeight) / 2}px`; // the words sit mid-row, level with the staff
      r.style.minHeight = `${h}px`;
    });
  }
  // Bars are packed into rows by the zoomed width, so a zoom change lays them out again.
  function rerender() {
    if (!cur || root.hidden) return;
    const n = cur.now;
    render();
    cur.now = -1;
    if (n >= 0) frame(cur.secs[n]);
  }
  let alignQueued = false;
  function queueAlign() { if (alignQueued) return; alignQueued = true; requestAnimationFrame(() => { alignQueued = false; alignRows(); }); }
  document.addEventListener('lyrics:data', (e) => { lyricLines = e.detail; if (cur && !root.hidden) render(); });
  document.addEventListener('layout:change', () => { if (cur && !root.hidden) render(); });
  document.addEventListener('blocks:change', queueAlign);
  addEventListener('resize', () => { if (cur && !root.hidden) { if (!!body.querySelector('.tab.aligned') !== alignedMode()) render(); else queueAlign(); } });
  new ResizeObserver(queueAlign).observe(document.querySelector('#lyrics .ly-body') || document.body);

  const announce = () => { root.dataset.kind = cur?.tab.tracks[part]?.kind || ''; document.dispatchEvent(new Event('tab:kind')); };

  // The imported file's own details for a tooltip: its name, then what it says about itself.
  const fileTip = (p) => (p.file ? [p.file.name, p.file.title && `Title: ${p.file.title}`, p.file.artist && `Artist: ${p.file.artist}`, p.file.tabber && `Tab by: ${p.file.tabber}`, p.file.format].filter(Boolean).join('\n') : p.label || '');
  function render() {
    if (!cur) return;
    const { tab, st, rec: secs } = cur;
    let p = tab.tracks[part];
    const src = p.auto ? 'auto' : p.source || tab.source;
    credit.replaceChildren(...(src === 'auto'
      ? [`${shortName(p, part)} · written from the recording by the app, check it by ear`]
      : src === 'recorded'
        ? [`${shortName(p, part)} · played by you on a MIDI instrument`]
      : src === 'file'
        ? [`${shortName(p, part)} · from `, el('span', { textContent: p.label || 'your file', title: fileTip(p) })]
        : [`${shortName(p, part)} · tab by `, el('a', { href: p.url || tab.url, target: '_blank', rel: 'noopener', textContent: src === 'soundslice' ? 'Soundslice' : 'Songsterr' })]), p.edited ? ' · edited' : '',
    ...(p.synced ? [' ', el('span', { className: 'sync-chip', textContent: '☁ synced', title: 'Shared through your band cloud: the same on your other devices' })] : []));
    paintPicker();
    paintTools();
    announce();

    width = body.clientWidth;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const diffs = st.bars.slice(1).map((b, i) => b - st.bars[i]).sort((a, b) => a - b);
    const bpb = diffs.length ? diffs[diffs.length >> 1] : 4;
    const recEnds = secs.map((_, j) => (j + 1 < secs.length ? secs[j + 1] : beatSec(st.beats, st.bars[j] + bpb)));
    const { starts, ends } = timeline(tab.map, p.bars.length, secs, recEnds);
    cur.secs = starts;
    cur.ends = ends;
    cur.cells = [];
    cur.rows = [];
    cur.segs = null;
    cur.iv = null;
    if (asPiano(p)) p = pianoPart(p);
    if (notationPart(p) && renderNotation(p)) {
      width = body.clientWidth;
      cur.row = -1; cur.now = -1; cur.shown = -2; cur.lit = null;
      paintPlaying(player.position);
      return;
    }
    destroyNotation();
    const strings = p.tuning.length;
    const by = p.piano ? soundShift() : 0;
    const lay = SCORE_KINDS.has(p.kind) ? scoreLayout(transposeFrets(p, by), movedKey(st.key, by)) : null;
    cur.lay = lay;
    const pat = isPat();
    const aligned = alignedMode() && !pat;
    const segs = pat ? segmentsOf(p.bars) : null;
    cur.segs = segs;
    cur.segOf = [];
    segs?.forEach((g, k) => { for (let i = g.first; i < g.first + g.len; i++) cur.segOf[i] = k; });
    const kids = aligned ? lyricKids() : [];
    const box = el('div', { className: aligned ? 'tab aligned' : pat ? 'tab pat' : 'tab', style: `--strings:${strings}` });
    const arows = kids.map((k) => {
      const r = el('div', { className: 'arow tarow' });
      if (k.dataset.t != null) r.dataset.t = k.dataset.t;
      if (!k.classList.contains('ly-line') || k.classList.contains('gap')) r.dataset.free = '1';
      box.append(r);
      return r;
    });
    let lineOf = 0; // the lyric row a bar belongs to: the last one that has started by the middle of the bar
    const rowOfBar = (i) => {
      const mid = (starts[i] + ends[i]) / 2;
      kids.forEach((k, r) => { if (k.dataset.t != null && Number(k.dataset.t) <= mid && r > lineOf) lineOf = r; });
      return lineOf;
    };
    let rowLine = -1;
    const need = (tb) => 3 + 1.5 * new Set(tb.n.map((b) => b[0])).size; // rem a bar wants: more notes, more room
    const avail = Math.max(10, body.clientWidth / (rem * zoom) - 2.6); // the pane's children are zoomed, so fewer rem fit
    let row = null, used = 0;
    cur.sp = [];
    p.bars.forEach((tb, i) => {
      const sp = lay || editing ? null : spread(tb);
      cur.sp[i] = sp;
      const w = Math.min(avail, sp ? sp.units * UNIT : Math.max(need(tb), 5));
      const line = aligned ? rowOfBar(i) : -1;
      const seg = segs?.[cur.segOf[i]];
      if (pat ? i === seg.first : !row || line !== rowLine || (used + w > avail && used > 0)) {
        rowLine = line;
        row = el('div', { className: lay ? 'trow' : 'trow gt' }, lay ? clefColumn(lay)
          : el('div', { className: 'strs', 'aria-hidden': 'true' }, ...p.tuning.map((m) => el('span', { textContent: NOTES[m % 12] }))));
        (aligned ? arows[line] : box).append(row);
        cur.rows.push({ row, first: i, seg: cur.segOf[i] });
        used = 0;
      }
      used += w;
      const j = tab.map[i];
      const cell = el('div', { className: lay ? 'tbar' : 'tbar gt', style: `flex:${w} 1 0` });
      const hd = el('div', { className: 'hd' }, el('span', { className: 'n', textContent: String(i + 1) }));
      cell._x = sp ? (t) => lerpX(sp.map, t) : null;
      cell.append(hd);
      cell.dataset.t0 = String(starts[i]);
      cell.dataset.t1 = String(ends[i]);
      if (tb.auto) { cell.classList.add('auto'); cell.title = 'Filled in from a matching bar'; }
      if (tb.weak) { cell.classList.add('weak'); cell.title = 'This bar differs from the recording (a cover or another arrangement); trust the chords above it'; }
      if (tb.mark) hd.append(el('span', { className: 'tag', textContent: tb.mark, title: tb.mark }));
      if (tb.sig) hd.append(el('span', { className: 'sig', textContent: `${tb.sig[0]}/${tb.sig[1]}` }));
      const chs = el('div', { className: 'tch' });
      if (p.kind !== 'drums') {
        const heard = j != null ? chordsIn(j, p.piano) : [];
        // detected chords are timed to the recording; chord names written into the file fill in where none were heard
        const named = heard.length ? heard : (by ? [] : tb.ch || []).map(([f, name]) => ({ name, f, hue: nameHue(name) }));
        let before = heard.length && j > 0 ? chordsIn(j - 1, p.piano).at(-1)?.name : '';
        for (const c of named) {
          chs.append(el('span', { className: `${c.name === before ? 'same' : ''}${c.hue != null ? ' hued' : ''}`, textContent: c.name, style: `left:${(cell._x ? cell._x(c.f) : c.f) * 100}%;--h:${c.hue ?? 0}` }));
          before = c.name;
        }
      }
      cell.append(chs, el('div', { className: 'fx' }), el('div', { className: lay ? 'stf score' : 'stf', style: lay ? `height:calc(${lay.height} * var(--hs))` : '' }));
      if (!lay) cell.append(el('div', { className: 'rh' }));
      cur.cells[i] = cell;
      cell.dataset.tb = String(i);
      paintStaff(cell, tb);
      cell.addEventListener('click', (e) => {
        if (editing && e.target.closest('.stf')) { pickSpot(cell, e); return; }
        document.dispatchEvent(new CustomEvent('tab:seek', { detail: starts[i] }));
      });
      if (!pat || i - seg.first < seg.p) row.append(cell);
    });
    body.replaceChildren(box);
    if (pat) body.prepend(el('div', { className: 'tab-count', 'aria-live': 'off' }));
    cur.seg = -1;
    cur.nowCell = null;
    if (aligned) alignRows();
    alignStrings();
    cur.row = -1;
    cur.now = -1;
    cur.shown = -2;
    cur.lit = null;
    cur.iv = null;
    paintPlaying(player.position);
    declutter();
    if (!ro && window.ResizeObserver) { ro = new ResizeObserver(() => declutter()); ro.observe(body); }
  }

  // String letters sit right in front of their lines: the staff starts below the bar header and chord row, whose height varies.
  function alignStrings() {
    for (const { row } of cur?.rows ?? []) {
      const strs = row.querySelector('.strs'), cell = row.querySelector('.tbar'), stf = cell?.querySelector('.stf');
      if (strs && stf) strs.style.marginTop = `${cell.offsetTop + stf.offsetTop - row.offsetTop}px`;
    }
  }

  // Chord names sit over their beat; when two would collide the later one slides right, and hides only if it would run out of the bar.
  function declutter() {
    for (const cell of cur?.cells || []) {
      if (!cell) continue;
      const box = cell.querySelector('.tch'), spans = [...box.querySelectorAll('span')];
      spans.forEach((x) => { x.style.visibility = ''; x.style.marginLeft = ''; });
      const room = box.clientWidth;
      let edge = -Infinity;
      for (const x of spans) {
        let l = x.offsetLeft;
        const w = x.offsetWidth;
        if (l < edge) {
          if (edge + w > room + 6) { x.style.visibility = 'hidden'; continue; }
          x.style.marginLeft = `${edge - l}px`;
          l = edge;
        }
        edge = l + w + 5;
      }
    }
  }


  // Where a part came from, shown beside its name once the tab mixes sources (Songsterr, an imported slice or file, the app's own transcription).
  const sourceOf = (t) => (t.auto ? 'auto' : t.source || cur.tab.source);
  const mixed = () => new Set(Object.values(cur.tab.tracks).map(sourceOf)).size > 1;
  const tagOf = (t) => {
    if (!mixed()) return '';
    const s = sourceOf(t);
    return ` (${s === 'soundslice' ? 'Soundslice' : s === 'file' ? t.label || 'file' : s === 'recorded' ? 'recorded' : s === 'auto' ? 'auto' : 'Songsterr'})`;
  };
  const shortName = (p, key) => p.name.split('|').at(-1).trim() || `${cap(p.kind || kindOf(key))}`;

  // a dropdown cannot draw a symbol itself, so it sits beside one
  const withIcon = (select, kind) => {
    const w = el('label', { className: 'sel-ico', innerHTML: instrumentIcon(kind) });
    w.dataset.kind = kind;
    w.append(select);
    return w;
  };

  function paintPicker() {
    const keys = Object.keys(cur.tab.tracks);
    const kind = cur.tab.tracks[part].kind;
    const kinds = KINDS.filter((k) => keys.some((x) => cur.tab.tracks[x].kind === k));
    const ofKind = (k) => keys.filter((x) => cur.tab.tracks[x].kind === k);
    const nameOf = (k) => (cur.tab.tracks[k].name.replaceAll(' | ', ' · ') || cap(cur.tab.tracks[k].kind)) + tagOf(cur.tab.tracks[k]);
    root.dataset.kind = kind;
    pick.replaceChildren(...kinds.map((k) => {
      const mine = ofKind(k);
      if (k === 'other' && mine.length > 1) { // several unnamed instruments: one dropdown to pick each
        const s = el('select', { className: 'tab-sel', ariaLabel: 'Other instruments' });
        s.setAttribute('aria-pressed', String(k === kind));
        s.dataset.kind = k;
        mine.forEach((x) => s.append(el('option', { value: x, selected: x === part, textContent: nameOf(x) })));
        if (k !== kind) s.prepend(el('option', { value: '', selected: true, disabled: true, textContent: 'Others' }));
        s.addEventListener('change', () => choose(s.value));
        return withIcon(s, k);
      }
      const label = k === 'other' ? nameOf(mine[0]) : cap(k); // a lone instrument is called by its own name
      const b = el('button', { type: 'button', className: 'btn small ghost', innerHTML: instrumentIcon(k) });
      b.append(label);
      b.setAttribute('aria-pressed', String(k === kind));
      b.dataset.kind = k;
      b.classList.toggle('synced', mine.some((x) => cur.tab.tracks[x].synced));
      b.addEventListener('click', () => {
        if (k === kind) return;
        const last = localStorage.getItem(`${PART_KEY}:${k}`);
        choose(cur.tab.tracks[last]?.kind === k ? last : mine[0]);
      });
      return b;
    }));
    pick.hidden = kinds.length < 2;
    const same = keys.filter((x) => cur.tab.tracks[x].kind === kind);
    const names = same.map((k) => (cur.tab.tracks[k].name.replaceAll(' | ', ' · ') || cap(kind)) + tagOf(cur.tab.tracks[k]));
    const sel = el('select', { className: 'tab-sel', ariaLabel: `${cap(kind)} part` });
    same.forEach((k, i) => {
      const t = cur.tab.tracks[k], dup = names.filter((x) => x === names[i]).length > 1;
      sel.append(el('option', { value: k, selected: k === part, textContent: `${dup ? `${i + 1}. ` : ''}${names[i]}${t.edited ? ' ✎' : ''}${t.synced ? ' ☁' : ''}` }));
    });
    sel.addEventListener('change', () => choose(sel.value));
    variants.replaceChildren(withIcon(sel, kind));
    variants.hidden = same.length < 2 || kind === 'other'; // Others have their own dropdown above
  }

  // When each part really sounds: the spans its notes cover on the song's clock, with gaps under HOLD seconds bridged, so a part that
  // plays a phrase is "on" through it and "off" in the silences between phrases, wherever the bars fall.
  const HOLD = 1.2, TAIL = 0.25;
  function spansOf(key) {
    cur.iv ||= {};
    if (cur.iv[key]) return cur.iv[key];
    const raw = [];
    cur.tab.tracks[key].bars.forEach((b, i) => {
      if (cur.secs[i] == null) return;
      const t0 = cur.secs[i], len = cur.ends[i] - t0;
      for (const beat of b.n) if (beat[2]?.length) raw.push([t0 + beat[0] * len, t0 + (beat[0] + (beat[1] || 0)) * len]);
    });
    raw.sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const r of raw) {
      const last = out.at(-1);
      if (last && r[0] - last[1] <= HOLD) last[1] = Math.max(last[1], r[1]);
      else out.push([...r]);
    }
    return (cur.iv[key] = out);
  }

  function soundsAt(key, pos) {
    const sp = spansOf(key);
    let lo = 0, hi = sp.length - 1, at = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (sp[m][0] - 0.05 <= pos) { at = m; lo = m + 1; } else hi = m - 1; }
    return at >= 0 && pos <= sp[at][1] + TAIL;
  }

  // Lights the instrument buttons whose parts sound right now, whether or not that tab is shown; inside a dropdown of
  // same-kind parts the sounding ones carry a dot, and the dropdown lights when any of its parts sounds.
  function paintPlaying(pos) {
    if (!cur?.tab || !cur.secs.length) return;
    const tracks = cur.tab.tracks, heard = audibleKinds(player.stems.map((s) => ({ name: s.name, audible: player.isAudible(s) })));
    // a part is "on" when its notes sound now and its stem is audible: muting the guitar stem puts the guitar tab out
    const on = new Set(Object.keys(tracks).filter((k) => (!heard || heard.has(partKind(tracks[k]))) && soundsAt(k, pos)));
    const key = [...on].sort().join();
    if (key === cur.lit) return;
    cur.lit = key;
    const kinds = new Set([...on].map((k) => tracks[k].kind));
    for (const b of pick.children) b.classList.toggle('plays', kinds.has(b.dataset.kind));
    for (const s of root.querySelectorAll('#tab-part select, #tab-variant select')) {
      let any = false;
      for (const o of s.options) {
        if (!o.value) continue;
        o.dataset.base ??= o.textContent;
        const here = on.has(o.value);
        any ||= here;
        o.textContent = here ? `● ${o.dataset.base}` : o.dataset.base;
      }
      s.classList.toggle('plays', any);
    }
  }

  player.addEventListener('mix', () => { if (cur) { cur.lit = null; paintPlaying(player.position); } }); // mute or solo changed

  function choose(k) {
    if (!k || k === part) return;
    flush();
    part = k;
    sel = null;
    hist.length = 0;
    if (SCORE_KINDS.has(cur.tab.tracks[k].kind)) editing = false;
    try { localStorage.setItem(PART_KEY, k); localStorage.setItem(`${PART_KEY}:${cur.tab.tracks[k].kind}`, k); } catch { /* ignore */ }
    render();
    hold.release();
    frame(player.position); // land on what is playing right now
  }

  // The toolbar's last blocks: how the part is written (tab or score, drum patterns), then what can be done to it.
  function paintTools() {
    const p = cur.tab.tracks[part], drums = p.kind === 'drums', score = SCORE_KINDS.has(p.kind);
    const btn = (icon, text, title, on, pressed) => {
      const b = el('button', { type: 'button', className: 'btn small ghost', textContent: text, title });
      b.dataset.i = icon;
      if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
      b.addEventListener('click', on);
      return b;
    };
    const keep = (key, value) => () => {
      if (localStorage.getItem(key) === value) return;
      localStorage.setItem(key, value);
      render();
      hold.release();
      frame(player.position);
    };
    const looks = [];
    if (drums) {
      looks.push(btn('repeat', 'Patterns', 'Show each repeated pattern once, with a bar countdown', keep('stems:tab-pattern', '1'), isPat()),
        btn('scroll', 'Scroll', 'Scroll through the whole chart', keep('stems:tab-pattern', '0'), !isPat()));
    } else if (!editing) {
      if (!score) {
        looks.push(btn('tab', 'Tab', 'Fret numbers on the strings', keep('prismix.tabPiano', '0'), !asPiano(p)),
          btn('score', 'Score', 'Standard notation in the key the song is playing in, for any instrument', keep('prismix.tabPiano', '1'), asPiano(p)));
      }
      const classic = engine() === 'classic';
      if (looks.length) looks.push(el('i', { className: 'sep' }));
      looks.push(btn('lines', 'Classic', classic ? 'Back to full notation: rhythm, techniques and chords' : 'The compact view, level with the lyric lines', keep('prismix.tabEngine', classic ? 'notation' : 'classic'), classic));
    }
    view.replaceChildren(...looks);
    view.hidden = !looks.length;

    const kids = [];
    if (score && !drums) {
      kids.push(btn('pencil', 'Edit notes', 'Open the piano roll: click to add a note, click a note to remove it. Changes are saved.', () => {
        const key = part;
        remember();
        openRoll({ part: part_(), title: `${shortName(p, key)} · notes`, onChange: () => { part_().edited = true; queueSave(); } }).addEventListener('close', () => { flush(); render(); });
      }));
    } else if (!score && !asPiano(p)) { // frets are edited on the tab
      kids.push(btn(editing ? 'check' : 'pencil', editing ? 'Done' : 'Edit', 'Edit this tab: click a spot on the staff, type a fret number. Arrows move, Backspace deletes, Ctrl/⌘+Z undoes. Changes are saved.', () => { editing = !editing; if (!editing) { flush(); sel = null; } render(); }, editing));
    }
    if (editing) {
      const u = btn('undo', 'Undo', 'Undo (Ctrl/⌘+Z)', undo);
      u.disabled = !hist.length;
      kids.push(u);
    }
    if (p.edited && !drums && (editing || score)) kids.push(btn('refresh', 'Original', 'Throw away your edits of this part', revert));
    if (editing) kids.push(el('span', { className: 'muted tab-status', textContent: status }));
    tools.replaceChildren(...kids);
    tools.hidden = !kids.length;
    body.classList.toggle('editing', editing);
  }

  // Whole-note value of a beat: its length in whole notes, undotted.
  const valueOf = (tb, beat) => {
    const v = beat[1] * tb.len;
    let base = 1;
    while (base > 1 / 64 && base > v * 1.01) base /= 2;
    return base;
  };

  const arc = (x1, x2, s, below) => el('span', { className: `arc${below ? ' below' : ''}`, style: `left:${x1 * 100}%;width:calc(${Math.max(0.02, x2 - x1) * 100}% - 8px);top:calc(${s} * var(--row))` });

  function paintStaff(cell, tb) {
    const stf = cell.querySelector('.stf'), rh = cell.querySelector('.rh'), fx = cell.querySelector('.fx'), hd = cell.querySelector('.hd');
    const X = (q) => (cell._x ? cell._x(q) : q);
    cur.iv = null; // an edit may have changed when this part sounds
    stf.replaceChildren();
    rh?.replaceChildren();
    fx.replaceChildren();
    hd.querySelector('.tempo')?.remove();
    const bpm = tb?.n.find((b) => b[3]?.bpm)?.[3].bpm;
    if (bpm) hd.append(el('span', { className: 'tempo' }, el('span', { className: 'smufl', textContent: '\uECA5' }), ` = ${bpm}`));
    if (cur.lay) {
      paintScore(stf, Number(cell.dataset.tb), cur.lay);
      return;
    }
    if (tb) {
      const last = new Map(); // string -> position of the note before, for ties and hammer-ons
      let ring = null;
      tb.n.forEach((beat, k) => {
        const [pos, dur, frets, extra = {}] = beat;
        for (const [s, f, flags = ''] of frets) {
          const dead = flags.includes('x'), tied = flags.includes('t');
          stf.append(el('span', { className: `f${tied ? ' tied' : ''}`, textContent: dead ? 'x' : tied ? `(${f})` : String(f), style: `left:${X(pos) * 100}%;top:calc(${s} * var(--row))` }));
          if (flags.includes('s')) stf.append(el('span', { className: 'sl', style: `left:${X(pos) * 100}%;top:calc(${s} * var(--row))` }));
          if (tied && last.has(s)) stf.append(arc(last.get(s), X(pos), s, true));
          if (last.has(s) && flags.includes('h')) stf.append(arc(last.get(s), X(pos), s, false));
          last.set(s, X(pos));
        }
        if (extra.st && frets.length > 1) {
          fx.append(el('span', { className: 'strum', textContent: extra.st === 'u' ? '↑' : '↓', style: `left:${X(pos) * 100}%` }));
          const rows = frets.map((x) => x[0]);
          stf.append(el('span', { className: 'oval', style: `left:${X(pos) * 100}%;top:calc(${Math.min(...rows)} * var(--row));height:calc(${Math.max(...rows) - Math.min(...rows) + 1} * var(--row))` }));
        }
        if (extra.lr) { ring ||= { from: X(pos) }; ring.to = Math.min(1, X(Math.min(1, pos + dur))); } else if (ring) { drawRing(fx, ring); ring = null; }
      });
      if (ring) drawRing(fx, ring);
      paintPalmMute(fx, tb, Number(cell.dataset.tb), X);
      paintRhythm(rh, tb, X);
    }
    if (editing && sel && tb && Number(cell.dataset.tb) === sel.i) {
      const slots = slotsOf(tb);
      stf.append(el('span', { className: 'selmark', style: `left:${(sel.slot / slots) * 100}%;top:calc(${sel.s} * var(--row))` }));
    }
    stf.append(el('span', { className: 'cursor' }));
  }

  // "P.M." over a run of palm-muted beats; a run that crosses a barline carries on in the next bar without repeating its label.
  const muted = (b) => b.length > 0 && b[2].every((f) => (f[2] || '').includes('m'));
  function paintPalmMute(fx, tb, i, X) {
    const bars = part_().bars, prev = bars[i - 1]?.n.at(-1), next = bars[i + 1]?.n[0];
    let run = null;
    const close = (to, open) => {
      fx.append(el('span', { className: `pm${run.cont ? ' cont' : ''}${open ? ' open' : ''}`, textContent: run.cont ? '' : 'P.M.', style: `left:${X(run.from) * 100}%;width:${(X(to) - X(run.from)) * 100}%` }));
      run = null;
    };
    tb.n.forEach((beat, k) => {
      if (muted(beat)) run ||= { from: k === 0 && prev && muted(prev) ? 0 : beat[0], cont: k === 0 && prev && muted(prev) };
      else if (run) close(beat[0], false);
    });
    if (run) close(1, next && muted(next));
  }

  const drawRing = (fx, r) => fx.append(el('span', { className: 'ring', textContent: 'let ring', style: `left:${r.from * 100}%;width:${(r.to - r.from) * 100}%` }));

  // SMuFL (Bravura, SIL OFL) code points: down flags for 8th/16th/32nd, rests from whole to 16th, the augmentation dot.
  const FLAG = ['', '\uE241', '\uE243', '\uE245'];
  const REST = [[1, '\uE4E3'], [1 / 2, '\uE4E4'], [1 / 4, '\uE4E5'], [1 / 8, '\uE4E6'], [1 / 16, '\uE4E7']];

  // Rests fill the silence between beats (and before the first or after the last one), longest value first.
  function paintRests(rh, tb, X) {
    const put = (q, v, glyph) => rh.append(el('span', { className: 'smufl rest', textContent: glyph, style: `left:${X(q) * 100}%` }));
    const gap = (from, to) => {
      let left = (to - from) * tb.len, q = from;
      while (left > 1 / 16 - 1e-6) {
        const r = REST.find(([v]) => v <= left * 1.02 + 1e-6) || REST.at(-1);
        put(q + 0.015, r[0], r[1]);
        q += r[0] / tb.len;
        left -= r[0];
      }
    };
    if (!tb.n.length) return;
    gap(0, tb.n[0][0]);
    tb.n.forEach((b, k) => gap(b[0] + b[1], tb.n[k + 1]?.[0] ?? 1));
  }

  // Stems under the staff, joined by beams within a quarter-note group; a lone short note gets a flag, like printed tab.
  function paintRhythm(rh, tb, X) {
    const beams = (b) => { const v = valueOf(tb, b); return v <= 1 / 32 ? 3 : v <= 1 / 16 ? 2 : v <= 1 / 8 ? 1 : 0; };
    const group = (b) => Math.floor(b[0] * tb.len * 4 + 1e-6);
    const beats = tb.n;
    paintRests(rh, tb, X);
    beats.forEach((b, k) => {
      if (valueOf(tb, b) >= 1) return;
      const x = `${X(b[0]) * 100}%`, nb = beams(b);
      rh.append(el('span', { className: 'rstem', style: `left:${x}` }));
      const dotted = b[1] * tb.len > valueOf(tb, b) * 1.25;
      if (dotted) rh.append(el('span', { className: 'smufl dot', textContent: '\uE1E7', style: `left:${x}` }));
      const next = beats[k + 1], prev = beats[k - 1];
      const joinNext = next && beams(next) && nb && group(next) === group(b);
      const joinPrev = prev && beams(prev) && nb && group(prev) === group(b);
      if (nb && !joinNext && !joinPrev) { rh.append(el('span', { className: 'smufl flag', textContent: FLAG[nb], style: `left:${x}` })); return; }
      for (let n = 1; n <= nb; n++) {
        if (joinNext && n <= Math.min(nb, beams(next))) rh.append(el('span', { className: 'beam', style: `left:${x};width:${(X(next[0]) - X(b[0])) * 100}%;top:${15 - (n - 1) * 3}px` }));
        else if (!joinPrev || n > beams(prev)) rh.append(el('span', { className: 'beam stub', style: `left:${x};top:${15 - (n - 1) * 3}px` }));
      }
    });
  }

  // ── editing ──
  const slotsOf = (tb) => Math.max(1, Math.round(tb.len * GRID));
  const part_ = () => cur.tab.tracks[part];
  const cellOf = (i) => cur.cells.find((c) => c && c.dataset.tb === String(i));
  const repaint = (i) => { const c = cellOf(i); if (c) paintStaff(c, part_().bars[i]); };
  const beatAt = (tb, slot) => tb.n.findIndex((b) => Math.abs(b[0] - slot / slotsOf(tb)) < 0.4 / slotsOf(tb));

  function pickSpot(cell, e) {
    const i = Number(cell.dataset.tb), tb = part_().bars[i], r = cell.querySelector('.stf').getBoundingClientRect();
    const slots = slotsOf(tb);
    const slot = Math.min(slots - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * slots)));
    const s = Math.min(part_().tuning.length - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * part_().tuning.length)));
    moveSel({ i, slot, s });
  }

  function moveSel(next) {
    const old = sel;
    sel = next;
    typed = { at: 0, fret: 0 };
    if (old && old.i !== next.i) repaint(old.i);
    repaint(next.i);
  }

  function remember() {
    hist.push({ key: part, bars: JSON.stringify(part_().bars) });
    if (hist.length > 100) hist.shift();
  }

  function changed(i) {
    part_().edited = true;
    repaint(i);
    queueSave();
    paintTools();
  }

  function setFret(fret) {
    const tb = part_().bars[sel.i], slots = slotsOf(tb);
    remember();
    let k = beatAt(tb, sel.slot);
    if (k < 0) {
      const pos = sel.slot / slots, nxt = tb.n.find((b) => b[0] > pos + 1e-6);
      tb.n.push([pos, Math.min(nxt ? nxt[0] - pos : 1, 2 / slots), []]);
      tb.n.sort((a, b) => a[0] - b[0]);
      k = beatAt(tb, sel.slot);
    }
    const frets = tb.n[k][2], ex = frets.find((x) => x[0] === sel.s);
    if (ex) ex[1] = fret; else frets.push([sel.s, fret]);
    changed(sel.i);
  }

  function clearNote() {
    const tb = part_().bars[sel.i], k = beatAt(tb, sel.slot);
    if (k < 0 || !tb.n[k][2].some((x) => x[0] === sel.s)) return;
    remember();
    tb.n[k][2] = tb.n[k][2].filter((x) => x[0] !== sel.s);
    if (!tb.n[k][2].length) tb.n.splice(k, 1);
    changed(sel.i);
  }

  function step(dSlot, dString) {
    const bars = part_().bars;
    let { i, slot, s } = sel;
    s = Math.min(part_().tuning.length - 1, Math.max(0, s + dString));
    slot += dSlot;
    if (slot < 0 && i > 0) { i--; slot = slotsOf(bars[i]) - 1; } else if (slot >= slotsOf(bars[i]) && i + 1 < bars.length) { i++; slot = 0; } else slot = Math.min(slotsOf(bars[i]) - 1, Math.max(0, slot));
    moveSel({ i, slot, s });
    cellOf(i)?.scrollIntoView({ block: 'nearest' });
  }

  function undo() {
    const h = hist.pop();
    if (!h || h.key !== part) { paintTools(); return; }
    part_().bars = JSON.parse(h.bars);
    part_().edited = true;
    queueSave();
    render();
  }

  async function revert() {
    if (!confirm('Throw away your edits of this part and go back to the downloaded tab?')) return;
    clearTimeout(saveTimer);
    try {
      const r = await fetch(`/api/tabdata/${cur.id}/tracks/${part}`, { method: 'DELETE' });
      if (!r.ok) throw new Error();
      cur.tab = await r.json();
      for (const [k, t] of Object.entries(cur.tab.tracks)) t.kind ||= kindOf(k);
      hist.length = 0;
      sel = null;
      status = '';
      render();
    } catch { status = 'Could not revert'; paintTools(); }
  }

  function queueSave() {
    status = 'Editing…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 700);
  }

  function flush() {
    if (!saveTimer || !cur) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    const { id } = cur, key = part, bars = part_().bars;
    status = 'Saving…';
    fetch(`/api/tabdata/${id}/tracks/${key}`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bars }) })
      .then((r) => { status = r.ok ? 'Saved' : 'Not saved'; })
      .catch(() => { status = 'Not saved'; })
      .finally(() => { if (cur?.id === id && editing) { const s = tools.querySelector('.tab-status'); if (s) s.textContent = status; } });
  }

  document.addEventListener('keydown', (e) => {
    if (!editing || !sel || !cur || root.hidden || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    const mod = e.ctrlKey || e.metaKey;
    let used = true;
    if (mod && e.key.toLowerCase() === 'z') undo();
    else if (mod || e.altKey) used = false;
    else if (/^\d$/.test(e.key)) {
      const now = Date.now(), two = typed.fret * 10 + Number(e.key);
      const fret = now - typed.at < 900 && typed.fret > 0 && two <= 36 ? two : Number(e.key);
      typed = { at: now, fret };
      setFret(fret);
    } else if (e.key === 'Backspace' || e.key === 'Delete') clearNote();
    else if (e.key === 'ArrowLeft') step(-1, 0);
    else if (e.key === 'ArrowRight') step(1, 0);
    else if (e.key === 'ArrowUp') step(0, -1);
    else if (e.key === 'ArrowDown') step(0, 1);
    else if (e.key === 'Escape') { const i = sel.i; sel = null; repaint(i); } else used = false;
    if (used) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  addEventListener('beforeunload', flush);

  /** Content y of the middle of the row to keep in the middle at `pos` (the first row before the song's first bar); null when nothing is drawn. */
  function rowY(pos) {
    if (!cur) return null;
    const j = Math.max(0, floorIndex(cur.secs, pos + ROW_LEAD));
    if (cur.at) { const s = at?.ready() ? at.systemOf(j) : null; return s && hostTop() + s.y + s.h / 2; }
    const row = cur.cells[j]?.parentElement;
    return row?.isConnected ? middleIn(body, row) : null;
  }
  /** The playing row holds the middle of the pane; the next one eases in when its time comes. */
  function centre(pos, soft) {
    const y = rowY(pos);
    if (y != null) settle(body, y - anchorAt(body, 0.5), soft);
  }
  const free = () => !lockstep.on && !hold.held();

  // Drums: a pattern that repeats stays put while a line sweeps its bars and a countdown runs; a few bars before it ends
  // the next pattern appears dimmed below, and takes its place when its time comes. Nothing scrolls.
  function patternTo(j) {
    const sg = cur.segOf[Math.max(j, 0)], seg = cur.segs[sg];
    const left = seg.first + seg.len - 1 - Math.max(j, 0);
    const nextOn = left < NEXT && !!cur.segs[sg + 1];
    const key = `${sg}:${nextOn}`;
    if (key !== cur.seg) {
      cur.seg = key;
      for (const { row, seg: rs } of cur.rows) {
        row.hidden = !(rs === sg || (nextOn && rs === sg + 1));
        row.classList.toggle('next', rs === sg + 1);
      }
    }
    const c = body.querySelector('.tab-count');
    if (c) {
      c.textContent = String(left + 1);
      // green on the first bar of the pattern, sliding to red on the last; a one-bar pattern is all last bar, so it is red
      c.style.setProperty('--cd', String(seg.len > 1 ? Math.round(145 - 120 * ((seg.len - 1 - left) / (seg.len - 1))) : 25));
      c.classList.add('counted');
    }
  }

  function frameNotation(pos) {
    const j = floorIndex(cur.secs, pos);
    paintPlaying(pos);
    if (!at?.ready()) return;
    if (free()) centre(pos);
    if (j < 0) return;
    cur.now = j;
    const f = Math.min(1, Math.max(0, (pos - cur.secs[j]) / Math.max(1e-6, cur.ends[j] - cur.secs[j])));
    cur.atAt = at.place(j, f);
  }

  function frame(pos) {
    if (!cur || root.hidden || root.classList.contains('off') || body.offsetParent === null) return;
    if (body.clientWidth !== width && Math.abs(body.clientWidth - width) > 40) render();
    if (cur.at) { frameNotation(pos); return; }
    const j = floorIndex(cur.secs, pos);
    const sg = cur.segs?.[cur.segOf[j]];
    const cell = sg ? cur.cells[sg.first + ((j - sg.first) % sg.p)] : cur.cells[j];
    if (j !== cur.now) cur.now = j;
    paintPlaying(pos);
    if (cell !== cur.nowCell) {
      cur.nowCell?.classList.remove('now');
      cur.nowCell = cell;
      cell?.classList.add('now');
    }
    if (cur.segs) { if (cell && j !== cur.shown) { cur.shown = j; patternTo(j); } }
    else if (free()) centre(pos);
    if (cell) {
      const f = Math.min(1, Math.max(0, (pos - cur.secs[j]) / Math.max(1e-6, cur.ends[j] - cur.secs[j])));
      cell.querySelector('.cursor').parentElement.style.setProperty('--x', `${(cell._x ? cell._x(f) : f) * 100}%`); // on the staff: the cursor and the played-glow both read it
    }
  }

  const manual = () => { hold.grab(); cancelGlide(body); unaim(body); };
  for (const ev of ['wheel', 'touchmove']) body.addEventListener(ev, manual, { passive: true });
  body.addEventListener('pointerdown', (e) => { if (e.target === body) manual(); }, { passive: true }); // the scrollbar
  document.addEventListener('chords:change', () => { if (cur && !root.hidden) { const n = cur.now; render(); cur.now = -1; if (n >= 0) frame(cur.secs[n]); } });
  player.addEventListener('seek', () => unaim(body));

  const api = {
    open, close, frame,
    pane: () => ({
      root: $('tabview'), anchor: 0.5,
      box: () => body,
      active: () => !!cur && !root.hidden && !root.classList.contains('off') && body.offsetParent !== null && !cur.segs,
      hold: manual,
      following: () => !hold.held(),
      currentY: rowY,
      track: () => {
        if (cur?.at) return atTrack();
        const point = ({ row, first }) => {
          return { y: middleIn(body, row), t: cur.secs[first] };
        };
        const rows = cur?.rows ?? [];
        if (!body.querySelector('.tab.aligned')) return rows.map((x) => point(x));
        // aligned: a row of the lyrics' own height maps to the line's start, so both panes agree on every moment
        return [...body.querySelector('.tab').children].flatMap((r) => (r.hidden ? [] : r.dataset.free || !r.dataset.t
          ? rows.map((x, i) => [x, i]).filter(([x]) => x.row.parentElement === r).map(([x]) => point(x))
          : [{ y: middleIn(body, r), t: Number(r.dataset.t) }]));
      },
      resume: () => { hold.release(); if (cur && !cur.segs) centre(player.position, true); },
      away: () => {
        const y = cur?.segs ? null : rowY(player.position);
        return y != null && (y < body.scrollTop || y > body.scrollTop + body.clientHeight);
      },
    }),
  };
  return api;
}
