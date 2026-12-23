// Sizes the lyrics, chords and tabs panes to the screen: whatever sits around a pane (its header, the block's padding, the top bar
// and the player dock) is measured, and the pane gets what is left, so the whole block is in view at once when it is scrolled to.
// The CSS --pane-h is the fallback until this has measured.

const $ = (id) => document.getElementById(id);
const MIN = 220, MAX = 1100, GAP = 14;

export function fitPanes() {
  const panes = $('panes');
  if (!panes || panes.offsetParent === null) return;
  const blocks = [...panes.children].filter((b) => b.classList.contains('block') && !b.hidden && b.offsetParent !== null && !b.classList.contains('fing-side'));
  if (!blocks.length) return;
  const was = panes.style.getPropertyValue('--pane-h');
  // What is around a pane, measured as it is (shrinking the panes to measure would shorten the page for a moment and the browser
  // would pull the scroll position up with it): a block's height minus its pane's height.
  const body = (b) => b.querySelector('.ly-body, .chart, .tab-body');
  const chrome = Math.max(...blocks.map((b) => (body(b) && body(b).offsetParent ? b.offsetHeight - body(b).offsetHeight : 0)), 0);
  // offsetHeight and CSS grid tracks are in unzoomed layout pixels.
  const zoom = parseFloat(document.documentElement.style.zoom) || 1;
  const top = document.querySelector('.topbar')?.offsetHeight || 0;
  const dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-h')) || $('dock')?.offsetHeight || 0; // the space kept for the dock, which does not shrink
  const room = innerHeight / zoom - top - dock - chrome - GAP;
  const h = Math.round(Math.min(MAX / Math.min(1, zoom), Math.max(MIN, room)));
  if (was === `${h}px` || Math.abs(parseFloat(was) - h) < 2) return; // already right: leave the page alone
  panes.style.setProperty('--pane-h', `${h}px`);
  document.dispatchEvent(new Event('panes:fit'));
}

export function watchPanes() {
  let queued = 0;
  const soon = () => { cancelAnimationFrame(queued); queued = requestAnimationFrame(fitPanes); };
  addEventListener('resize', soon);
  for (const ev of ['blocks:change', 'layout:change', 'tab:kind', 'lyrics:data', 'chords:change']) document.addEventListener(ev, soon);
  const dock = $('dock');
  if (dock && window.ResizeObserver) new ResizeObserver(soon).observe(dock);
  const panes = $('panes');
  if (panes && window.MutationObserver) new MutationObserver(soon).observe(panes, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  soon();
  return soon;
}
