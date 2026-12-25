// Skipped stretches of a song: ranges the player jumps over while playing, marked on the seek bar and the stem
// lanes. A stretch is marked with From/To here at the playhead, by Shift-dragging on the seek bar, or by skipping a
// whole section (chorus, bridge, …). Its borders always sit on bar lines, so no bar is cut in half. The transport clock shows the edited timeline: the position and
// length with the skipped stretches already subtracted.

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const parseTime = (str) => {
  const s = (str || '').trim();
  const m = s.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MIN_LEN = 0.2; // seconds; a shorter mark is a slip of the hand, not a skip
const MAX_SKIPS = 64;

/** The marked ranges as the player uses them: finite, inside the song, sorted, overlaps merged, longest last. */
export function normalizeSkips(ranges, duration = 0) {
  const list = [];
  for (const r of Array.isArray(ranges) ? ranges : []) {
    let s = Number(r?.s), e = Number(r?.e);
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    s = Math.max(0, s); e = Math.max(0, e);
    if (duration > 0) { s = Math.min(s, duration); e = Math.min(e, duration); }
    if (e - s >= MIN_LEN) list.push({ s, e });
  }
  list.sort((a, b) => a.s - b.s);
  const merged = [];
  for (const r of list) {
    const p = merged.at(-1);
    if (p && r.s <= p.e) p.e = Math.max(p.e, r.e);
    else merged.push({ ...r });
  }
  return merged.slice(0, MAX_SKIPS);
}

/** The skipped range covering `pos` (start inclusive, end exclusive), or null. */
export function skipRangeAt(ranges, pos) {
  return ranges?.find((r) => pos >= r.s && pos < r.e) || null;
}

/** `pos` on the edited timeline: skipped stretches before it (or the one it sits in) are already gone. */
export function editedPosition(ranges, pos) {
  let cut = 0;
  for (const r of ranges || []) {
    if (pos <= r.s) break;
    cut += pos < r.e ? pos - r.s : r.e - r.s;
  }
  return Math.max(0, pos - cut);
}

export function totalCut(ranges) {
  return (ranges || []).reduce((sum, r) => sum + (r.e - r.s), 0);
}

export function editedDuration(ranges, duration) {
  return Math.max(0, duration - totalCut(ranges));
}

/** Where playback of the whole song begins: 0:00, or the end of the skipped stretch the song opens with. */
export function songStart(ranges) {
  const first = ranges?.[0];
  return first && first.s <= 0.05 ? first.e : 0;
}

const EDGE = 0.3; // a bar line this close to the start or the end of the song is that start or end

/** Every place a skip may begin or end: the bar lines, plus the two ends of the song. Empty when the song has no bars yet. */
export function barLines(bars, duration) {
  const inner = (bars || []).filter((t) => Number.isFinite(t) && t > EDGE && t < duration - EDGE);
  return inner.length ? [0, ...inner, duration] : [];
}

const nearest = (lines, t) => lines.reduce((best, x, i) => (Math.abs(x - t) < Math.abs(lines[best] - t) ? i : best), 0);

/** The range moved to whole bars: each edge goes to its nearest bar line, and at least one bar stays in it. */
export function snapRange({ s, e }, bars, duration) {
  const lines = barLines(bars, duration);
  if (!lines.length) return { s, e };
  let i = nearest(lines, s), k = nearest(lines, e);
  if (k <= i) { // shorter than a bar: take the bar its middle is in
    i = Math.min(lines.length - 2, Math.max(0, lines.findLastIndex((x) => x <= (s + e) / 2)));
    k = i + 1;
  }
  return { s: lines[i], e: lines[k] };
}

/** One edge ('s' or 'e') dragged to `t`: it steps from bar line to bar line and never crosses the other edge. */
export function moveEdge(range, edge, t, bars, duration) {
  const lines = barLines(bars, duration);
  if (!lines.length) {
    return edge === 's' ? { s: clamp(t, 0, range.e - MIN_LEN), e: range.e } : { s: range.s, e: clamp(t, range.s + MIN_LEN, duration) };
  }
  const { s, e } = snapRange(range, bars, duration);
  const open = lines.filter((x) => (edge === 's' ? x < e : x > s));
  const to = open[nearest(open, t)];
  return edge === 's' ? { s: to, e } : { s, e: to };
}

/** The whole range dragged by `delta` seconds; it keeps its number of bars. */
export function moveBlock(range, delta, bars, duration) {
  const lines = barLines(bars, duration);
  if (!lines.length) {
    const s = clamp(range.s + delta, 0, duration - (range.e - range.s));
    return { s, e: s + range.e - range.s };
  }
  const r = snapRange(range, bars, duration);
  const n = lines.indexOf(r.e) - lines.indexOf(r.s);
  const i = Math.min(nearest(lines, r.s + delta), lines.length - 1 - n);
  return { s: lines[i], e: lines[i + n] };
}

/** What a border sits on: "1:23 · bar 42" for a start, "1:45 · end of bar 49" for an end; the time alone when there are no bars. */
export function edgeLabel(t, edge, bars) {
  if (!bars?.length) return fmt(t);
  if (edge === 's') {
    const i = bars.findLastIndex((b) => b <= t + EDGE);
    return `${fmt(t)} · ${i < 0 ? 'before bar 1' : `bar ${i + 1}`}`;
  }
  const n = bars.filter((b) => b < t - EDGE).length;
  return `${fmt(t)} · ${n ? `end of bar ${n}` : 'before bar 1'}`;
}

export function createSkips({ player, bars = () => [], onChange = () => {} }) {
  let id = null;
  let pending = null; // start marked with From, waiting for To here
  let previewRange = null;

  const seekLayer = el('div', { className: 'mk sk-seek' });
  const laneLayer = el('div', { className: 'mk mk-lane sk-lane' });
  $('seek').prepend(seekLayer);
  $('lane-col').insertBefore(laneLayer, $('playhead'));

  const pct = (t) => `${Math.min(100, Math.max(0, (t / player.duration) * 100))}%`;
  const snap = (r) => snapRange(r, bars(), player.duration);
  let drag = null; // { idx, part: 's' | 'e' | 'all', s, e } while a block or one of its borders is being dragged

  /** Drag a border ('s', 'e') or the whole block ('all'). The marks are redrawn on every step, so the window follows the pointer, not the mark. */
  function grab(node, bar, idx, part) {
    node.addEventListener('pointerdown', (e) => {
      if (!player.duration || e.button || (part === 'all' && e.shiftKey)) return; // Shift-drag marks a new stretch, also from inside this one
      const base = player.skips[idx];
      if (!base) return;
      e.stopPropagation();
      e.preventDefault();
      const at = (ev) => {
        const r = bar.getBoundingClientRect();
        return clamp((ev.clientX - r.left) / r.width, 0, 1) * player.duration;
      };
      const x0 = e.clientX, from = at(e);
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!drag && Math.abs(ev.clientX - x0) < 4) return; // still a click
        const r = part === 'all' ? moveBlock(base, at(ev) - from, bars(), player.duration) : moveEdge(base, part, at(ev), bars(), player.duration);
        drag = { idx, part, ...r };
        document.body.classList.add('sk-dragging');
        draw();
      };
      const end = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', end);
        removeEventListener('pointercancel', end);
        document.body.classList.remove('sk-dragging');
        const done = drag;
        drag = null;
        if (ev.type === 'pointercancel') { draw(); return; }
        if (!done) { player.seek(at(ev)); return; } // a plain click still seeks, on a border too: one sits right at 0:00 when the opening is skipped
        // the song or its skips may have changed under the drag (another song opened, a sync)
        if (player.skips[idx]?.s !== base.s || player.skips[idx]?.e !== base.e) { draw(); return; }
        setRanges(player.skips.map((r, k) => (k === idx ? { s: done.s, e: done.e } : r)));
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', end);
      addEventListener('pointercancel', end);
    });
  }

  function mark(layer, r, cls, idx = -1) {
    const m = el('i', { className: cls, title: `Skipped · ${fmt(r.s)}–${fmt(r.e)} (drag to move, drag the borders to resize)` });
    m.style.left = pct(r.s);
    m.style.width = `${Math.max(0, ((r.e - r.s) / player.duration) * 100)}%`;
    if (idx >= 0) {
      const bar = layer.parentElement;
      const hl = el('span', { className: 'sk-h l', title: 'Drag to change where the skip starts' });
      const hr = el('span', { className: 'sk-h r', title: 'Drag to change where the skip ends' });
      grab(m, bar, idx, 'all');
      grab(hl, bar, idx, 's');
      grab(hr, bar, idx, 'e');
      m.append(hl, hr);
    }
    layer.append(m);
  }
  /** Song time and bar over the border being moved; both borders when the block moves, joined so they never overlap. */
  function tip(layer, r, part) {
    const text = [part !== 'e' && edgeLabel(r.s, 's', bars()), part !== 's' && edgeLabel(r.e, 'e', bars())].filter(Boolean).join(' – ');
    const n = el('span', { className: 'sk-tip', textContent: text });
    layer.append(n);
    const half = n.offsetWidth / 2;
    n.style.left = `clamp(${half}px, ${pct(part === 's' ? r.s : part === 'e' ? r.e : (r.s + r.e) / 2)}, calc(100% - ${half}px))`;
  }
  function draw() {
    seekLayer.replaceChildren();
    laneLayer.replaceChildren();
    if (!player.duration || !id) return;
    player.skips.forEach((orig, i) => {
      const r = drag?.idx === i ? drag : orig;
      mark(seekLayer, r, 'sk-range', i);
      mark(laneLayer, r, 'sk-range', i);
    });
    if (previewRange) { mark(seekLayer, previewRange, 'sk-range preview'); mark(laneLayer, previewRange, 'sk-range preview'); }
    const live = drag ?? (previewRange && { ...previewRange, part: 'all' });
    if (live) { tip(seekLayer, live, live.part); tip(laneLayer, live, live.part); }
  }

  function renderPanel() {
    const list = $('skip-list');
    const ranges = player.skips;
    $('skip-clear').hidden = !ranges.length;
    $('skip-b').disabled = pending == null;
    $('skip-a').classList.toggle('active', pending != null);
    $('skip-a').textContent = pending != null ? `From ${fmt(pending)}` : 'From';
    list.replaceChildren(...ranges.map((r, i) => {
      const inS = el('input', { type: 'text', className: 'skip-in', value: fmt(r.s), 'aria-label': 'Skip start time', title: 'Start time (m:ss)' });
      const inE = el('input', { type: 'text', className: 'skip-in', value: fmt(r.e), 'aria-label': 'Skip end time', title: 'End time (m:ss)' });
      const apply = () => {
        // an untouched field keeps its exact time: the text only shows whole seconds
        const ns = inS.value === fmt(r.s) ? r.s : parseTime(inS.value), ne = inE.value === fmt(r.e) ? r.e : parseTime(inE.value);
        if (ns == null || ne == null || Math.abs(ne - ns) < MIN_LEN) { inS.value = fmt(r.s); inE.value = fmt(r.e); return; }
        const next = ranges.map((x, k) => (k === i ? snap({ s: Math.min(ns, ne), e: Math.max(ns, ne) }) : x));
        setRanges(next);
      };
      for (const inp of [inS, inE]) {
        inp.addEventListener('change', apply);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } e.stopPropagation(); });
      }
      const b = el('button', { type: 'button', className: 'skip-x', textContent: '✕', title: 'Remove this skip', 'aria-label': `Remove skip ${fmt(r.s)} to ${fmt(r.e)}` });
      b.addEventListener('click', () => setRanges(ranges.filter((_, k) => k !== i)));
      return el('div', { className: 'skip-row' },
        el('span', { className: 'skip-times' }, inS, '–', inE),
        el('span', { className: 'muted' }, fmt(r.e - r.s)),
        b);
    }));
    const cut = totalCut(ranges);
    $('skip-note').textContent = !ranges.length
      ? 'Right-click a section above the seek bar to skip or loop it (Shift-click picks several), or Shift-drag on the seek bar.'
      : `Skips cut ${fmt(cut)} — the clock shows ${fmt(editedDuration(ranges, player.duration))} of ${fmt(player.duration)}. Drag a block or its borders on the seek bar, or edit times above. Borders stay on bar lines.`;
  }

  function commit() {
    draw();
    renderPanel();
    onChange(player.skips.map((r) => ({ ...r })));
  }
  function setRanges(next) {
    player.setSkips(normalizeSkips(next, player.duration));
    commit();
  }

  $('skip-a').addEventListener('click', () => {
    pending = player.position;
    renderPanel();
  });
  $('skip-b').addEventListener('click', () => {
    if (pending == null) return;
    const to = player.position, from = pending;
    pending = null;
    if (Math.abs(to - from) >= MIN_LEN) setRanges([...player.skips, snap({ s: Math.min(from, to), e: Math.max(from, to) })]);
    else renderPanel();
  });
  $('skip-clear').addEventListener('click', () => { pending = null; setRanges([]); });

  player.addEventListener('skips', () => { draw(); renderPanel(); });
  document.addEventListener('markers:change', () => renderPanel());

  return {
    /** Ranges as stored in the song's setup: plain {s, e} list. */
    ranges: () => player.skips.map((r) => ({ ...r })),
    editedDuration: () => editedDuration(player.skips, player.duration),
    editedPosition: (pos) => editedPosition(player.skips, pos),
    /** Adopt a song's skips (from its setup; omitted keeps the player's, e.g. when coming back from the mini player). */
    open(songId, ranges) {
      id = songId;
      pending = null;
      if (ranges !== undefined) player.setSkips(normalizeSkips(ranges, player.duration));
      draw();
      renderPanel();
    },
    close() {
      id = null;
      pending = null;
      previewRange = null;
      seekLayer.replaceChildren();
      laneLayer.replaceChildren();
      renderPanel();
    },
    /** Take the skips another device saved for the open song; nothing is sent back. */
    adopt(ranges) { if (id && !drag) player.setSkips(normalizeSkips(ranges, player.duration)); },
    /** Add one marked stretch (Shift-drag on the seek bar); too short a drag is ignored. */
    addRange(s, e) {
      if (!id || Math.abs(e - s) < MIN_LEN) return;
      setRanges([...player.skips, snap({ s: Math.min(s, e), e: Math.max(s, e) })]);
    },
    /** True when `[s, e]`, taken in whole bars, is covered by a skipped stretch. Skips saved before bars were used match as they are. */
    isSkipped(s, e) {
      const covers = (a) => player.skips.some((r) => r.s <= a.s + 0.05 && r.e >= a.e - 0.05);
      return covers({ s, e }) || covers(snap({ s, e }));
    },
    /** Skip every one of `list` ({s, e}), or play them all again: skips that only partly cover them are cut, not dropped. */
    setSkipped(list, on) {
      if (!id) return;
      let next = player.skips;
      for (const { s: a, e: b } of list.map(snap)) {
        if (on) { next = [...next, { s: a, e: b }]; continue; }
        next = next.flatMap((r) => {
          if (r.e <= a + 0.05 || r.s >= b - 0.05) return [r];
          return [...(r.s < a - 0.05 ? [{ s: r.s, e: a }] : []), ...(r.e > b + 0.05 ? [{ s: b, e: r.e }] : [])];
        });
      }
      setRanges(next);
    },
    /** Show the stretch being dragged on the scale, or clear it with null. */
    preview(range) {
      previewRange = range && Math.abs(range.e - range.s) >= MIN_LEN ? snap(range) : null;
      draw();
    },
  };
}
