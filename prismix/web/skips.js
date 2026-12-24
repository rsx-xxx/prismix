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
  function mark(layer, r, cls) {
    const m = el('i', { className: cls, title: `Skipped · ${fmt(r.s)}–${fmt(r.e)}` });
    m.style.left = pct(r.s);
    m.style.width = `${Math.max(0, ((r.e - r.s) / player.duration) * 100)}%`;
    layer.append(m);
  }
  function draw() {
    seekLayer.replaceChildren();
    laneLayer.replaceChildren();
    if (!player.duration || !id) return;
    for (const r of player.skips) { mark(seekLayer, r, 'sk-range'); mark(laneLayer, r, 'sk-range'); }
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
      const b = el('button', { type: 'button', className: 'skip-x', textContent: '✕', title: 'Remove this skip', 'aria-label': `Remove skip ${fmt(r.s)} to ${fmt(r.e)}` });
      b.addEventListener('click', () => setRanges(ranges.filter((_, k) => k !== i)));
      return el('div', { className: 'skip-row' },
        el('span', { className: 'skip-times' }, `${fmt(r.s)}–${fmt(r.e)}`),
        el('span', { className: 'muted' }, fmt(r.e - r.s)),
        b);
    }));
    const secs = $('skip-sections');
    const sections = getSections();
    secs.replaceChildren(...sections.map((s) => {
      const hit = ranges.find((r) => Math.abs(r.s - s.start) < 0.05 && Math.abs(r.e - s.end) < 0.05);
      const b = el('button', { type: 'button', className: hit ? 'btn small active' : 'btn small ghost', textContent: hit ? 'Skipped' : 'Skip', title: hit ? `Play ${s.label} again` : `Skip the whole ${s.label.toLowerCase()}` });
      b.addEventListener('click', () => hit
        ? setRanges(ranges.filter((r) => r !== hit))
        : setRanges([...ranges, { s: s.start, e: s.end }]));
      return el('div', { className: 'skip-row' },
        el('span', { className: 'skip-times' }, s.label),
        el('span', { className: 'muted' }, `${fmt(s.start)}–${fmt(s.end)}`),
        b);
    }));
    secs.hidden = !sections.length;
    const cut = totalCut(ranges);
    $('skip-note').textContent = !ranges.length
      ? 'Mark a stretch with From / To here, Shift-drag on the seek bar, or skip a whole section above.'
      : `Skips cut ${fmt(cut)} — the clock shows ${fmt(editedDuration(ranges, player.duration))} of ${fmt(player.duration)}.`;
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
    /** Show the stretch being dragged on the scale, or clear it with null. */
    preview(range) {
      previewRange = range && Math.abs(range.e - range.s) >= MIN_LEN ? range : null;
      draw();
    },
  };
}
