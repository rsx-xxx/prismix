// Two page-scroll manners for the song view.
//
// 1. Settling onto the lyrics/chords/tabs block. When a scroll toward the block comes to rest with most of the block on screen but not all
//    of it, the page eases the last bit so the whole block is in view. It only finishes the move you were already making, only when the
//    block is mostly there and the step is short, and never while you are still scrolling, touching or reading.
// 2. Holding the page still while the instrument picker of the tab block is used: swapping a part redraws the block and must not
//    move the page. The scroll position is kept until you scroll yourself.

const $ = (id) => document.getElementById(id);
const REST = 200; // ms without scrolling before the page counts as at rest
const SEEN = 0.3; // the block must be at least this much on screen (of the area it could fill) for the page to help
const REACH = 0.45; // the step is never longer than this part of the visible area

/**
 * How far to scroll (positive: down) so the block is wholly in the area between the top bar and the dock; 0 when it should be left alone.
 * `dir` is the way the page was last scrolled (1 down, -1 up).
 */
export function snapDelta({ top, bottom, areaTop, areaBottom, dir }) {
  const area = areaBottom - areaTop;
  if (area <= 0 || bottom <= top) return 0;
  const tol = 3;
  const cutTop = top < areaTop - tol, cutBottom = bottom > areaBottom + tol;
  if (!cutTop && !cutBottom) return 0; // already wholly in view
  const seen = Math.min(bottom, areaBottom) - Math.max(top, areaTop);
  if (seen < Math.min(bottom - top, area) * SEEN) return 0; // mostly elsewhere: the page is being used for something else
  let d = 0;
  if (dir > 0 && cutBottom) d = Math.max(0, Math.min(bottom - areaBottom, top - areaTop)); // scrolling down into it: bring up the rest (never past its top)
  else if (dir < 0 && cutTop) d = top - areaTop; // scrolling up into it: bring down its head
  if (Math.abs(d) < tol || Math.abs(d) > area * REACH) return 0;
  return d;
}

/**
 * How far to scroll so the pane being followed (`top`..`bottom`) is wholly in the area; 0 when it already is. The whole block, with its
 * header, is brought in when it fits; otherwise the pane itself is put in the middle.
 */
export function seatDelta({ top, bottom, blockTop, blockBottom, areaTop, areaBottom }) {
  const area = areaBottom - areaTop, tol = 4;
  if (area <= 0 || bottom <= top) return 0;
  const fits = bottom - top <= area;
  if (fits ? top >= areaTop - tol && bottom <= areaBottom + tol : top <= areaTop + tol && bottom >= areaBottom - tol) return 0;
  const d = blockBottom - blockTop <= area + tol ? blockTop - areaTop : (top + bottom) / 2 - (areaTop + areaBottom) / 2;
  return Math.abs(d) < tol ? 0 : d;
}

export function watchSnap() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let last = scrollY, dir = 0, timer = 0, down = false, holdUntil = 0, hold = null;

  const area = () => {
    const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0;
    const dock = $('dock');
    const bottom = dock && !dock.hidden ? dock.getBoundingClientRect().top : innerHeight;
    return { areaTop: Math.max(0, top), areaBottom: Math.min(innerHeight, bottom) };
  };

  function rest() {
    const panes = $('panes');
    if (down || performance.now() < holdUntil || !panes || panes.offsetParent === null || !dir) return;
    if (document.querySelector('dialog[open]')) return;
    const r = panes.getBoundingClientRect();
    const d = snapDelta({ top: r.top, bottom: r.bottom, ...area(), dir });
    if (d) scrollBy({ top: d, behavior: reduce.matches ? 'auto' : 'smooth' });
    dir = 0;
  }

  document.addEventListener('page:seat', () => { holdUntil = performance.now() + 1500; dir = 0; });
  addEventListener('scroll', () => {
    const y = scrollY;
    if (y !== last) { dir = y > last ? 1 : -1; last = y; }
    clearTimeout(timer);
    timer = setTimeout(rest, REST);
  }, { passive: true });
  // a finger or a button held down (touch, a dragged scrollbar) is not at rest
  addEventListener('pointerdown', () => { down = true; }, { passive: true, capture: true });
  for (const ev of ['pointerup', 'pointercancel', 'blur']) addEventListener(ev, () => { down = false; clearTimeout(timer); timer = setTimeout(rest, REST); }, { passive: true, capture: true });

  // ── the instrument picker must not move the page ──
  const release = () => {
    if (!hold) return;
    clearTimeout(hold.timer);
    document.body.style.minHeight = hold.minHeight;
    removeEventListener('scroll', hold.onScroll);
    for (const ev of ['wheel', 'touchmove', 'keydown']) removeEventListener(ev, release, true);
    hold = null;
  };
  function keepPage() {
    release();
    const y = scrollY, minHeight = document.body.style.minHeight;
    document.body.style.minHeight = `${document.documentElement.scrollHeight}px`; // the page cannot get shorter while the block is redrawn
    const onScroll = () => { if (Math.abs(scrollY - y) > 0.5) scrollTo({ top: y, behavior: 'instant' }); };
    hold = { minHeight, onScroll, timer: setTimeout(release, 1800) }; // the notation draws for a moment after the click
    addEventListener('scroll', onScroll, { passive: true });
    for (const ev of ['wheel', 'touchmove', 'keydown']) addEventListener(ev, release, { capture: true, passive: true, once: true });
    holdUntil = performance.now() + 2200;
  }
  const picker = (e) => { if (e.target.closest?.('#tab-part, #tab-variant, #tab-tools')) keepPage(); };
  document.addEventListener('click', picker, true);
  document.addEventListener('change', picker, true);
}
