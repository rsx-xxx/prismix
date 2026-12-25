// Eased scrolling for inner panes. Native smooth scrolling restarts on every call and overshoots when lines change quickly.

const running = new WeakMap();

export function cancelGlide(box) {
  cancelAnimationFrame(running.get(box));
  running.delete(box);
}

/** Ease `box` to scrollTop `top` (clamped), over a duration that grows with the distance. */
export function glide(box, top) {
  top = Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight));
  const from = box.scrollTop, dist = top - from;
  cancelGlide(box);
  if (Math.abs(dist) < 2) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { box.scrollTop = top; return; }
  const ms = Math.min(700, 260 + Math.abs(dist) * 0.7), t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms);
    box.scrollTop = from + dist * (1 - (1 - p) ** 3);
    if (p < 1) running.set(box, requestAnimationFrame(step)); else running.delete(box);
  };
  running.set(box, requestAnimationFrame(step));
}

/** The page scale among `known` that explains a measured rect/layout ratio; the ratio itself when none does. Layout heights are
 *  whole pixels, so the raw ratio is slightly off, and over a tab thousands of pixels long that would add up. */
export const pickScale = (ratio, known) => known.find((z) => z > 0 && Math.abs(ratio - z) < 0.015 * z) ?? ratio;

/** Rect pixels per scrollTop pixel of `box`. With a page scale (CSS zoom) Chromium reports rects zoomed but scrollTop and
 *  clientHeight unzoomed; other engines may report both the same way, so it is measured. */
export function scaleOf(box) {
  const h = box.offsetHeight;
  if (!h) return 1;
  return pickScale(box.getBoundingClientRect().height / h, [1, box.currentCSSZoom, parseFloat(document.documentElement.style.zoom)]);
}

/** The strip of the window between the top bar and the dock, in rect pixels. */
export function openArea() {
  const dock = document.getElementById('dock'), bar = document.querySelector('.topbar');
  const top = bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  return { top, bottom: Math.min(innerHeight, dock && !dock.hidden ? dock.getBoundingClientRect().top : innerHeight) };
}

/** The part of `box` actually on screen (the page may be scrolled, topbar/dock cover edges): { top, height } in box pixels. */
export function visible(box) {
  const r = box.getBoundingClientRect(), k = scaleOf(box), area = openArea();
  const top = Math.max(r.top, area.top), bottom = Math.min(r.bottom, area.bottom);
  if (bottom - top < 120) return { top: 0, height: box.clientHeight };
  return { top: (top - r.top) / k, height: (bottom - top) / k };
}

/** Where, in box pixels, the follow anchor (0..1 of what is on screen) sits. */
export function anchorAt(box, frac) {
  const v = visible(box);
  return v.top + v.height * frac;
}

/** One screen height (rect pixels) for two side-by-side panes: the follow anchor over the part of both that is on screen. */
export function sharedAnchor(boxes, frac) {
  const spans = boxes.map((b) => { const r = b.getBoundingClientRect(), v = visible(b), k = scaleOf(b); return [r.top + v.top * k, r.top + (v.top + v.height) * k]; });
  const top = Math.max(...spans.map((x) => x[0])), bottom = Math.min(...spans.map((x) => x[1]));
  return bottom - top < 120 ? null : top + (bottom - top) * frac;
}
const anchorFor = (box, shared, frac) => (shared == null ? anchorAt(box, frac) : (shared - box.getBoundingClientRect().top) / scaleOf(box));

/** Where `node` sits inside the scrolled `box`, in box pixels, independent of offsetParent and of any zoom. */
export const offsetIn = (box, node) => (node.getBoundingClientRect().top - box.getBoundingClientRect().top) / scaleOf(box);
/** The middle of `node` in the scrolled content of `box`. */
export const middleIn = (box, node) => offsetIn(box, node) + box.scrollTop + node.getBoundingClientRect().height / 2 / scaleOf(box);

const holds = new WeakMap();
/** One "the user is reading elsewhere" switch for all panes of a player: a scroll by hand stops the following in every pane.
 *  It comes back once playback has run for `ms`, on play, on a seek or on Follow; on pause the text stays where it was left. */
export function holdFor(player) {
  if (holds.has(player)) return holds.get(player);
  let on = false, until = 0, was = false;
  const hold = {
    grab(ms = 6000) { until = Date.now() + ms; on = true; },
    release() { on = false; },
    held() { if (on && player.playing && Date.now() >= until) on = false; return on; },
  };
  player.addEventListener('seek', hold.release);
  player.addEventListener('state', () => { if (player.playing && !was) hold.release(); was = player.playing; });
  holds.set(player, hold);
  return hold;
}

