// Ctrl+scroll (Cmd+scroll on macOS) changes the page scale instead of scrolling.

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const NOTCH = 60; // px of scroll per step: one click of a mouse wheel is about 100, a trackpad sends many small moves

/** Calls `step(1)` to enlarge and `step(-1)` to shrink, at most one step per wheel event. */
export function onScaleWheel(step, target = window) {
  let sum = 0, at = 0;
  target.addEventListener('wheel', (e) => {
    if (!(MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) return;
    e.preventDefault();
    e.stopPropagation(); // the panes would take it for a scroll by hand and stop following the song
    const now = e.timeStamp;
    if (now - at > 400) sum = 0;
    at = now;
    sum += (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1); // Shift turns the wheel sideways
    if (Math.abs(sum) < NOTCH) return;
    step(sum < 0 ? 1 : -1);
    sum = 0;
  }, { passive: false, capture: true });
}
