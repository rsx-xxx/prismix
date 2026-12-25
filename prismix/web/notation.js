// alphaTab (https://alphatab.net) draws the notation: a tab staff for guitar and bass, a standard staff for keys. This wrapper keeps it to
// what the Tabs view needs: load a score from alphaTex, tell where each bar landed, and paint a cursor.
// alphaTab shows a small "♪ alphaTab.net" credit above the first system of a long score; it must stay visible (see its attribution terms).
import * as alphaTab from './vendor/alphatab/alphaTab.min.mjs';
import { pitchHue, spell } from './theory.js';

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

// Chord names get a size of their own: that is how they are told from section names, tuning and other text in the drawing.
const CHORD_SIZE = 13.5;
const dark = () => {
  const theme = document.documentElement.dataset.theme;
  return theme ? theme !== 'light' : matchMedia('(prefers-color-scheme: dark)').matches;
};
const tint = (hue) => rgb(dark() ? `oklch(0.8 0.14 ${hue})` : `oklch(0.5 0.16 ${hue})`, dark() ? '#f4f4f5' : '#1a1a1a');

/** Colours the notes written with a sharp or a flat (from the key signature or beside the note) by their pitch. Naturals keep the ink, so the
 *  colour always means "a black key", and tab numbers are left alone. */
function paintAltered(score) {
  const { NoteStyle, NoteSubElement, Color } = alphaTab.model;
  for (const track of score.tracks) for (const staff of track.staves) {
    if (staff.isPercussion || !staff.showStandardNotation) continue;
    for (const bar of staff.bars) for (const voice of bar.voices) for (const beat of voice.beats) for (const note of beat.notes) {
      if (!spell(note.realValue, bar.keySignature).alter) continue;
      const c = Color.fromJson(tint(pitchHue(note.realValue)));
      note.style = new NoteStyle();
      note.style.colors.set(NoteSubElement.StandardNotationNoteHead, c);
      note.style.colors.set(NoteSubElement.StandardNotationAccidentals, c);
    }
  }
}

export function createNotation(host, { onRendered = () => {}, onError = () => {} } = {}) {
  const colors = () => {
    const onDark = dark();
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
        resources: { staffLineColor: line, barSeparatorColor: line, barNumberColor: line, mainGlyphColor: ink, secondaryGlyphColor: ink, scoreInfoColor: ink,
          elementFonts: new Map([[alphaTab.NotationElement.EffectChordNames, `bold ${CHORD_SIZE}px system-ui, sans-serif`]]) },
      },
      // no "TAB" clef at the start of every line: the fret numbers on six lines say it, and the tuning is written once at the top
      notation: { elements: new Map([[alphaTab.NotationElement.ScoreTitle, false], [alphaTab.NotationElement.ScoreSubTitle, false], [alphaTab.NotationElement.ScoreArtist, false], [alphaTab.NotationElement.GuitarTabsClef, false]]) },
    };
  };
  let api = null;
  let scale = 1;
  let tex = '';
  let hues = new Map(); // chord name -> hue
  let bounds = null;
  const cursor = document.createElement('div');
  cursor.className = 'at-cursor';
  // alphaTab has no colour setting for chord names, and draws its lines as they come into view: each new piece is coloured on arrival
  const paintChords = () => {
    if (!hues.size) return;
    for (const t of host.querySelectorAll('svg text:not([data-hue])')) {
      const hue = Math.abs(parseFloat(getComputedStyle(t).fontSize) - CHORD_SIZE * scale) < 0.2 ? hues.get(t.textContent.trim()) : undefined;
      t.dataset.hue = hue ?? '';
      if (hue !== undefined) t.style.fill = tint(hue);
    }
  };
  const drawn = new MutationObserver(paintChords);
  drawn.observe(host, { childList: true, subtree: true });
  const build = () => {
    api?.destroy();
    host.replaceChildren();
    host.append(cursor);
    api = new alphaTab.AlphaTabApi(host, settingsFor(scale));
    api.scoreLoaded.on(paintAltered);
    api.postRenderFinished.on(() => { paintChords(); bounds = api.renderer.boundsLookup; onRendered(); });
    api.error.on((e) => onError(e));
    if (tex) api.tex(tex);
  };
  const theme = new MutationObserver(() => { if (api && tex) build(); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (api && tex) build(); });

  return {
    /** `chords` maps a chord name to its hue. */
    load(text, scaleTo, chords = new Map()) {
      tex = text;
      hues = chords;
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
    destroy() { theme.disconnect(); drawn.disconnect(); api?.destroy(); api = null; host.replaceChildren(); },
  };
}
