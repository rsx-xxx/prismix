// Pure helpers for the lyrics, chord and tab views: no DOM, so node can test them.
// `structure.json` counts bars and chords in beats; `beats` maps a beat number to seconds.

const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const SUFFIX = {
  maj: '', min: 'm', 7: '7', maj7: 'maj7', min7: 'm7', dim: 'dim', aug: 'aug', sus2: 'sus2', sus4: 'sus4',
  min6: 'm6', maj6: '6', dim7: 'dim7', m7b5: 'm7♭5', mmaj7: 'mMaj7',
};
const mod12 = (n) => ((n % 12) + 12) % 12;

/** Flat or sharp spelling for a key: flats for the flat side of the circle of fifths. */
export function useFlats(key) {
  if (!key || typeof key.tonic !== 'number') return false;
  const minor = key.mode === 'minor';
  const major = minor ? mod12(key.tonic + 3) : key.tonic; // relative major
  return [5, 10, 3, 8, 1].includes(major); // F, Bb, Eb, Ab, Db
}

export function chordName(c, flats = false) {
  return (flats ? FLAT : SHARP)[mod12(c.r)] + (SUFFIX[c.q] ?? '');
}

/** Hue for a chord pill, by root round the circle of fifths. */
export const chordHue = (c) => ((mod12(c.r) * 7) % 12) * 30 + 20;

/**
 * The analyser can hand back the same chord twice, a one-beat blip between two equal chords, or a change a hair
 * before the bar line. Fold those so a chord is written once, where it really starts.
 */
export function tidyChords(st) {
  const same = (a, b) => a && b && a.r === b.r && a.q === b.q;
  let cs = (st.chords || []).map((c) => ({ ...c }));
  cs = cs.filter((c, i) => !(c.d <= 1 && same(cs[i - 1], cs[i + 1])));
  const out = [];
  for (const c of cs) {
    const p = out.at(-1);
    if (same(p, c) && c.b - (p.b + p.d) <= 0.75) p.d = c.b + c.d - p.b; else out.push(c);
  }
  for (const c of out) {
    const nb = st.bars.find((b) => b > c.b);
    if (nb != null && nb - c.b <= 0.5 && c.d - (nb - c.b) >= 0.5) { c.d -= nb - c.b; c.b = nb; }
  }
  return out;
}

/** Seconds at a (fractional) beat number, extrapolating past either end. */
export function beatSecOf(beats) {
  const b = beats;
  return (x) => {
    if (!b?.length) return 0;
    if (b.length < 2) return b[0] + x;
    if (x <= 0) return b[0] + x * (b[1] - b[0]);
    if (x >= b.length - 1) return b.at(-1) + (x - b.length + 1) * (b.at(-1) - b.at(-2));
    const i = Math.floor(x);
    return b[i] + (b[i + 1] - b[i]) * (x - i);
  };
}

/** Median bar length in beats. */
export function beatsPerBar(bars) {
  const d = bars.slice(1).map((b, i) => b - bars[i]).sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : 4;
}

/** Index of the last element of the sorted `times` that is <= t; -1 before the first. */
export function floorIndex(times, t) {
  let lo = 0, hi = times.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Everything the views need from the three published files; any of them may be missing. */
export function prepare({ structure, lyrics, tab }) {
  const out = { structure: null, lyrics: lyrics?.lines?.length ? lyrics : null, tab: tab?.found ? tab : null };
  if (structure?.bars?.length && structure?.beats?.length) {
    const beatSec = beatSecOf(structure.beats);
    out.structure = structure;
    out.beatSec = beatSec;
    out.barT = structure.bars.map(beatSec);
    out.chords = tidyChords(structure);
    out.flats = useFlats(structure.key);
    out.bpb = beatsPerBar(structure.bars);
  }
  if (out.tab) {
    for (const [k, p] of Object.entries(out.tab.tracks || {})) p.kind ||= k.replace(/\d+$/, '');
    if (!out.structure || !Object.keys(out.tab.tracks || {}).length) out.tab = null;
  }
  return out;
}

export const KINDS = ['guitar', 'bass', 'keys', 'drums', 'other'];

/** Part keys of a tab, grouped by kind in a stable order. */
export function partsOf(tab) {
  const keys = Object.keys(tab?.tracks || {});
  return KINDS.flatMap((k) => keys.filter((key) => tab.tracks[key].kind === k));
}

export const DRUM_LANES = 4;
export const drumLane = (m) => ([35, 36].includes(m) ? 3 : [37, 38, 39, 40].includes(m) ? 2 : [41, 43, 45, 47, 48, 50].includes(m) ? 1 : 0);
export const drumMark = (m) => (m === 46 ? 'o' : drumLane(m) === 0 ? 'x' : '●');

/** Recording bar -> tab bar, for the bars the tab covers, and the span of recording bars worth showing. */
export function tabSpan(tab, part, barCount) {
  const of = new Map();
  (tab.map || []).forEach((j, i) => { if (j != null && !of.has(j) && i < part.bars.length) of.set(j, i); });
  const keys = [...of.keys()];
  if (!keys.length) return { of, from: 0, to: -1 };
  return { of, from: Math.max(0, Math.min(...keys) - 1), to: Math.min(barCount - 1, Math.max(...keys) + 1) };
}
