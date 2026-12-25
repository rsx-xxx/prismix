// Skipped stretches of a song: ranges the player jumps over while playing, marked on the seek bar and the stem
// lanes. A stretch is marked with From/To here at the playhead, by Shift-dragging on the seek bar, or by skipping a
// whole section (chorus, bridge, …) from the list. The transport clock shows the edited timeline: the position and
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

export function createSkips({ player, getSections = () => [], onChange = () => {} }) {
  let id = null;
  let pending = null; // start marked with From, waiting for To here
  let previewRange = null;

  const seekLayer = el('div', { className: 'mk sk-seek' });
  const laneLayer = el('div', { className: 'mk mk-lane sk-lane' });
  $('seek').prepend(seekLayer);
  $('lane-col').insertBefore(laneLayer, $('playhead'));

  const pct = (t) => `${Math.min(100, Math.max(0, (t / player.duration) * 100))}%`;
  let drag = null; // { idx, edge: 's' | 'e', s, e } while dragging a handle on the seek bar

  function attachHandle(h, idx, edge) {
    h.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (!player.duration) return;
      const base = player.skips[idx];
      if (!base) return;
      drag = { idx, edge, s: base.s, e: base.e };
      h.setPointerCapture(e.pointerId);
      const seek = $('seek');
      const at = (ev) => {
        const r = seek.getBoundingClientRect();
        return clamp((ev.clientX - r.left) / r.width, 0, 1) * player.duration;
      };
      const move = (ev) => {
        const t = at(ev);
        if (edge === 's') drag.s = Math.min(t, drag.e - MIN_LEN);
        else drag.e = Math.max(t, drag.s + MIN_LEN);
        draw();
      };
      const up = () => {
        h.removeEventListener('pointermove', move);
        const finished = drag;
        drag = null;
        if (!finished) return;
        const next = player.skips.map((r, k) => (k === finished.idx ? { s: finished.s, e: finished.e } : r));
        setRanges(next);
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up, { once: true });
      h.addEventListener('pointercancel', up, { once: true });
    });
  }

  function mark(layer, r, cls, idx = -1) {
    const m = el('i', { className: cls, title: `Skipped · ${fmt(r.s)}–${fmt(r.e)} (drag edges to adjust)` });
    m.style.left = pct(r.s);
    m.style.width = `${Math.max(0, ((r.e - r.s) / player.duration) * 100)}%`;
    if (idx >= 0) {
      const hl = el('span', { className: 'sk-h l', title: 'Drag to adjust skip start' });
      const hr = el('span', { className: 'sk-h r', title: 'Drag to adjust skip end' });
      attachHandle(hl, idx, 's');
      attachHandle(hr, idx, 'e');
      m.append(hl, hr);
    }
    layer.append(m);
  }
  function draw() {
    seekLayer.replaceChildren();
    laneLayer.replaceChildren();
    if (!player.duration || !id) return;
    player.skips.forEach((orig, i) => {
      const r = drag && drag.idx === i ? { s: drag.s, e: drag.e } : orig;
      mark(seekLayer, r, 'sk-range', i);
      mark(laneLayer, r, 'sk-range');
    });
    if (previewRange) { mark(seekLayer, previewRange, 'sk-range preview'); mark(laneLayer, previewRange, 'sk-range preview'); }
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
        const ns = parseTime(inS.value), ne = parseTime(inE.value);
        if (ns == null || ne == null || Math.abs(ne - ns) < MIN_LEN) { inS.value = fmt(r.s); inE.value = fmt(r.e); return; }
        const next = ranges.map((x, k) => (k === i ? { s: Math.min(ns, ne), e: Math.max(ns, ne) } : x));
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
      ? 'Right-click any section above the seek bar to skip or loop it, or Shift-drag on the seek bar.'
      : `Skips cut ${fmt(cut)} — the clock shows ${fmt(editedDuration(ranges, player.duration))} of ${fmt(player.duration)}. Drag edges on the seek bar or edit times above.`;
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
    setRanges([...player.skips, { s: Math.min(from, to), e: Math.max(from, to) }]);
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
    /** Add one marked stretch (Shift-drag on the seek bar); too short a drag is ignored. */
    addRange(s, e) {
      if (!id) return;
      setRanges([...player.skips, { s: Math.min(s, e), e: Math.max(s, e) }]);
    },
    /** True when `[s, e]` is covered by a skipped stretch. */
    isSkipped(s, e) {
      return player.skips.some((r) => r.s <= s + 0.05 && r.e >= e - 0.05);
    },
    /** Toggle skipping `[s, e]`: remove any skip covering it (splitting if needed), or add it. */
    toggleRange(s, e) {
      if (!id) return;
      const a = Math.min(s, e), b = Math.max(s, e);
      if (player.skips.some((r) => r.s <= a + 0.05 && r.e >= b - 0.05)) {
        const next = [];
        for (const r of player.skips) {
          if (r.e <= a + 0.05 || r.s >= b - 0.05) { next.push(r); continue; }
          if (r.s < a - 0.05) next.push({ s: r.s, e: a });
          if (r.e > b + 0.05) next.push({ s: b, e: r.e });
        }
        setRanges(next);
      } else {
        setRanges([...player.skips, { s: a, e: b }]);
      }
    },
    /** Show the stretch being dragged on the scale, or clear it with null. */
    preview(range) {
      previewRange = range && Math.abs(range.e - range.s) >= MIN_LEN ? range : null;
      draw();
    },
  };
}
