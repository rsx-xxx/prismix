// Spotify-style lyrics: the current line is lit and kept centred, click a line to jump to it.
// Lines come from LRCLIB or Genius through the server (first open of a track only); Genius text is timed against the audio, and when nothing is published the words are recognised from the audio.

import { smoothBeats } from './metronome.js';
import { cancelGlide, middleIn, lockstep, anchorAt, settle, unaim, holdFor } from './scroll.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const SING_LEAD = 0.18; // output-latency estimates run short (Bluetooth, AirPlay), so colour syllables a touch ahead
const DOCK_MAX = 150; // a longer line would grow the player: it stays in the lyrics block only
const LEAD = 0.35; // light a line slightly early: reading is faster than singing
const MAX_WORD = 6; // seconds; no sung word or silence between words is longer
const BREAK_S = 4; // a pause between sung lines at least this long gets a ♪ row, lit with a countdown while it plays
const PAUSE_MS = 6000; // while playing, following comes back this long after a scroll by hand; on pause the text stays where the user left it

const VOWELS = 'aeiouyаеёиоуыэюяіїєäöüéèêàâîôû';
const SYL = new RegExp(`[^${VOWELS}]*[${VOWELS}]+(?:[^${VOWELS}]+$)?`, 'gi');
/** Rough syllable split, good enough to say where in a word a chord lands. */
export function syllabify(word) {
  const m = word.match(SYL);
  if (!m) return [word];
  const used = m.join('').length;
  if (used < word.length) m[m.length - 1] += word.slice(used);
  return m;
}
const SING = 0.45; // seconds per syllable when a line has no end time of its own
const MAX_TAIL = 1.5; // a line is sung over at most (syllables × SING + this), the rest of its slot is rest
const PRONOUNCED = /[a-zа-яё']/i; // what align.py can place; other tokens have no word timing
/**
 * Split a line into words of syllables and give every syllable a start `t` and end `e`. With per-word times from forced
 * alignment (ws/we, one pair per pronounced word) a word's syllables share its own span by letter count; otherwise the line's
 * span is shared evenly.
 */
export function timeLine(text, t, next, ws, we) {
  const words = text.split(/(\s+)/).filter((w) => w !== '');
  const real = words.filter((w) => PRONOUNCED.test(w) && !/^\s+$/.test(w)).length;
  // word times that stretch over an instrumental (a word held for seconds, or a long silence between words) are alignment errors
  const smeared = !!ws && ws.some((a, k) => we?.[k] - a > MAX_WORD || (k > 0 && a - we[k - 1] > MAX_WORD));
  const exact = !!ws && ws.length === we?.length && ws.length === real && real > 0 && !smeared;
  const syl = [];
  let wi = 0, edge = t;
  const parts = words.map((w) => {
    if (/^\s+$/.test(w)) return { space: w };
    const pieces = syllabify(w).map((txt) => { const o = { txt }; syl.push(o); return o; });
    if (exact) {
      const hit = PRONOUNCED.test(w), a = hit ? ws[wi] : edge, b = hit ? we[wi] : edge;
      if (hit) wi++;
      edge = b;
      const total = pieces.reduce((n, o) => n + o.txt.length, 0);
      let at = a;
      pieces.forEach((o) => { o.t = at; at += ((b - a) * o.txt.length) / total; o.e = at; });
    }
    return { pieces };
  });
  if (exact) return { parts, syl, end: Math.min(Math.max(next ?? 0, we.at(-1)), we.at(-1) + MAX_TAIL) };
  const slot = next != null ? Math.max(0.5, next - t) : syl.length * SING + MAX_TAIL;
  const sung = Math.min(slot, syl.length * SING + MAX_TAIL);
  syl.forEach((o, k) => { o.t = t + (sung * k) / Math.max(1, syl.length); o.e = k + 1 < syl.length ? t + (sung * (k + 1)) / syl.length : t + sung; });
  return { parts, syl, end: t + Math.min(slot, sung + MAX_TAIL) };
}

/**
 * Cut a syllable in two where a chord starts inside it, at the letter the singer is on at that moment, so the chord
 * hangs over that letter instead of the whole syllable. Mutates `tl` (parts and syl) and keeps letter-linear times.
 */
export function splitAt(tl, times) {
  for (const t of times) {
    for (const p of tl.parts) {
      const i = p.pieces ? p.pieces.findIndex((o) => t > o.t + 0.03 && t < o.e - 0.03 && o.txt.length > 3) : -1;
      if (i < 0) continue;
      const o = p.pieces[i];
      const cut = Math.round((o.txt.length * (t - o.t)) / (o.e - o.t));
      if (cut < 2 || cut > o.txt.length - 2) break;
      const mid = o.t + ((o.e - o.t) * cut) / o.txt.length;
      p.pieces.splice(i, 1, { txt: o.txt.slice(0, cut), t: o.t, e: mid }, { txt: o.txt.slice(cut), t: mid, e: o.e });
      break;
    }
  }
  tl.syl = tl.parts.flatMap((p) => p.pieces || []);
  return tl;
}

/**
 * Chords hang over their syllables without widening them. Where two are closer than the first is wide, the later one (with its
 * word, or its syllable inside a word) moves over by the missing part. `width(k)` is the CSS width of the chords on syllable k,
 * '' when it has none. Returns a Map of syllable index -> CSS length.
 */
export function chordRoom(tl, width) {
  const room = new Map(), CHAR = 0.52; // em; an average letter of the bold lyrics font
  let k = 0, open = null; // open: the chords last placed, and the text since they began
  for (const p of tl.parts) {
    if (p.space) { if (open) open.em += 0.27; continue; }
    for (const o of p.pieces) {
      const w = width(k);
      if (w) {
        if (open) room.set(k, `max(0px, calc(${open.w} - ${open.em.toFixed(2)}em))`);
        open = { w, em: 0 };
      }
      if (open) open.em += o.txt.length * CHAR;
      k++;
    }
  }
  return room;
}

export function createLyrics({ player, api, chords = () => [] }) {
  let cur = null; // { id, data, nodes: HTMLElement[], active: number }
  let beats = []; // the song's own beats (smoothed like the metronome's): the last bar of a pause counts down on them
  let token = 0;
  const hold = holdFor(player);
  const grab = (ms) => { hold.grab(ms); cancelGlide(body); unaim(body); };
  const body = $('ly-body');

  const note = (text, withSearch) => {
    const kids = [el('p', { className: 'muted', textContent: text })];
    if (withSearch) {
      const form = el('form', { className: 'ly-search' });
      const input = el('input', { type: 'text', placeholder: 'Artist and song title', 'aria-label': 'Search lyrics', spellcheck: false });
      const listen = el('button', { className: 'btn small ghost', type: 'button', textContent: 'Recognise from audio', title: 'Transcribe the vocals (English or Russian). Slow the first time.' });
      listen.addEventListener('click', () => { if (cur) load(cur.id, null, true); });
      form.append(input, el('button', { className: 'btn small', type: 'submit', textContent: 'Search' }), listen);
      form.addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim() && cur) load(cur.id, input.value.trim()); });
      kids.push(form);
    }
    body.replaceChildren(el('div', { className: 'ly-note' }, ...kids));
  };

  async function load(id, query, listen = false) {
    const mine = ++token;
    note(listen ? 'Listening to the vocals… this can take a minute or two the first time.' : 'Finding lyrics…');
    const slow = listen ? 0 : setTimeout(() => { if (mine === token) note('Nothing published yet. Listening to the vocals… this can take a minute or two.'); }, 6000);
    try {
      const qs = query ? `?q=${encodeURIComponent(query)}` : listen ? '?listen=1' : '';
      const data = await api(`/api/lyrics/${id}${qs}`);
      clearTimeout(slow);
      if (mine !== token) return;
      render(id, data);
    } catch (err) {
      clearTimeout(slow);
      if (mine === token) note(err.message, true);
    }
  }

  function render(id, data) {
    const nodes = data.lines.map((ln, i) => {
      const n = el('div', { className: `ly-line${ln.text ? '' : ' gap'}` });
      const ok = data.synced && ln.t != null;
      if (ok) { n.tabIndex = 0; n.setAttribute('role', 'button'); } else n.classList.add('dis');
      if (ln.t != null) n.dataset.t = String(ln.t);
      if (!ln.text) n.textContent = '♪';
      if (ok) {
        const go = () => { hold.release(); player.seek(ln.t); };
        n.addEventListener('click', (e) => { if (!e.target.closest('.ch')) go(); });
        n.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      }
      return n;
    });
    cur = { id, data, nodes, active: -2, timed: [], intro: el('div', { className: 'ly-instr' }), outro: el('div', { className: 'ly-instr' }) };
    const credit = $('ly-credit');
    if (data.source === 'audio') credit.replaceChildren(`recognised from audio (${data.language}), may contain mistakes`);
    else if (data.matched === 'words') credit.replaceChildren('matched to published lyrics by its words');
    else credit.replaceChildren(data.web ? el('a', { href: data.web, target: '_blank', rel: 'noopener', textContent: 'Genius' }) : 'LRCLIB');
    body.replaceChildren(el('div', { className: `ly-lines${data.synced ? '' : ' plain'}` }, ...(data.synced ? [cur.intro] : []), ...nodes, ...(data.synced ? [cur.outro] : [])));
    body.scrollTop = 0;
    annotate(); // adds the ♪ rows, so the chords can line up with the final set of rows
    document.dispatchEvent(new CustomEvent('lyrics:data', { detail: data }));
    frame(player.position);
  }

  function chip(c) {
    const b = el('b', { className: `ch chord${c.carry ? ' carry' : ''}`, textContent: c.label, title: 'Jump to this chord' });
    b.dataset.ci = String(c.ci);
    b.dataset.at = String(c.t);
    b.style.setProperty('--h', c.h); b.style.setProperty('--l', c.l); b.style.setProperty('--c', c.c);
    b.addEventListener('click', (e) => { e.stopPropagation(); hold.release(); player.seek(c.t); });
    return b;
  }

  /** Lay out every line as words → syllables and hang each chord on the syllable it falls on. */
  function annotate() {
    if (!cur) return;
    const { data, nodes } = cur;
    const synced = data.synced;
    const cs = synced ? chords() : [];
    const lines = data.lines;
    cur.timed = lines.map((ln, i) => {
      if (!ln.text || !synced || ln.t == null) return null;
      let next = null;
      for (let k = i + 1; k < lines.length; k++) if (lines[k].t != null) { next = lines[k].t; break; }
      return timeLine(ln.text, ln.t, next, ln.ws, ln.we);
    });
    let ci = 0, sounding = null; // sounding: the last chord that started before the current line
    lines.forEach((ln, i) => {
      const tl = cur.timed[i], n = nodes[i];
      if (!tl) return;
      const lastLine = !cur.timed.slice(i + 1).some(Boolean);
      const firstLine = !cur.timed.slice(0, i).some(Boolean);
      const lo = firstLine ? ln.t - 0.15 : ln.t, hi = lastLine ? tl.end + 0.5 : tl.end;
      while (ci < cs.length && cs[ci].t < lo) sounding = cs[ci++]; // chords in an earlier gap belong to no lyric, but the last one may still ring
      const here = [];
      while (ci < cs.length && cs[ci].t < hi) here.push(cs[ci++]);
      if (sounding && (!here.length || here[0].t > lo + 0.4)) here.unshift({ ...sounding, carry: true }); // the line starts over a chord that began earlier
      sounding = here.findLast((c) => !c.carry) ?? sounding;
      splitAt(tl, here.filter((c) => !c.carry).map((c) => c.t));
      const pieces = tl.syl;
      pieces.forEach((o) => { o.ch = []; });
      for (const c of here) {
        let k = c.carry ? 0 : pieces.findLastIndex((o) => o.t <= c.t + 0.08); // the syllable being sung when the chord changes
        if (k < 0) k = 0;
        pieces[k].ch.push(c);
      }
      const room = chordRoom(tl, (k) => (pieces[k].ch.length ? `${pieces[k].ch.reduce((w, c) => w + String(c.label).length * 8.5 + 18, 0)}px` : ''));
      let at = 0;
      const kids = tl.parts.map((p) => {
        if (p.space) return document.createTextNode(p.space);
        const word = el('span', { className: 'w' });
        word.append(...p.pieces.map((o, j) => {
          const sy = el('span', { className: 'sy' });
          const gap = room.get(at++);
          if (gap) (j ? sy : word).style.setProperty('--room', gap);
          sy.dataset.t = String(o.t);
          sy.dataset.e = String(o.e);
          if (o.ch.length) {
            sy.classList.add('has-ch');
            sy.append(el('span', { className: 'chs' }, ...o.ch.map((c) => {
              return chip(c);
            })));
          }
          sy.append(el('span', { className: 'tx', textContent: o.txt }));
          return sy;
        }));
        return word;
      });
      n.replaceChildren(...kids);
      n.classList.toggle('with-ch', here.length > 0);
    });
    const firstT = cur.timed.findIndex(Boolean), lastT = cur.timed.findLastIndex(Boolean);
    const intro = firstT < 0 ? [] : cs.filter((c) => c.t < lines[firstT].t - 0.15);
    const outro = lastT < 0 ? [] : cs.filter((c) => c.t >= cur.timed[lastT].end + 0.5);
    const longIntro = firstT >= 0 && lines[firstT].t >= BREAK_S;
    for (const [row, list, show] of [[cur.intro, intro, longIntro], [cur.outro, outro, outro.length > 0]]) {
      row.replaceChildren(...(show ? [el('span', { className: 'ly-instr-mark', textContent: '♪' }), ...list.map(chip)] : []));
    }
    // every stretch without singing, in time order: { n: its row, t0, t1 (Infinity after the last line), own: the lyrics file marks it itself }
    const gaps = [];
    if (longIntro) gaps.push({ n: cur.intro, t0: 0, t1: lines[firstT].t, next: firstT });
    // an instrumental stretch between two sung lines is one small ♪ row; the chords scroll on while the lyrics wait there
    cur.brks ??= new Map();
    // the chords played over a rest are listed in its ♪ row, shown when the chords sit above the words
    const fill = (node, t0, t1) => {
      const list = cs.filter((c) => c.t >= t0 && c.t < t1);
      node.classList.toggle('brk-ch', list.length > 0);
      node.replaceChildren(...(list.length ? [el('span', { className: 'ly-instr-mark', textContent: '♪' }), ...list.map(chip)] : ['♪']));
    };
    lines.forEach((ln, i) => {
      const tl = cur.timed[i], j = cur.timed.findIndex((x, k) => k > i && x);
      if (!tl) { // a rest the lyrics file already marks with ♪
        if (!ln.text && ln.t != null && j >= 0) { cur.brks.set(i, { n: nodes[i], own: true, t0: ln.t, t1: lines[j].t, next: j }); fill(nodes[i], ln.t, lines[j].t); gaps.push(cur.brks.get(i)); }
        return;
      }
      const marked = lines.slice(i + 1, j < 0 ? i + 1 : j).some((x) => !x.text && x.t != null);
      if (j < 0 || marked || lines[j].t - tl.end < BREAK_S) { if (!cur.brks.get(i)?.own) cur.brks.get(i)?.n.remove(); cur.brks.delete(i); return; }
      let b = cur.brks.get(i);
      if (!b) { b = { n: el('div', { className: 'ly-brk', textContent: '♪' }) }; cur.brks.set(i, b); nodes[i].after(b.n); }
      b.t0 = tl.end; b.t1 = lines[j].t; b.next = j;
      fill(b.n, b.t0, b.t1);
      b.n.dataset.t = String(b.t0);
      gaps.push(b);
    });
    const lastEnd = lastT < 0 ? null : cur.timed[lastT].end + 0.5;
    if (lastEnd == null) delete cur.outro.dataset.t; else cur.outro.dataset.t = String(lastEnd);
    if (lastEnd != null && outro.length) gaps.push({ n: cur.outro, t0: lastEnd, t1: Infinity });
    for (const g of gaps) { // the countdown sits at the end of the row; it is filled in as the row plays
      g.cnt = el('span', { className: 'ly-count' });
      g.n.append(g.cnt);
    }
    cur.gaps = gaps.sort((a, b) => a.t0 - b.t0);
    cur.count = null;
    cur.sy = nodes.map((n) => [...n.querySelectorAll('.sy')]);
    cur.sungTo = -1;
  }

  function frame(pos) {
    if (!cur?.data.synced) return;
    const { lines } = cur.data;
    let lo = 0, hi = lines.length - 1, i = -1;
    while (lo <= hi) { // last line with t <= pos + LEAD
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= pos + LEAD) { i = mid; lo = mid + 1; } else hi = mid - 1;
    }
    sing(pos);
    // no singing: the ♪ row of the instrumental is lit with a countdown, and the line sung before it is let go
    let rest = null;
    for (const g of cur.gaps ?? []) {
      const on = pos >= g.t0 && pos < g.t1 - LEAD;
      if (!g.own) g.n.classList.toggle('now', on);
      g.n.classList.toggle('playing', on);
      if (on) rest = g;
    }
    if (rest?.cnt && rest.t1 !== Infinity) {
      // the last bar counts the beats (4 3 2 1, each number on its beat); before that, the seconds
      const end = rest.t1 - LEAD;
      let k = 0, lo = 0, hi = beats.length - 1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (beats[mid] <= pos) lo = mid + 1; else hi = mid - 1; }
      for (k = lo; k < beats.length && beats[k] <= end && k - lo < 5; k++);
      const n = k - lo;
      const beat = n >= 1 && n <= 4;
      // the number only changes on a beat, like the metronome: seconds are read at the last beat that sounded
      const at = lo > 0 ? beats[lo - 1] : pos;
      const text = beat ? String(n) : n === 0 && beats.length ? '' : String(Math.max(1, Math.ceil(end - at - 0.05)));
      const key = `${cur.gaps.indexOf(rest)}:${beats.length ? lo : text}`;
      if (cur.count !== key) {
        cur.count = key;
        cur.tick = { text, beat };
        paintCount(rest.cnt);
        if (cur.rest === rest) paintCount(cur.dcnt);
      }
    }
    // what takes the middle of the pane: the lit line, or in an instrumental the chord being played in its ♪ row. Side by side the
    // chords (and the intro and outro rows) are not drawn here: then the row, or the line sung last, keeps the spot.
    const drawn = (n) => !!n?.getClientRects().length;
    const chord = rest && [...rest.n.querySelectorAll('.ch')].findLast((c) => Number(c.dataset.at) <= pos + LEAD);
    const spot = drawn(chord) ? chord : drawn(rest?.n) ? rest.n : cur.nodes[Math.max(0, i)];
    cur.spot = spot;
    const resting = !!rest && !rest.own;
    const lit = resting ? -1 : i;
    if (lit === cur.active && resting === cur.resting && rest === cur.rest) { if (rest) trimRest(pos); lift(spot); return; }
    cur.active = lit;
    cur.resting = resting;
    cur.rest = rest;
    cur.nodes.forEach((n, k) => {
      n.classList.toggle('now', k === lit);
      n.classList.toggle('past', k < i || (resting && k === i));
      n.classList.toggle('next', !!rest && k === rest.next);
    });
    cur.sy?.forEach((list, k) => { if (k !== i) list.forEach((n) => { n.classList.remove('sung', 'sounding'); n.style.removeProperty('--p'); }); });
    cur.sungTo = -2;
    if (rest) dockRest(rest, pos); else dock(lit);
    sing(pos);
    lift(spot);
  }

  /** Colour what has been sung in the lit line: whole syllables before the current one, and only the part of the current
   *  syllable that has sounded so far (--p, 0..100), so a word fills in as it is sung. */
  function sing(at) {
    const pos = at + SING_LEAD;
    const i = cur.active, sy = cur.sy?.[i];
    if (!sy?.length) return;
    let k = -1;
    for (let j = 0; j < sy.length; j++) if (Number(sy[j].dataset.t) <= pos) k = j; else break;
    const t0 = k < 0 ? 0 : Number(sy[k].dataset.t), t1 = k < 0 ? 0 : Number(sy[k].dataset.e);
    const p = k < 0 || pos >= t1 || t1 - t0 < 0.18 ? 100 : Math.max(0, Math.min(100, ((pos - t0) / Math.max(0.05, t1 - t0)) * 100));
    const step = Math.round(p / 2); // repaint in 2% steps, not on every frame
    if (k === cur.sungTo && i === cur.sungLine && step === cur.sungStep) return;
    cur.sungTo = k; cur.sungLine = i; cur.sungStep = step;
    for (const list of [sy, cur.dsy ?? []]) {
      list.forEach((n, j) => {
        n.classList.toggle('sung', j < k || (j === k && p >= 100));
        const on = j === k && p < 100;
        n.classList.toggle('sounding', on);
        if (on) n.style.setProperty('--p', String(p)); else n.style.removeProperty('--p');
      });
    }
  }

  function paintCount(n) {
    if (!n || !cur.tick) return;
    n.textContent = cur.tick.text;
    n.classList.toggle('beat', cur.tick.beat);
    if (cur.tick.text) { n.classList.remove('tick'); void n.offsetWidth; n.classList.add('tick'); }
  }

  /** Without singing the dock shows what there is to play: the chords from the current one on, the countdown, and the line that comes next. */
  function dockRest(rest, pos) {
    const box = $('sing');
    const chips = [...rest.n.querySelectorAll('.ch')].map((c) => c.cloneNode(true));
    const next = rest.next == null ? '' : cur.data.lines[rest.next].text;
    const show = chips.length > 0 || !!next;
    cur.dsy = null;
    cur.dchips = chips;
    cur.dcnt = rest.t1 === Infinity ? null : el('span', { className: 'ly-count' });
    box.hidden = !show;
    $('dock').classList.toggle('has-sing', show);
    box.replaceChildren(...(show ? [
      el('div', { className: 'rest-row playing' }, el('span', { className: 'ly-instr-mark', textContent: '♪' }), el('span', { className: 'rest-chs' }, ...chips), ...(cur.dcnt ? [cur.dcnt] : [])),
      ...(next ? [el('div', { className: 'rest-next', textContent: next })] : []),
    ] : []));
    paintCount(cur.dcnt);
    trimRest(pos);
    document.dispatchEvent(new Event('lyrics:line'));
  }
  function trimRest(pos) {
    const at = cur.dchips?.findLastIndex((c) => Number(c.dataset.at) <= pos + 0.05) ?? -1;
    cur.dchips?.forEach((c, k) => { c.hidden = k < at; });
  }

  /** Mirror the lit line (words and its chords) into the player dock, so it runs next to the transport. */
  function dock(i) {
    const box = $('sing'), n = cur.nodes[i];
    cur.dsy = null;
    const show = !!n && !!cur.timed[i] && n.textContent.length <= DOCK_MAX && (n.classList.contains('with-ch') || chords().length === 0);
    box.hidden = !show;
    $('dock').classList.toggle('has-sing', show);
    if (show) {
      const copy = n.cloneNode(true);
      copy.removeAttribute('role'); copy.removeAttribute('tabindex');
      copy.querySelectorAll('.nt-box').forEach((b) => b.remove()); // stickers stay in the lyrics block
      box.replaceChildren(...copy.childNodes);
      cur.dsy = [...box.querySelectorAll('.sy')];
    } else box.replaceChildren();
    document.dispatchEvent(new Event('lyrics:line'));
  }

  /** Teleprompter: the lit line always sits in the middle (50% of the visible pane);
   *  when the next line is lit the text eases up so that line takes the spot. */
  function lift(n, soft) {
    if (!n || lockstep.on || hold.held() || body.offsetParent === null) return;
    settle(body, middleIn(body, n) - anchorAt(body, 0.5), soft);
  }
  window.addEventListener('resize', () => { if (cur?.spot) { unaim(body); lift(cur.spot); } }, { passive: true });

  ['wheel', 'touchmove'].forEach((t) => body.addEventListener(t, () => grab(PAUSE_MS), { passive: true }));
  body.addEventListener('pointerdown', (e) => { if (e.target === body) grab(PAUSE_MS); }, { passive: true }); // the scrollbar
  player.addEventListener('seek', () => unaim(body));
  document.addEventListener('blocks:change', () => { if (cur) { cur.active = -2; frame(player.position); } });
  document.addEventListener('chords:change', () => { if (cur?.data.synced && cur.nodes.length) { annotate(); cur.active = -2; frame(player.position); } });

  // Chords above the words (merged) or in their own box beside the lyrics (apart).
  let layout = 'merged';
  try { layout = localStorage.getItem('stems:layout') === 'apart' ? 'apart' : 'merged'; } catch { /* ignore */ }
  const applyLayout = () => {
    $('score').classList.toggle('merged', layout === 'merged');
    $('lyrics').classList.toggle('merged', layout === 'merged');
    const b = $('ly-layout');
    b.textContent = layout === 'merged' ? 'Side by side' : 'Chords above';
    b.setAttribute('aria-pressed', String(layout === 'merged'));
    document.dispatchEvent(new Event('layout:change'));
  };
  // Drum tabs have no chords to merge: they open side by side whatever the saved choice; a click there only lasts while drums are shown.
  let saved = layout, drumsPick = null;
  const onDrums = () => $('tabview').dataset.kind === 'drums' && !$('tabview').hidden;
  document.addEventListener('tab:kind', () => {
    const want = onDrums() ? (drumsPick ?? 'apart') : saved;
    if (!onDrums()) drumsPick = null;
    if (want === layout) return;
    layout = want;
    applyLayout();
    if (cur) { cur.active = -2; frame(player.position); }
  });
  $('ly-layout').addEventListener('click', () => {
    layout = layout === 'merged' ? 'apart' : 'merged';
    if (onDrums()) drumsPick = layout;
    else { saved = layout; try { localStorage.setItem('stems:layout', layout); } catch { /* ignore */ } }
    applyLayout();
    if (cur) { cur.active = -2; frame(player.position); }
  });
  applyLayout();

  return {
    setBeats(b) { beats = Array.isArray(b) ? smoothBeats(b) : []; if (cur) cur.count = null; },
    open(id) {
      close();
      $('lyrics').hidden = false;
      cur = { id, data: { synced: false, lines: [] }, nodes: [], active: -2 };
      load(id);
    },
    close,
    frame,
    pane: () => ({
      root: $('lyrics'), anchor: 0.5,
      box: () => body,
      active: () => !!cur?.data.synced && !$('lyrics').hidden && !$('lyrics').classList.contains('off') && body.offsetParent !== null,
      hold: () => grab(PAUSE_MS),
      following: () => !hold.held(),
      resume: () => { hold.release(); if (cur?.spot && body.offsetParent !== null) settle(body, middleIn(body, cur.spot) - anchorAt(body, 0.5), true); },
      away: () => {
        const n = cur?.spot;
        if (!n?.isConnected || body.offsetParent === null) return false;
        const m = middleIn(body, n) - body.scrollTop;
        return m < 0 || m > body.clientHeight;
      },
      currentY: () => (cur?.spot?.isConnected ? middleIn(body, cur.spot) : null),
      track: () => {
        const mid = (n) => middleIn(body, n);
        return (cur?.timed ?? []).flatMap((tl, i) => {
          const b = cur.brks?.get(i);
          if (!tl) return b?.own ? breakPoints(b, mid) : [];
          const pts = [{ y: mid(cur.nodes[i]), t: cur.data.lines[i].t }];
          if (b) pts.push(...breakPoints(b, mid));
          return pts;
        });
      },
    }),
  };

  /** Scroll anchors of a ♪ row: its start, then each chord chip, so a side pane follows the chords through the rest. */
  function breakPoints(b, mid) {
    const end = Math.max(b.t0, b.t1 - 1.5), pts = [{ y: mid(b.n), t: b.t0 }];
    for (const c of b.n.querySelectorAll('.ch')) { const t = Number(c.dataset.at); if (t > b.t0 && t <= end) pts.push({ y: mid(c), t }); }
    return pts.concat({ y: pts.at(-1).y, t: end });
  }

  function close() {
    token++;
    cur = null;
    document.dispatchEvent(new CustomEvent('lyrics:data', { detail: null }));
    $('sing').hidden = true;
    $('sing').replaceChildren();
    $('dock').classList.remove('has-sing');
    $('lyrics').hidden = true;
    body.replaceChildren();
    $('ly-credit').textContent = '';
  }
}
