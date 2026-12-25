// A part of the tab data -> alphaTex, the text alphaTab renders. Pure: no DOM, so it runs in tests too.
// Guitar and bass become a tab staff, keys and other pitched parts a standard-notation staff; drums are not handled here (null).

const SLOTS = 16; // slots per whole note: the grid the tab data is written on
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (m) => `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;

// Lengths in slots alphaTex can write: [slots, duration, dotted]
const LENGTHS = [[24, 1, true], [16, 1, false], [12, 2, true], [8, 2, false], [6, 4, true], [4, 4, false], [3, 8, true], [2, 8, false], [1, 16, false]];

/** `slots` of music as one or more beats' lengths, longest first (the first one is the sounding note, the rest are rests or ties). */
export function split(slots) {
  const out = [];
  while (slots > 0) {
    const l = LENGTHS.find(([n]) => n <= slots);
    out.push(l);
    slots -= l[0];
  }
  return out;
}

const beatTag = ([, dur, dotted], fx = []) => {
  const all = dotted ? ['d', ...fx] : fx;
  return `.${dur}${all.length ? `{${all.join(' ')}}` : ''}`;
};
const restOf = (slots) => split(slots).map((l) => `r${beatTag(l)}`);

function timeSig(len) {
  const slots = Math.round(len * SLOTS);
  for (const den of [4, 8, 16]) {
    const per = SLOTS / den;
    if (slots % per === 0) return [slots / per, den];
  }
  return [slots, SLOTS];
}

const KS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']; // major key by fifths, -7..7
const MIDDLE_C = 60; // the hands split here on a grand staff

/** A guitar or bass part as a piano plays it: the same sounding notes on a keys part, without what only strings can do. */
export function pianoPart(part) {
  const bars = part.bars.map((b) => ({
    ...b,
    n: b.n.flatMap(([pos, dur, notes]) => {
      const seen = new Set();
      const keep = notes.filter(([s, f, flags = '']) => {
        const m = part.tuning[s] + f;
        if (flags.includes('x') || !Number.isFinite(m) || seen.has(m)) return false; // a dead note has no pitch; two strings in unison are one key
        seen.add(m);
        return true;
      }).map(([s, f, flags = '']) => (flags.includes('t') ? [s, f, 't'] : [s, f]));
      return keep.length ? [[pos, dur, keep]] : [];
    }),
  }));
  return { ...part, kind: 'keys', piano: true, bars };
}

const quote = (s) => `"${String(s).replace(/["\\\r\n]/g, ' ')}"`;

/**
 * @param part      { kind, name, tuning, bars: [{ len, n: [[pos, dur, [[string, fret, flags]], extra]], sig, mark }] }
 * @param opts      { title, artist, bpm, fifths (key signature, -7..7), chords: (bar) => [{ name, f }] }
 * @returns {string|null} alphaTex, or null when the part cannot be shown (drums, nothing to show)
 */
