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
  panes.style.setProperty('--pane-h', '100px'); // collapse the panes: what is left of each block is its own chrome
  const chrome = Math.max(...blocks.map((b) => b.offsetHeight - 100), 0);
  const top = document.querySelector('.topbar')?.getBoundingClientRect().height || 0;
  const dock = $('dock')?.hidden ? 0 : $('dock')?.offsetHeight || 0;
  const room = innerHeight - top - dock - chrome - GAP;
  const h = Math.round(Math.min(MAX, Math.max(MIN, room)));
  panes.style.setProperty('--pane-h', `${h}px`);
  if (was !== `${h}px`) document.dispatchEvent(new Event('panes:fit'));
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