/** Piecewise-linear lookup over ascending anchors: the `to` value at `v` of `from`; null with fewer than two anchors. */
function lookup(points, from, to, v) {
  if (points.length < 2) return null;
  if (v <= points[0][from]) return points[0][to];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (v <= b[from]) return b[from] === a[from] ? b[to] : a[to] + ((v - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
  }
  return points.at(-1)[to];
}
export const yToT = (points, y) => lookup(points, 'y', 't', y);
export const tToY = (points, t) => lookup(points, 't', 'y', t);

/** The y of the last anchor that has started by `t` (steps, never drifts between anchors); the first anchor before any; null if none. */
export function stepY(points, t) {
  let y = points[0]?.y ?? null;
  for (const p of points) { if (p.t <= t) y = p.y; else break; }
  return y;
}

const aimed = new WeakMap();
/** Teleprompter move: the current line owns one fixed spot and the box stays put; when the next line's time comes it
 *  eases (~0.4 s) up into that spot. A box not aimed yet (first frame, after a seek or a manual scroll) jumps, unless `soft`. */
export function settle(box, want, soft = false) {
  want = Math.round(Math.max(0, Math.min(want, box.scrollHeight - box.clientHeight)));
  const was = aimed.get(box);
  if (was != null && Math.abs(want - was) <= 2 && (running.has(box) || Math.abs(want - box.scrollTop) <= 2)) return;
  aimed.set(box, want);
  const d = Math.abs(want - box.scrollTop);
  if (was == null && d > 40 && !soft || d > 900 || matchMedia('(prefers-reduced-motion: reduce)').matches) { cancelGlide(box); box.scrollTop = want; return; }
  if (d < 1) return;
  cancelGlide(box);
  const from = box.scrollTop, t0 = performance.now(), ms = 360;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms);
    box.scrollTop = from + (want - from) * (1 - (1 - p) ** 3);
    if (p < 1) running.set(box, requestAnimationFrame(step)); else running.delete(box);
  };
  running.set(box, requestAnimationFrame(step));
}
/** True while `box` is mid-glide. */
export const gliding = (box) => running.has(box);
/** Forget the aim (manual scroll, pane hidden) so the next settle() re-seats the box. */
export const unaim = (box) => aimed.delete(box);

/**
 * Scroll two panes together by song time: wheel one and the other lands on the same moment.
 * A pane is { root (stable ancestor), box() (the scroller), track() -> [{y, t}] in content pixels,
 * hold() (stop auto-following for a while), active(), anchor (0..1 of its height) }.
 */
export function linkScroll(a, b) {
  let driver = null, until = 0;
  const arm = (pane) => () => { driver = pane; until = Date.now() + 800; };
  for (const pane of [a, b]) for (const t of ['wheel', 'touchmove', 'pointerdown']) pane.root.addEventListener(t, arm(pane), { passive: true, capture: true });
  const drive = (from, to) => from.root.addEventListener('scroll', (e) => {
    if (driver !== from || Date.now() > until || e.target !== from.box() || !from.active() || !to.active()) return;
    until = Date.now() + 800;
    const src = from.box(), dst = to.box(), sh = sharedAnchor([src, dst], from.anchor);
    const t = yToT(from.track(), src.scrollTop + anchorFor(src, sh, from.anchor));
    const y = t == null ? null : tToY(to.track(), t);
    if (y == null) return;
    to.hold();
    cancelGlide(dst);
    dst.scrollTop = y - anchorFor(dst, sh, to.anchor);
  }, { passive: true, capture: true });
  drive(a, b);
  drive(b, a);
}

/** True while two side-by-side panes are driven together, so each pane's own auto-centering stays out of the way. */
export const LEAD = 0.35; // s: same lead the lyrics use to light a line, so the move and the highlight coincide
export const ROW_LEAD = 0.12; // s: tabs and chords are played to the end of the row, so it moves away only as the next one begins
export const lockstep = { on: false };

/**
 * Keep two side-by-side panes on the same moment while playing: the current lyric line and the current chord bar sit at
 * the same height. Panes also need following() (false after a manual scroll). Returns follow(pos), called every frame.
 */
export function linkFollow(a, b, player) {
  const cache = new Map();
  const track = (pane) => {
    const box = pane.box(), key = `${box.scrollHeight}/${box.clientHeight}/${box.firstElementChild?.className}/${box.firstElementChild?.childElementCount}`;
    const hit = cache.get(pane);
    if (hit?.key === key) return hit.points;
    const points = pane.track();
    cache.set(pane, { key, points });
    return points;
  };
  const beside = () => Math.abs(a.root.getBoundingClientRect().top - b.root.getBoundingClientRect().top) < 60;
  return function follow(pos) {
    const on = a.active() && b.active() && a.following() && b.following() && beside();
    lockstep.on = on;
    if (!on) { unaim(a.box()); unaim(b.box()); return; }
    const sh = sharedAnchor([a.box(), b.box()], a.anchor);
    for (const pane of [a, b]) {
      const box = pane.box(), y = pane.currentY?.(pos) ?? stepY(track(pane), pos + LEAD);
      if (y == null) continue;
      settle(box, y - anchorFor(box, sh, pane.anchor)); // each pane's current line holds one spot; the next eases into it
    }
  };
}