export function toAlphaTex(part, opts = {}) {
  if (!part || part.kind === 'drums' || !part.bars?.length) return null;
  const fretted = part.kind === 'guitar' || part.kind === 'bass';
  const pitchOf = (s, f) => part.tuning[s] + f;
  const lines = [];
  if (opts.title) lines.push(`\\title (${quote(opts.title)})`);
  if (opts.artist) lines.push(`\\artist (${quote(opts.artist)})`);
  if (opts.bpm) lines.push(`\\tempo (${Math.round(opts.bpm)})`);
  lines.push('.', `\\track (${quote(part.name || part.kind)})`);
  const ks = opts.fifths == null ? [] : [`\\ks (${KS[opts.fifths + 7]})`, '\\accidentals auto'];
  if (part.piano) {
    const mids = part.bars.flatMap((b) => b.n.flatMap((n) => n[2].map(([s, f]) => pitchOf(s, f))));
    const low = mids.filter((m) => m < MIDDLE_C).length / (mids.length || 1);
    if (low > 0.08 && low < 0.92) { // both hands have something to play: a grand staff
      const hand = (left) => ({ ...part, bars: part.bars.map((b) => ({
        ...b, mark: left ? '' : b.mark,
        n: b.n.map(([pos, dur, notes]) => [pos, dur, notes.filter(([s, f]) => (pitchOf(s, f) < MIDDLE_C) === left)]).filter((n) => n[2].length),
      })) });
      return `${[...lines, '\\staff{score}', '\\clef (G2)', ...ks].join('\n')}\n${barsTex(hand(false), opts)}\n${['\\staff{score}', '\\clef (F4)', ...ks].join('\n')}\n${barsTex(hand(true), {})}\n`;
    }
  }
  lines.push(`\\staff{${fretted ? 'tabs' : 'score'}}`);
  if (fretted) lines.push(`\\tuning (${part.tuning.map(noteName).join(' ')})`);
  else {
    const all = part.bars.flatMap((b) => b.n.flatMap((n) => n[2].map(([s, f]) => pitchOf(s, f)))).sort((a, b) => a - b);
    lines.push(`\\clef (${all.length && all[all.length >> 1] < 55 ? 'F4' : 'G2'})`, ...ks);
  }
  return `${lines.join('\n')}\n${barsTex(part, opts)}\n`;
}

/** The bars of one staff. */
function barsTex(part, opts) {
  const fretted = part.kind === 'guitar' || part.kind === 'bass';
  const pitchOf = (s, f) => part.tuning[s] + f;

  // A hammer-on or pull-off is flagged on the note it arrives at; alphaTab wants it on the note it leaves.
  const origin = new Set();
  const last = new Map();
  part.bars.forEach((b, i) => b.n.forEach((beat, k) => beat[2].forEach(([s, , flags = ''], m) => {
    if (flags.includes('h') && last.has(s)) origin.add(last.get(s));
    last.set(s, `${i}:${k}:${m}`);
  })));

  let sig = '';
  let lastChord = ''; // a chord that carries on into the next bar is named once, where it starts
  const out = [];
  part.bars.forEach((b, i) => {
    const slots = Math.max(1, Math.round((b.len || 1) * SLOTS));
    const ts = timeSig(b.len || 1).join(' ');
    const head = [];
    if (b.mark) head.push(`\\section (${quote(b.mark)})`);
    if (ts !== sig) { head.push(`\\ts (${ts})`); sig = ts; }
    const chords = (opts.chords?.(i) || [])
      .filter((c) => c.name !== lastChord && ((lastChord = c.name), true))
      .map((c) => ({ at: Math.min(slots - 1, Math.round(c.f * slots)), name: c.name }));
    const beats = [];
    const onsets = [...new Set([...b.n.map((n) => Math.round(n[0] * slots)), ...chords.map((c) => c.at)])].sort((x, y) => x - y);
    const byOnset = new Map();
    b.n.forEach((beat, k) => { const at = Math.min(slots - 1, Math.round(beat[0] * slots)); if (!byOnset.has(at)) byOnset.set(at, { beat, k }); });
    let cursor = 0;
    for (const at of onsets) {
      if (at < cursor) continue; // two beats closer than the grid: the later one is dropped
      if (at > cursor) beats.push(...restOf(at - cursor));
      const next = onsets.find((o) => o > at) ?? slots;
      const hit = byOnset.get(at);
      const room = next - at;
      const ch = chords.find((c) => c.at === at);
      const chordFx = ch ? [`ch ${quote(ch.name)}`] : [];
      if (!hit) {
        // a chord name over a silent spot is kept on a rest
        beats.push(`r${beatTag(split(room)[0], chordFx)}`, ...restOf(room - split(room)[0][0]));
        cursor = next;
        continue;
      }
      const { beat, k } = hit;
      const span = Math.max(1, Math.min(room, Math.round((beat[1] || 0) * slots) || room));
      const lens = split(span);
      const notes = beat[2].map(([s, f, flags = ''], m) => {
        const fx = [];
        if (flags.includes('s')) fx.push('sl');
        if (flags.includes('m')) fx.push('pm');
        if (origin.has(`${i}:${k}:${m}`)) fx.push('h');
        if ((fretted || part.piano) && flags.includes('t')) fx.push('t'); // other pitched parts show a tied note again
        const dead = flags.includes('x');
        const body = fretted ? `${dead ? 'x' : f}.${s + 1}` : noteName(pitchOf(s, f));
        return `${body}${fx.length ? `{${fx.join(' ')}}` : ''}`;
      });
      const pack = notes.length > 1 ? `(${notes.join(' ')})` : notes[0];
      beats.push(`${pack}${beatTag(lens[0], chordFx)}`);
      for (const rest of lens.slice(1)) beats.push(`r${beatTag(rest)}`);
      if (room > span) beats.push(...restOf(room - span));
      cursor = next;
    }
    if (cursor < slots) beats.push(...restOf(slots - cursor));
    if (!beats.length) beats.push(...restOf(slots));
    out.push(`${head.length ? `${head.join(' ')} ` : ''}${beats.join(' ')} |`);
  });
  return out.join('\n');
}

