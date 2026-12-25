// alphaTab (https://alphatab.net) draws the notation: a tab staff for guitar and bass, a standard staff for keys. This wrapper keeps it to
// what the Tabs view needs: load a score from alphaTex, tell where each bar landed, and paint a cursor.
// alphaTab shows a small "♪ alphaTab.net" credit above the first system of a long score; it must stay visible (see its attribution terms).
import * as alphaTab from './vendor/alphatab/alphaTab.min.mjs';

const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// alphaTab only parses hex and rgb(): the theme colours are oklch, so the browser turns them into pixels first
const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
const rgb = (color, fallback) => {
  px.canvas.width = px.canvas.height = 1;
  px.clearRect(0, 0, 1, 1);
  px.fillStyle = fallback;
  px.fillStyle = color;
  px.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = px.getImageData(0, 0, 1, 1).data;
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
};

export function createNotation(host, { onRendered = () => {}, onError = () => {} } = {}) {
  const colors = () => {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = document.documentElement.dataset.theme;
    const onDark = theme ? theme !== 'light' : dark;
    const c = (v) => alphaTab.model.Color.fromJson(v);
    return {
      ink: c(rgb(css('--text', css('--ink', '')), onDark ? '#f4f4f5' : '#1a1a1a')),
      line: c(rgb(css('--muted', css('--ink-2', '')), onDark ? '#a1a1aa' : '#5b5b66')),
    };
  };
  const settingsFor = (scale) => {
    const { ink, line } = colors();
    return {
      core: { engine: 'svg', useWorkers: false, fontDirectory: new URL('./vendor/alphatab/font/', import.meta.url).href, logLevel: 1 },
      player: { enablePlayer: false },
      display: {
        scale, layoutMode: alphaTab.LayoutMode.Page, barsPerRow: -1, padding: [6, 6, 6, 6],
        resources: { staffLineColor: line, barSeparatorColor: line, barNumberColor: line, mainGlyphColor: ink, secondaryGlyphColor: ink, scoreInfoColor: ink },
      },
      // no "TAB" clef at the start of every line: the fret numbers on six lines say it, and the tuning is written once at the top
      notation: { elements: new Map([[alphaTab.NotationElement.ScoreTitle, false], [alphaTab.NotationElement.ScoreSubTitle, false], [alphaTab.NotationElement.ScoreArtist, false], [alphaTab.NotationElement.GuitarTabsClef, false]]) },
    };
  };
  let api = null;
  let scale = 1;
  let tex = '';
  let bounds = null;
  const cursor = document.createElement('div');
  cursor.className = 'at-cursor';
  const build = () => {
    api?.destroy();
    host.replaceChildren();
    host.append(cursor);
    api = new alphaTab.AlphaTabApi(host, settingsFor(scale));
    api.postRenderFinished.on(() => { bounds = api.renderer.boundsLookup; onRendered(); });
    api.error.on((e) => onError(e));
    if (tex) api.tex(tex);
  };
  const theme = new MutationObserver(() => { if (api && tex) build(); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (api && tex) build(); });

  return {
    load(text, scaleTo) {
      tex = text;
      scale = scaleTo;
      bounds = null;
      build();
    },
    setScale(s) { if (s !== scale) { scale = s; if (tex) { bounds = null; build(); } } },
    ready: () => !!bounds && bounds.staffSystems?.length > 0,
    /** Every system's vertical span and the master bars it holds: [{ y, h, bars: [{ index, x, w }] }], in the host's pixels. */
    systems() {
      return (bounds?.staffSystems || []).map((s) => ({
        y: s.realBounds.y, h: s.realBounds.h,
        bars: s.bars.map((b) => ({ index: b.index, x: b.realBounds.x, w: b.realBounds.w })),
      }));
    },
    /** The master bar under a point of the host (pixels), or -1. */
    barAt(x, y) {
      for (const s of bounds?.staffSystems || []) {
        if (y < s.realBounds.y || y > s.realBounds.y + s.realBounds.h) continue;
        const b = s.bars.find((m) => x >= m.realBounds.x && x <= m.realBounds.x + m.realBounds.w);
        if (b) return b.index;
      }
      return -1;
    },
    /** The system (line of music) that holds bar `index`: { y, h } in the host's pixels, or null. */
    systemOf(index) {
      const s = (bounds?.staffSystems || []).find((x) => x.bars.some((b) => b.index === index));
      return s ? { y: s.realBounds.y, h: s.realBounds.h } : null;
    },
    /** Puts the cursor in bar `index`, `frac` (0..1) of the way through it. Returns the cursor's y within the host, or null. */
    place(index, frac) {
      for (const s of bounds?.staffSystems || []) {
        const b = s.bars.find((m) => m.index === index);
        if (!b) continue;
        const x = b.realBounds.x + Math.min(1, Math.max(0, frac)) * b.realBounds.w;
        cursor.style.cssText = `display:block;transform:translate(${x}px,${s.realBounds.y}px);height:${s.realBounds.h}px`;
        return { y: s.realBounds.y, h: s.realBounds.h };
      }
      cursor.style.display = 'none';
      return null;
    },
    destroy() { theme.disconnect(); api?.destroy(); api = null; host.replaceChildren(); },
  };
}