// Start and end second of every tab bar. Bars the recording match skipped (repeats, an intro) are spread over the gap around them.
export function timeline(map, n, secs, recEnds) {
  const starts = new Array(n).fill(null), ends = new Array(n).fill(null);
  const anchors = [];
  for (let i = 0; i < n; i++) if (map[i] != null && secs[map[i]] != null) { starts[i] = secs[map[i]]; ends[i] = recEnds[map[i]]; anchors.push(i); }
  if (!anchors.length) return { starts: starts.map((_, i) => i), ends: starts.map((_, i) => i + 1) };
  const first = anchors[0], last = anchors.at(-1);
  for (let i = 0; i < first; i++) { starts[i] = starts[first]; ends[i] = starts[first]; }
  for (let i = last + 1; i < n; i++) { starts[i] = ends[last]; ends[i] = ends[last]; }
  for (let k = 0; k + 1 < anchors.length; k++) {
    const a = anchors[k], b = anchors[k + 1], gap = b - a - 1;
    if (!gap) continue;
    const t0 = ends[a], t1 = Math.max(t0, starts[b]);
    for (let m = 1; m <= gap; m++) { starts[a + m] = t0 + ((m - 1) / gap) * (t1 - t0); ends[a + m] = t0 + (m / gap) * (t1 - t0); }
  }
  for (let i = 1; i < n; i++) starts[i] = Math.max(starts[i], starts[i - 1]);
  return { starts, ends: ends.map((e, i) => Math.max(e, starts[i])) };
}

/**
 * The part with every fret moved by `by` semitones, as written for a key change or a capo: the same shapes sit lower or higher on the neck.
 * Fretted parts stay between fret 0 and 24 by taking an octave off or on; keys are shifted as they are.
 */
export function transposeFrets(part, by) {
  const n = Math.round(by || 0);
  if (!n || !part?.bars?.length || part.kind === 'drums') return part;
  let s = n;
  if (part.kind === 'guitar' || part.kind === 'bass') {
    const frets = part.bars.flatMap((b) => b.n.flatMap((beat) => beat[2].map((x) => x[1])));
    if (frets.length) {
      const lo = Math.min(...frets), hi = Math.max(...frets);
      while (lo + s < 0) s += 12;
      while (hi + s > 24 && lo + s - 12 >= 0) s -= 12;
    }
  }
  return { ...part, bars: part.bars.map((b) => ({ ...b, n: b.n.map((beat) => [beat[0], beat[1], beat[2].map((x) => [x[0], x[1] + s, ...x.slice(2)]), ...beat.slice(3)]) })) };
}
