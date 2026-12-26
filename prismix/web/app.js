import { touchLock } from './touch-lock.js';
import { StemPlayer } from './player.js';
import { createRehearse } from './rehearse.js';
import { createPlaylists } from './playlists.js';
import { createPlaylistView, playTime, totalTime } from './playlist-view.js';
import { createVideo } from './video.js';
import { createScore } from './studio-score.js';
import { createLyrics } from './lyrics.js';
import { createTab } from './studio-tab.js';
import { createBlocks } from './blocks.js';
import { watchPanes } from './fit.js';
import { watchSnap } from './snap.js';
import { createMetronome } from './metronome.js';
import { createRecorder } from './record.js';
import { createSources } from './sources.js';
import { wireEggs } from './eggs.js';
import { linkScroll, linkFollow, openArea } from './scroll.js';
import { seatDelta } from './snap.js';
import { createMarkers } from './markers.js';
import { createSkips } from './skips.js';
import { createSplit } from './split.js';
import { initCheatsheet } from './cheatsheet.js';
import { keyName, getAccidentals, setAccidentals, getFingInstrument, setFingInstrument } from './theory.js';
import { createBand } from './band.js';
import { createOutput } from './output.js';
import { setAccent, clearAccent } from './accent.js';
import { createNotes } from './notes.js';
import { createJoin } from './join.js';
import { instrumentMarks } from './instruments.js';
import { createCloud } from './cloud.js';
import { createQueue } from './queue.js';
import { createTuner } from './tuner.js';
import { createMedia } from './media.js';
import { initLinks } from './links.js';
import { wireIcons } from './icons.js';
import { paintCover, isUpload, ytThumb } from './cover.js';
import { nameOf, windowTitle } from './names.js';
import { onScaleWheel } from './scale-wheel.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const thumb = (id) => `/media/${id}/thumb.jpg`;
/** Cover with a fade-in placeholder and a YouTube fallback; the first screenful loads eagerly. */
const cover = (img, id, eager = false) => paintCover(img, id, { eager });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const ICON = {
  play: '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch { /* not json */ }
    throw new Error(msg);
  }
  return res.json();
}

const state = {
  plist: null, models: [], defaultModel: 'htdemucs_ft', library: [], current: null, token: 0, streams: new Set(),
};
const STEM_ICONS = [[/vocal|voice|sing/, 'mic'], [/drum|perc/, 'drum'], [/bass/, 'wave'], [/guitar/, 'guitar'], [/piano|key|synth/, 'piano'], [/other|fx|rest/, 'spark']];
const stemIcon = (name) => STEM_ICONS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? 'note';
const player = new StemPlayer();
const rehearse = createRehearse({ player, onChange: () => syncFollow() });
window.stemPlayer = player; // debug handle
const score = createScore({ player, api, notice: (m, k) => notice(m, k), onSetup: () => saveSetup() });
const tabView = createTab({ player, chordsIn: (j, sounding) => score.chordsIn(j, sounding), shapeShift: () => score.tabShift(), soundShift: () => player.chordShift });
document.addEventListener('tab:seek', (e) => player.seek(e.detail));
const lyrics = createLyrics({ player, api, chords: () => score.timeline() });
const sources = createSources({
  api, notice,
  onChange: (id) => { if (state.current?.id === id) { lyrics.open(id); score.retab(id); } },
  onTab: (id, part) => { if (state.current?.id === id) tabView.open(id, part); },
});
const recorder = createRecorder({
  player, api, notice: (m, k) => notice(m, k), current: () => state.current,
  onTab: (id, part) => { if (state.current?.id === id) tabView.open(id, part); },
  onStems: (id, model) => { if (state.current?.id === id) openStudio(id, model); }, // the new stem is in the mixer
});
$('ly-sources').addEventListener('click', () => recorder.listen());
const metronome = createMetronome({ player, $, onChange: () => band?.publish() }); // phones in band mode see and drive it too
const blocks = createBlocks();
watchPanes();
watchSnap();
createSplit();
const markers = createMarkers({ player, api, bars: () => score.barChords(), isSkipped: (s, e) => skips.isSkipped(s, e), onSectionMenu: (e, s) => openSecMenu(e, s) });
const skips = createSkips({ player, bars: () => score.barChords().map((b) => b.t), onChange: () => { syncDock(); saveSetup(); } });

// Menu for the sections above the seek bar: right-click one, or pick several with Shift, then loop or skip them together.
const secMenu = $('sec-menu');
let menuSecs = null;
function closeSecMenu() { secMenu.hidden = true; menuSecs = null; markers.clearPicked(); }
/** Neighbouring sections joined into stretches; a loop needs exactly one. */
function stretches(secs) {
  const out = [];
  for (const { start: s, end: e } of secs) {
    if (out.length && s - out.at(-1).e < 0.05) out.at(-1).e = e; else out.push({ s, e });
  }
  return out;
}
const loopIs = (r) => !!player.loop && Math.abs(player.loop.a - r.s) < 0.05 && Math.abs(player.loop.b - r.e) < 0.05;
const allSkipped = (secs) => secs.every((s) => skips.isSkipped(s.start, s.end));
function openSecMenu(e, secs) {
  e.preventDefault();
  if (!secs.length) { closeSecMenu(); return; }
  menuSecs = secs;
  const runs = stretches(secs);
  const what = secs.length === 1 ? secs[0].label : `${secs.length} parts`;
  const loopBtn = secMenu.querySelector('[data-act="loop"]');
  loopBtn.hidden = runs.length > 1;
  loopBtn.textContent = `${loopIs(runs[0]) ? 'Unloop' : 'Loop'} ${what}`;
  secMenu.querySelector('[data-act="skip"]').textContent = `${allSkipped(secs) ? 'Unskip' : 'Skip'} ${what}`;
  secMenu.hidden = false;
  const r = secMenu.getBoundingClientRect();
  const top = Math.min(e.clientY, $('secband').getBoundingClientRect().top); // clear of the band, so the next Shift-click still reaches it
  secMenu.style.left = `${Math.max(8, Math.min(e.clientX, innerWidth - r.width - 8))}px`;
  secMenu.style.top = `${Math.max(8, Math.min(top - r.height - 4, innerHeight - r.height - 8))}px`;
}
secMenu.addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const secs = menuSecs;
  closeSecMenu();
  if (!act || !secs) return;
  const runs = stretches(secs);
  if (act === 'loop') {
    const r = runs[0];
    if (loopIs(r)) { player.setLoop(null, null); return; }
    if (player.position < r.s || player.position >= r.e) player.seek(r.s);
    player.setLoop(r.s, r.e);
  } else if (act === 'skip') {
    skips.setSkipped(runs, !allSkipped(secs));
  }
});
document.addEventListener('click', (e) => { if (!secMenu.hidden && !e.target.closest('#sec-menu')) closeSecMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSecMenu(); });
window.addEventListener('resize', closeSecMenu);
// only the page itself: lyrics and tabs scroll on their own while the song plays
document.addEventListener('scroll', (e) => { if (!secMenu.hidden && e.target === document) closeSecMenu(); }, true);
// The box beside the lyrics is either Chords or Tabs; one proxy follows whichever is showing.
const sidePane = () => (blocks.side() === 'tabs' && !$('tabview').hidden ? tabView.pane() : score.pane());
const right = {
  root: $('panes'), anchor: 0.5, currentY: (pos) => sidePane().currentY(pos),
  box: () => sidePane().box(), active: () => sidePane().active(), hold: () => sidePane().hold(),
  following: () => sidePane().following(), track: () => sidePane().track(),
};
linkScroll(lyrics.pane(), right); // scrolling one box moves the other to the same moment
const followBoth = linkFollow(lyrics.pane(), right, player); // …and while playing, the lit line and the lit bar share one height
const video = createVideo({ player, notice: (m, k) => notice(m, k) });

const plPicker = createPlaylists({
  api, library: () => state.library, notice: (m, k) => notice(m, k),
  startProcess: (id) => (cloud.has(id) ? openFrom(id) : startProcess(id, $('quality').value)),
  saveAll: (name, items, cover) => plview.save(name, items, cover),
  importUrl: (url) => plview.importUrl(url),
  openTrack: (id) => { const it = state.library.find((i) => i.id === id); if (it) location.hash = `#/v/${id}/${it.models.find((m) => m !== 'mix') || it.models[0]}`; },
});

const plview = createPlaylistView({
  api, library: () => state.library, notice: (m, k) => notice(m, k), quality: () => $('quality').value,
  open: (id, plId) => openFrom(id, plId),
  cloudMark: (id) => cloud.mark(id),
  cloudDown: (items, progress) => cloud.downloadMany(items, progress),
  cloudUp: (ids) => cloud.publishMany(ids),
  cloudHas: (id) => cloud.has(id),
  cloudOn: () => cloud.signedIn,
});
async function openFrom(id, plId) {
  let it = state.library.find((i) => i.id === id);
  if (!it && cloud.has(id)) {
    const tag = document.querySelector(`#pp-list .pp-row[data-id="${id}"] .pl-tag`);
    if (tag) { tag.textContent = 'Downloading…'; tag.className = 'pl-tag p'; }
    try {
      await cloud.fetchSong(id);
      await loadLibrary();
      plview.refresh();
      it = state.library.find((i) => i.id === id);
      if (!it) throw new Error('This song did not download. Try syncing the playlist again.');
    } catch (e) { notice(e.message); plview.refresh(); return; }
    if (it && otherSongOpen(id)) { sayReady(id); return; }
  }
  state.plist = plId || null;
  if (!it) {
    const tag = document.querySelector(`#pp-list .pp-row[data-id="${id}"] .pl-tag`);
    if (tag) { tag.textContent = 'Starting…'; tag.className = 'pl-tag p'; }
    startProcess(id, $('quality').value, $('task').value, true).then(() => plview.refresh());
    return;
  }
  location.hash = `#/v/${id}/${it.models.includes(state.defaultModel) ? state.defaultModel : it.models[0]}`;
}

// ── notices ──
let noticeTimer = 0;
/** kind: 'error' (default, red), 'ok' (green) or 'info' (neutral); the last two fade on their own. */
function notice(msg, kind = 'error') {
  const n = $('notice');
  clearTimeout(noticeTimer);
  n.textContent = msg || '';
  n.hidden = !msg;
  n.dataset.kind = kind;
  if (msg && kind !== 'error') noticeTimer = setTimeout(() => { n.hidden = true; }, 5000);
}

// ── split options popup: what to prepare, how many stems, quality ──
const splitDlg = $('split-dlg');
let splitRun = null;
function askSplit(what, run) {
  splitRun = run;
  $('split-what').textContent = what;
  syncTask();
  splitDlg.showModal();
  loadQuality();
}
$('split-go').addEventListener('click', () => { const run = splitRun; splitRun = null; splitDlg.close(); if (run) run(); });
for (const id of ['split-close', 'split-cancel']) $(id).addEventListener('click', () => { splitRun = null; splitDlg.close(); });

// ── omnibox ──
const syncTask = () => { $('split-stems').hidden = $('task').value === 'chords'; };
$('task').addEventListener('change', () => { syncTask(); try { localStorage.setItem('stems:task', $('task').value); } catch { /* ignore */ } });
$('omni').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearTimeout(previewTimer);
  const text = $('q').value.trim();
  if (!text) return;
  const picked = optionRows().find((r) => r.getAttribute('aria-selected') === 'true');
  if (picked && !resultsBox.hidden) { picked.go(); return; }
  notice('');
  location.hash = '#/';
  if (/^(https?:\/\/open\.spotify\.com\/(intl-[a-z-]+\/)?(album|playlist|artist)\/|spotify:(album|playlist|artist):)/i.test(text)) {
    closeResults();
    hidePreview();
    plPicker.openUrl(text);
  } else if (isLink(text)) {
    closeResults();
    hidePreview();
    askSplit(text, () => startProcess(text, $('quality').value));
  } else {
    await runSearch(text);
  }
});

const SEARCH_PAGE = 10;
let searchRun = 0;
const isLink = (text) => /^(https?:\/\/|www\.|(m\.|music\.)?youtu|spotify:)/i.test(text) || /^[\w-]{11}$/.test(text);

const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ё', 'е').replaceAll('ß', 'ss');
const searchWords = (text) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** One edit apart (substitution, insertion, deletion or swapped neighbours). */
function nearWord(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (i === a.length || i === b.length) return true;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

/** How well one typed word matches a field's words: whole word > start of a word > inside a word > a typo away. */
function wordScore(w, words) {
  let best = 0;
  for (const x of words) {
    if (x === w) return 4;
    if (x.startsWith(w)) best = Math.max(best, 3);
    else if (x.includes(w)) best = Math.max(best, 1.5);
    else if (w.length >= 4 && best < 1 && (nearWord(w, x.slice(0, w.length)) || nearWord(w, x))) best = 1;
  }
  return best;
}

/** Library songs for the typed words, best first: every word must hit the title, channel or matched video name (as you type, typos and accents forgiven). */
function libraryMatches(q) {
  const words = searchWords(q);
  if (!words.length) return [];
  const out = [];
  for (const it of state.library) {
    if (!it.models.length) continue;
    const title = searchWords(it.title), other = searchWords(`${it.channel} ${it.match?.title ?? ''}`);
    let score = 0;
    for (const w of words) {
      const s = Math.max(wordScore(w, title), 0.6 * wordScore(w, other));
      if (!s) { score = 0; break; }
      score += s;
    }
    if (score && words.every((w, i) => title[i]?.startsWith(w))) score += 3; // the title begins with what was typed
    if (score) out.push([score, it]);
  }
  return out.sort((x, y) => y[0] - x[0]).slice(0, 6).map((x) => x[1]);
}

const resultsBox = $('results');
const qInput = $('q');
let rowId = 0;

function closeResults() {
  resultsBox.hidden = true;
  qInput.setAttribute('aria-expanded', 'false');
  qInput.removeAttribute('aria-activedescendant');
}

function openResults() {
  resultsBox.hidden = false;
  qInput.setAttribute('aria-expanded', 'true');
}

const optionRows = () => [...resultsBox.querySelectorAll('[role=option]')];

function activateRow(row) {
  for (const r of optionRows()) r.setAttribute('aria-selected', String(r === row));
  if (row) { qInput.setAttribute('aria-activedescendant', row.id); row.scrollIntoView({ block: 'nearest' }); } else qInput.removeAttribute('aria-activedescendant');
}

function libraryRow(it) {
  const open = () => {
    closeResults();
    hidePreview();
    state.plist = null;
    location.hash = `#/v/${it.id}/${it.models.includes(state.defaultModel) ? state.defaultModel : it.models[0]}`;
  };
  const pic = el('div', { className: 'pic' }, paintCover(el('img', { alt: '' }), it.id));
  const info = el('div', { className: 'info' }, el('div', { className: 't', textContent: it.title }),
    el('div', { className: 's', textContent: `${it.channel}${it.duration ? ' · ' + fmt(it.duration) : ''}` }));
  const go = el('span', { className: 'btn small go', textContent: 'Open' });
  const row = el('div', { className: 'result lib', role: 'option', id: `opt-${++rowId}` }, pic, info, go);
  row.addEventListener('click', open);
  row.go = open;
  return row;
}

function resultRow(it) {
  const pic = el('button', { className: 'pic', type: 'button', tabIndex: -1, title: 'Preview', ariaLabel: `Preview ${it.title}` },
    paintCover(el('img', { alt: '' }), it.id, { local: ytThumb(it.id) }));
  const info = el('div', { className: 'info' }, el('div', { className: 't', textContent: it.title }),
    el('div', { className: 's', textContent: `${it.channel}${it.duration ? ' · ' + fmt(it.duration) : ''}` }));
  const go = el('span', { className: 'btn small go', textContent: inLibrary(it.id) ? 'Open' : 'Split' });
  const row = el('div', { className: 'result', role: 'option', id: `opt-${++rowId}` }, pic, info, go);
  const run = () => { closeResults(); hidePreview(); startProcess(it.id, $('quality').value); };
  const split = () => { if (inLibrary(it.id)) run(); else askSplit(it.title, run); };
  // the preview lives on the home page; elsewhere a click goes straight to the split
  const preview = () => { if ($('home').hidden) split(); else showPreview(it, true); };
  pic.addEventListener('click', (e) => { e.stopPropagation(); preview(); });
  info.addEventListener('click', preview);
  go.addEventListener('click', split);
  row.go = split;
  return row;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The dropdown under the search field, on every page: your own songs at once, YouTube after a short pause. */
async function runSearch(q, delay = 0) {
  const box = resultsBox;
  const run = ++searchRun;
  hidePreview();
  box.onscroll = null;
  const mine = libraryMatches(q);
  const web = q.trim().length >= 2;
  if (!mine.length && !web) { closeResults(); return; }
  openResults();
  box.scrollTop = 0;
  const hits = el('div', { className: 'yt-hits' });
  const head = (text) => el('p', { className: 'muted', role: 'presentation', textContent: text });
  hits.append(el('p', { className: 'muted', textContent: 'Searching…' }));
  box.replaceChildren(...(mine.length ? [head('In your library'), ...mine.map(libraryRow)] : []), ...(web ? [...(mine.length ? [head('On YouTube')] : []), hits] : []));
  activateRow(null);
  if (!web) return;
  if (delay) { await sleep(delay); if (run !== searchRun) return; }
  const seen = new Set(mine.map((it) => it.id));
  const emptyHint = () => (mine.length ? 'Nothing more found.' : 'Nothing found.');
  let offset = 0, done = false, loading = false;
  const more = async (first) => {
    if (loading || done) return;
    loading = true;
    const tail = el('p', { className: 'muted', textContent: 'Loading more…' });
    if (!first) hits.append(tail);
    try {
      const items = await api(`/api/search?q=${encodeURIComponent(q)}&offset=${offset}&limit=${SEARCH_PAGE}`);
      if (run !== searchRun) return;
      offset += SEARCH_PAGE;
      const fresh = items.filter((it) => !seen.has(it.id));
      fresh.forEach((it) => seen.add(it.id));
      if (items.length < SEARCH_PAGE || (!fresh.length && !first)) done = true;
      if (first && !fresh.length) { hits.replaceChildren(head(emptyHint())); return; }
      tail.remove();
      if (first) hits.replaceChildren();
      hits.append(...fresh.map(resultRow));
      if (done) hits.append(head('End of results.'));
    } catch (err) {
      if (run !== searchRun) return;
      tail.remove();
      if (first) {
        if (mine.length) hits.replaceChildren(head('YouTube search failed.')); else closeResults();
        notice(err.message);
      } else { done = true; notice(err.message); }
    } finally {
      loading = false;
    }
    if (run === searchRun && !done && box.scrollHeight <= box.clientHeight + 40) more(false);
  };
  box.onscroll = () => { if (box.scrollTop + box.clientHeight >= box.scrollHeight - 160) more(false); };
  await more(true);
}

// combobox keys: arrows move through the rows, Enter opens the highlighted one, Escape closes
qInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!resultsBox.hidden) { e.preventDefault(); closeResults(); } return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const text = qInput.value.trim();
  if (resultsBox.hidden) { if (text && !isLink(text)) { e.preventDefault(); runSearch(text); } return; }
  const rows = optionRows();
  if (!rows.length) return;
  e.preventDefault();
  const at = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
  const next = e.key === 'ArrowDown' ? (at + 1) % rows.length : (at <= 0 ? rows.length - 1 : at - 1);
  activateRow(rows[next]);
});
qInput.addEventListener('focus', () => {
  const text = qInput.value.trim();
  if (text && !isLink(text) && resultsBox.hidden) runSearch(text);
});
document.addEventListener('pointerdown', (e) => { if (!resultsBox.hidden && !$('omni').contains(e.target)) closeResults(); });
window.addEventListener('hashchange', closeResults);

// ── YouTube preview ──
const inLibrary = (id) => state.library.some((i) => i.id === id);

function ytId(text) {
  text = text.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?]+)/) || [])[1];
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

function showPreview(it, autoplay) {
  typedPreview = false;
  $('pv-media').pause();
  $('pv-media').hidden = true;
  $('pv-frame').hidden = false;
  const frame = $('pv-frame');
  const src = `https://www.youtube-nocookie.com/embed/${it.id}?rel=0&modestbranding=1${autoplay ? '&autoplay=1' : ''}`;
  if (frame.dataset.id !== it.id || autoplay) { frame.src = src; frame.dataset.id = it.id; }
  $('pv-title').textContent = it.title || 'YouTube video';
  $('pv-sub').textContent = it.channel ? `${it.channel}${it.duration ? ' · ' + fmt(it.duration) : ''}` : '';
  const split = $('pv-split');
  split.textContent = inLibrary(it.id) ? 'Open in studio' : cloud.has(it.id) ? 'Download from cloud' : 'Split into stems';
  split.onclick = () => {
    if (inLibrary(it.id)) { hidePreview(); $('results').hidden = true; openFrom(it.id); return; }
    if (cloud.has(it.id)) { hidePreview(); $('results').hidden = true; openFrom(it.id); return; }
    const run = () => { hidePreview(); $('results').hidden = true; startProcess(it.id, $('quality').value); };
    askSplit(it.title, run);
  };
  $('preview').hidden = false;
}

function hidePreview() {
  const media = $('pv-media');
  media.pause();
  media.removeAttribute('src');
  media.removeAttribute('poster');
  media.hidden = true;
  $('pv-frame').hidden = false;
  const frame = $('pv-frame');
  frame.removeAttribute('src');
  delete frame.dataset.id;
  $('preview').hidden = true;
}

$('pv-close').addEventListener('click', hidePreview);
let previewTimer;
let typedPreview = false; // preview opened by typing a link (vs. clicking a search result)
// The long hint is cut off in a phone's narrow search field, so phones get the short one.
if (matchMedia('(max-width: 760px)').matches) $('q').placeholder = $('q').dataset.short;
$('q').addEventListener('input', () => {
  clearTimeout(previewTimer);
  const text = $('q').value.trim();
  const id = ytId(text);
  if (text && !id && !isLink(text)) {
    if (typedPreview) { typedPreview = false; hidePreview(); }
    runSearch(text, 280);
    return;
  }
  previewTimer = setTimeout(() => {
    if (!id && !text) { searchRun++; closeResults(); }
    if (id) {
      searchRun++;
      if (location.hash !== '#/' && location.hash !== '') location.hash = '#/';
      closeResults();
      const known = state.library.find((i) => i.id === id);
      showPreview({ id, title: known?.title, channel: known?.channel, duration: known?.duration }, false);
      typedPreview = true;
    } else if (typedPreview) {
      typedPreview = false;
      hidePreview();
    }
  }, 250);
});

// ── local files ──
function sendFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.detail || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed: lost connection to the server'));
    xhr.send(body);
  });
}

function showUploadPreview(it) {
  typedPreview = false;
  const frame = $('pv-frame');
  frame.removeAttribute('src');
  frame.hidden = true;
  const media = $('pv-media');
  media.poster = thumb(it.id);
  media.src = `/media/${it.id}/source${it.ext}`;
  media.hidden = false;
  $('pv-title').textContent = it.title;
  $('pv-sub').textContent = `${it.channel}${it.duration ? ' · ' + fmt(it.duration) : ''}`;
  const split = $('pv-split');
  split.textContent = 'Split into stems';
  split.onclick = () => askSplit(it.title, () => { hidePreview(); startProcess(it.id, $('quality').value); });
  $('preview').hidden = false;
}

async function uploadFile(file) {
  if (!file) return;
  notice('');
  location.hash = '#/';
  closeResults();
  hidePreview();
  const box = $('job');
  const msg = el('span', { textContent: 'Uploading' });
  const pct = el('span', { textContent: '0%' });
  const bar = el('i');
  box.replaceChildren(el('div', { className: 'body' },
    el('div', { className: 't', textContent: file.name }),
    el('div', { className: 'bar' }, bar), el('div', { className: 'row' }, msg, pct)));
  box.hidden = false;
  try {
    const it = await sendFile(file, (f) => {
      bar.style.width = `${Math.round(f * 100)}%`;
      pct.textContent = `${Math.round(f * 100)}%`;
      if (f >= 1) msg.textContent = 'Reading tags and finding a cover';
    });
    box.hidden = true;
    await loadLibrary();
    const known = state.library.find((i) => i.id === it.id);
    if (known?.models.length) { location.hash = `#/v/${it.id}/${known.models.find((m) => m !== 'mix') || known.models[0]}`; return; }
    showUploadPreview(it);
  } catch (err) {
    box.hidden = true;
    notice(err.message);
  }
}

$('up-btn').addEventListener('click', () => $('up-file').click());
$('up-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; uploadFile(f); });
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dropping'); } });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  uploadFile(e.dataTransfer.files[0]);
});

async function startProcess(urlOrId, model, tasks = $('task').value, urgent = false) {
  try {
    const r = await api('/api/process', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: urlOrId, model, tasks, urgent }),
    });
    if (r.cached) { location.hash = `#/v/${r.videoId}/${r.model}`; return; }
    trackJob(r.job);
  } catch (err) {
    notice(err.message);
  }
}

/** Another song is open (playing, paused or still loading), or a band cloud song is playing: a song that becomes ready must not replace it. */
const otherSongOpen = (id) => player.playing || cloud.listening || (state.current ? state.current.id !== id : !$('studio').hidden);
const sayReady = (id) => notice(`${state.library.find((i) => i.id === id)?.title || 'A song'} is ready in your library`, 'info');

// Progress lives in the queue dock; this only reacts to the end of a job. Each job has its own stream,
// so starting another song never drops the first one.
function trackJob(job) {
  const es = new EventSource(`/api/jobs/${job.id}/events`);
  state.streams.add(es);
  const end = () => { es.close(); state.streams.delete(es); };
  es.onmessage = async (ev) => {
    const j = JSON.parse(ev.data);
    if (j.stage === 'error') {
      end(); queue.refresh(); if (j.message !== 'Cancelled') notice(j.message || 'Processing failed');
    } else if (j.stage === 'done') {
      end(); queue.refresh();
      await loadLibrary();
      if (otherSongOpen(j.videoId)) sayReady(j.videoId);
      else if (state.streams.size === 0) location.hash = `#/v/${j.videoId}/${j.model}`;
    }
  };
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) { end(); queue.refresh(); } };
  queue.refresh();
}

// ── library ──
async function loadLibrary() {
  state.library = await api('/api/library');
  cloud.setLocal(state.library.map((i) => i.id));
  renderLibrary();
}

// Library as cards or as a compact table of rows; the choice and the recently opened songs persist.
const RECENT = 'prismix:recent';
const store = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked: lasts this session only */ } };
const recentIds = () => { try { return JSON.parse(store(RECENT)) || []; } catch { return []; } };
const noteRecent = (id) => keep(RECENT, JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 12)));
const VIEW_ICON = {
  grid: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  list: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="13" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="13" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="13" y="13" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};
function paintView() {
  const list = store('prismix:lib-view') === 'list';
  $('library').classList.toggle('list', list);
  $('lib-view').innerHTML = VIEW_ICON[list ? 'list' : 'grid'];
  $('lib-view').title = list ? 'Show as cards' : 'Show as a list';
}
$('lib-view').addEventListener('click', () => { keep('prismix:lib-view', store('prismix:lib-view') === 'list' ? 'grid' : 'list'); paintView(); });
paintView();

async function addToPlaylist(it) { await plview.load(); plview.pick(it); }
async function removeSong(it) {
  if (!confirm(`Remove "${it.title}" and its cached stems?`)) return;
  try { await api(`/api/library/${it.id}`, { method: 'DELETE' }); await loadLibrary(); } catch (err) { notice(err.message); }
}

// Right-click menu for a song on the main page: open it, put it in a playlist, or remove it from the library.
const songMenu = $('song-menu');
let menuSong = null;
function closeSongMenu() { songMenu.hidden = true; menuSong = null; }
function openSongMenu(e, it, canRemove) {
  e.preventDefault();
  menuSong = it;
  songMenu.querySelector('[data-act="remove"]').hidden = !canRemove;
  songMenu.hidden = false;
  const r = songMenu.getBoundingClientRect();
  songMenu.style.left = `${Math.max(8, Math.min(e.clientX, innerWidth - r.width - 8))}px`;
  songMenu.style.top = `${Math.max(8, Math.min(e.clientY, innerHeight - r.height - 8))}px`;
}
songMenu.addEventListener('click', async (e) => {
  const act = e.target.closest('button')?.dataset.act;
  const it = menuSong;
  closeSongMenu();
  if (!act || !it) return;
  if (act === 'open') { state.plist = null; location.hash = `#/v/${it.id}/${it.models.includes(state.defaultModel) ? state.defaultModel : it.models[0]}`; }
  else if (act === 'add') await addToPlaylist(it);
  else if (act === 'remove') await removeSong(it);
});
document.addEventListener('click', (e) => { if (!songMenu.hidden && !e.target.closest('#song-menu')) closeSongMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSongMenu(); });
window.addEventListener('resize', closeSongMenu);
document.addEventListener('scroll', () => { if (!songMenu.hidden) closeSongMenu(); }, true);

function renderRecent() {
  const items = recentIds().map((id) => state.library.find((i) => i.id === id)).filter(Boolean);
  $('recent-sec').hidden = items.length === 0;
  $('recent').replaceChildren(...items.map((it, n) => {
    const open = it.models.includes(state.defaultModel) ? state.defaultModel : it.models[0];
    const a = el('a', { className: 'tile', href: `#/v/${it.id}/${open}`, title: it.title },
      cover(el('img', { alt: '', draggable: false }), it.id, n < 6),
      el('b', { textContent: it.title }),
      el('small', { className: 'muted', textContent: it.channel }));
    a.addEventListener('click', () => { state.plist = null; });
    const add = el('button', { className: 'add', type: 'button', textContent: '+', title: 'Add to playlist', ariaLabel: 'Add to playlist' });
    add.addEventListener('click', async (e) => { e.preventDefault(); e.stopPropagation(); await addToPlaylist(it); });
    a.append(add);
    a.addEventListener('contextmenu', (e) => openSongMenu(e, it, false));
    return a;
  }));
}

function renderLibrary() {
  renderRecent();
  const lib = $('library');
  $('empty').hidden = state.library.length > 0;
  $('lib-count').textContent = state.library.length ? `${state.library.length} track${state.library.length > 1 ? 's' : ''}` : '';
  lib.replaceChildren(...state.library.map((it, n) => {
    const open = it.models.includes(state.defaultModel) ? state.defaultModel : it.models[0];
    const card = el('div', { className: 'card', role: 'link', tabIndex: 0, title: it.title },
      cover(el('img', { className: 'cover', alt: '' }), it.id, n < 12),
      el('span', { className: 'dur', textContent: fmt(it.duration) }),
      el('div', { className: 'meta' },
        el('div', { className: 'title', textContent: it.title }),
        el('div', { className: 'sub', textContent: it.channel }),
        el('div', { className: 'badges' }, ...it.models.map((m) => modelBadge(m, it.quality?.[m])), ...[instrumentMarks(it.tabs)].filter(Boolean))));
    const del = el('button', { className: 'del', type: 'button', innerHTML: ICON.trash, title: 'Remove from library', ariaLabel: 'Remove from library' });
    del.addEventListener('click', async (e) => { e.stopPropagation(); await removeSong(it); });
    const add = el('button', { className: 'add', type: 'button', textContent: '+', title: 'Add to playlist', ariaLabel: 'Add to playlist' });
    add.addEventListener('click', async (e) => { e.stopPropagation(); await addToPlaylist(it); });
    const pub = cloud.badge(it, open);
    card.append(add, del, pub);
    dragSong(card, it.id);
    const go = () => { state.plist = null; location.hash = `#/v/${it.id}/${open}`; };
    card.addEventListener('click', go);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    card.addEventListener('contextmenu', (e) => openSongMenu(e, it, true));
    return card;
  }));
}

// The whole card is the drag handle: the cover image must not start its own (picture-only) drag, and the ghost is the card itself.
function dragSong(card, id) {
  card.draggable = true;
  card.querySelectorAll('img').forEach((i) => { i.draggable = false; });
  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-prismix-song', id);
    e.dataTransfer.effectAllowed = 'copy';
    const r = card.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.classList.add('drag-ghost');
    // The ghost sits off-screen, where lazy images never load: its covers must be ready now, taken from the card's own decoded pictures.
    ghost.querySelectorAll('img').forEach((i) => { i.loading = 'eager'; i.decoding = 'sync'; i.classList.add('ok'); });
    ghost.style.width = `${r.width}px`;
    document.body.append(ghost);
    e.dataTransfer.setDragImage(ghost, e.clientX - r.left, e.clientY - r.top);
    requestAnimationFrame(() => { ghost.remove(); card.classList.add('lifted'); document.body.classList.add('song-drag'); });
  });
  card.addEventListener('dragend', () => { card.classList.remove('lifted'); document.body.classList.remove('song-drag'); });
}

/** The stem-set badge; a ★ in front of it means the set was split at Max quality (lower levels are named in the tooltip). */
const QUALITY_LABEL = { fast: 'Fast', standard: 'Standard', high: 'High', max: 'Max' };
const modelBadge = (m, q) => {
  const known = QUALITY_LABEL[q];
  const text = modelLabel(m);
  return el('span', {
    className: `badge${q === 'max' ? ' q-max' : ''}`,
    textContent: q === 'max' ? `★ ${text}` : text,
    title: !known ? '' : q === 'max' ? 'Split at Max quality: the cleanest stems' : `Split at ${known} quality. Reprocess in Settings for Max.`,
  });
};
const modelLabel = (id) => state.models.find((m) => m.id === id)?.label || id;

// ── router ──
window.addEventListener('hashchange', route);

async function route() {
  const pm = location.hash.match(/^#\/p\/(\w+)$/);
  if (pm) { showHome(true); await plview.show(pm[1]); return; }
  plview.stop();
  $('home').classList.remove('inpl');
  const m = location.hash.match(/^#\/v\/([\w-]{11})\/(\w+)(?:\?t=(\d+(?:\.\d+)?))?$/);
  if (!m) { showHome(); return; }
  const at = m[3] == null ? null : Number(m[3]);
  if (at != null) history.replaceState(null, '', `#/v/${m[1]}/${m[2]}`); // the moment is spent once the song is open
  if (at != null && !state.library.some((i) => i.id === m[1])) await fetchShared(m[1]);
  await openStudio(m[1], m[2]);
  if (at != null && state.current?.id === m[1]) player.seek(Math.min(at, player.duration || at));
}

/** A shared song this computer lacks comes from the band cloud first; if it is not there the open fails with the usual notice. */
async function fetchShared(id) {
  $('loading').hidden = false;
  $('loading-text').textContent = 'Downloading the shared song from the cloud…';
  try { await cloud.fetchSong(id); } catch (e) { notice(e.message); }
}

function showHome(inPlaylist = false) {
  state.token++;
  video.hide(); // gives the stems back if the video's sound was on, so saved prefs are the real mix
  $('nt-toggle').hidden = true;
  $('studio-nav').hidden = true;
  $('sn-next').hidden = true;
  closeStudioPlaylist();
  if (state.current) {
    savePrefs();
    flushSetup();
    if (player.playing) startBackground(); else { player.dispose(); state.current = null; clearAccent(); }
  } else clearAccent();
  followBtn.hide();
  score.close();
  tabView.close();
  lyrics.close();
  markers.close();
  skips.close();
  video.hide();
  $('studio').hidden = true;
  $('dock').hidden = true;
  $('now-song').hidden = true;
  $('home').hidden = false;
  $('home').classList.toggle('inpl', inPlaylist);
  document.title = 'Prismix';
  loadLibrary().then(() => plview.load()).then(() => plview.rerender()).catch((e) => notice(e.message));
}

// ── background playback: a song keeps playing when you leave the studio, with a mini player on the library ──
let miniTimer = 0;
function startBackground() {
  state.bg = true;
  const { id, meta } = state.current;
  cover($('mini-cover'), id);
  $('mini-title').textContent = nameOf(id, meta).title;
  $('mini-open').href = `#/v/${id}/${state.current.model}`;
  $('mini').hidden = false;
  paintMini();
  miniTimer = setInterval(paintMini, 500);
}
function endBackground() {
  state.bg = false;
  clearInterval(miniTimer);
  $('mini').hidden = true;
}
function paintMini() {
  $('mini-play').innerHTML = player.playing ? ICON.pause : ICON.play;
  $('mini-play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  $('mini-time').textContent = `${fmt(skips.editedPosition(player.position))} / ${fmt(skips.editedDuration())}`;
  $('mini-bar').style.width = `${Math.min(100, (player.position / Math.max(player.duration, 1)) * 100)}%`;
}
$('mini-play').addEventListener('click', () => { metronome.toggle(); paintMini(); });
$('mini-close').addEventListener('click', () => { player.dispose(); state.current = null; clearAccent(); endBackground(); });

// Phones: drag the grip at the top of the player down to leave it (the song keeps playing in the mini player).
{
  const grip = $('grip');
  let y0 = null;
  grip.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  grip.addEventListener('touchend', (e) => {
    if (y0 != null && e.changedTouches[0].clientY - y0 > 70) location.hash = '#/';
    y0 = null;
  });
  grip.addEventListener('click', () => { location.hash = '#/'; });
}

// ── studio ──
/** What is shared about how the song is played: audio key, chords-only shift, guitar tuning. */
const currentSetup = () => ({ semitones: player.semitones, chordKey: player.chordKey, chordLock: player.chordLock, tuning: score.tuning.get(), skips: skips.ranges() });
let setupTimer;
/** Saves the setup on this computer and, for cloud songs, for everybody; waits for the sliders to settle. */
function saveSetup() {
  const c = state.current;
  if (!c) return;
  clearTimeout(setupTimer);
  setupTimer = setTimeout(flushSetup, 800);
}
/** Sends a waiting change now: also on the way out of a song, where the timer would find it gone. */
function flushSetup() {
  clearTimeout(setupTimer);
  setupTimer = 0;
  const c = state.current;
  if (!c?.setup) return;
  const now = currentSetup();
  if (JSON.stringify(now) === JSON.stringify(c.setup)) return;
  // only what was changed here goes over the setup last seen on the server, so another device's newer key or skips are not undone
  const mine = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(c.setup[k])));
  c.shared = { ...c.shared, ...mine };
  c.setup = now;
  c.saving = (c.saving || 0) + 1;
  api(`/api/library/${c.id}/setup`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c.shared), keepalive: true })
    .then((s) => {
      if (c.saving === 1 && c.setup === now) takeSkips(c, s);
      if (mine.skips) plview.load().then(() => plview.rerender()); // the playlist times count the skips
    })
    .catch(() => { /* not shared this time */ }).finally(() => { c.saving--; });
}
/** The skips of a setup: the ones marked by hand, else the stretches without music. */
const skipsOf = (setup) => setup.skips ?? setup.autoSkips ?? [];
/** The setup as the server has it now: remembered, and its skips shown unless they are being changed here. */
function takeSkips(c, setup) {
  c.shared = setup;
  if (state.current !== c || setupTimer || JSON.stringify(skipsOf(setup)) === JSON.stringify(c.setup.skips)) return;
  skips.adopt(skipsOf(setup));
  c.setup = { ...c.setup, skips: skips.ranges() };
}
/** Skips changed on another device reach the song that is open here: looked for when the window comes back and once a minute, never while playing. */
async function refreshSkips() {
  const c = state.current;
  const idle = () => state.current === c && !!c?.setup && !player.playing && !setupTimer && !c.saving && !document.hidden;
  if (!idle() || state.bg) return;
  const before = JSON.stringify(c.setup);
  const setup = await api(`/api/library/${c.id}/setup`).catch(() => null);
  if (!setup || !idle() || JSON.stringify(c.setup) !== before) return; // edited here meanwhile: that edit goes out instead
  takeSkips(c, setup);
}
window.addEventListener('focus', refreshSkips);
setInterval(refreshSkips, 60000);
const prefKey = (id) => `stems:${id}`;
function savePrefs() {
  const c = state.current;
  if (!c || !player.stems.length) return;
  const prefs = {
    tempo: player.tempo, semitones: player.semitones, cents: player.cents, formants: player.formants,
    mute: player.stems.filter((s) => s.muted).map((s) => s.name),
    solo: player.stems.filter((s) => s.solo).map((s) => s.name),
    vol: Object.fromEntries(player.stems.map((s) => [s.name, s.volume])),
  };
  try { localStorage.setItem(prefKey(c.id), JSON.stringify(prefs)); } catch { /* storage full or disabled */ }
}
function loadPrefs(id) {
  try { return JSON.parse(localStorage.getItem(prefKey(id))) || {}; } catch { return {}; }
}

/** Uploaded files can be renamed right in the title; songs from YouTube/Spotify keep their names. */
function setTitle(id, title, full = title) {
  const h = $('th-title');
  h.textContent = title;
  h.contentEditable = isUpload(id) ? 'plaintext-only' : 'false';
  h.title = isUpload(id) ? 'Click to rename' : full; // the whole title as published
  h.classList.toggle('renamable', isUpload(id));
  h.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); h.blur(); } else if (e.key === 'Escape') { h.textContent = title; h.blur(); } e.stopPropagation(); };
  h.onblur = async () => {
    const next = h.textContent.replace(/\s+/g, ' ').trim();
    if (!isUpload(id) || !next || next === title) { h.textContent = title; return; }
    try {
      const info = await api(`/api/library/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: next }) });
      title = info.title;
      h.textContent = title;
      document.title = windowTitle({ title, artist: info.channel });
      $('now-title').textContent = title;
      const entry = state.library.find((i) => i.id === id);
      if (entry) entry.title = title;
      if (state.current?.id === id) state.current.meta.title = title;
    } catch (err) { h.textContent = title; notice(err.message); }
  };
}

async function openStudio(id, model) {
  const token = ++state.token;
  noteRecent(id);
  video.hide(); // gives the stems back if the video's sound was on, so saved prefs are the real mix
  if (state.bg && state.current?.id === id && state.current.model === model) {
    // back to the song that kept playing while the library was open: the stems are still loaded, only the views need to come back
    endBackground();
    $('home').hidden = true;
    $('studio').hidden = false;
    $('now-song').hidden = false;
    mountStudio(id, model, state.current.meta, token);
    return;
  }
  if (state.current) { savePrefs(); flushSetup(); player.dispose(); state.current = null; }
  endBackground();
  score.close();
  tabView.close();
  lyrics.close();
  markers.close();
  skips.close();
  video.hide();
  $('home').hidden = true;
  $('studio').hidden = false;
  $('dock').hidden = true;
  $('mixer').classList.add('busy');
  $('loading').hidden = false;
  $('loading-bar').style.width = '0%';
  $('loading-text').textContent = 'Loading stems…';

  let meta;
  try {
    meta = await api(`/api/library/${id}/${model}`);
  } catch (err) {
    if (token !== state.token) return;
    location.hash = '#/';
    notice(err.message);
    return;
  }
  if (token !== state.token) return;

  const entry = state.library.find((i) => i.id === id);
  const available = entry?.models || [model];
  cover($('th-cover'), id);
  const name = nameOf(id, meta);
  setTitle(id, name.title, meta.title);
  $('th-sub').textContent = `${name.artist ? `${name.artist} · ` : ''}${fmt(meta.duration)}${plNow() ? ` · ${plNow().name}` : ''}`;
  document.title = windowTitle(name);
  $('now-song').hidden = false;
  $('now-title').textContent = name.title;
  $('now-artist').textContent = name.artist;
  $('now-song').title = `${name.title}${name.artist ? ` – ${name.artist}` : ''}. Click to go to the top of the page`;
  renderModelSwitch(id, model, available);
  renderMixer(meta);

  try {
    await player.load(meta, `/media/${id}/${model}`, (f) => {
      if (token === state.token) $('loading-bar').style.width = `${Math.round(f * 100)}%`;
    });
  } catch (err) {
    if (token !== state.token) return;
    location.hash = '#/';
    notice(err.message);
    return;
  }
  if (token !== state.token) { player.dispose(); return; }
  state.current = { id, model, meta };
  state.baseBpm = 0;
  metronome.setStructure(null);
  state.baseKey = null;
  rehearse.setBeats([]);
  lyrics.setBeats([]);
  fetch(`/media/${id}/structure.json`).then((r) => (r.ok ? r.json() : null)).then((s) => { if (state.current?.id === id) { state.baseBpm = s?.bpm || 0; state.baseKey = s?.key || null; rehearse.setBeats(s?.beats); lyrics.setBeats(s?.beats); metronome.setStructure(s); syncDock(); } }).catch(() => {});
  $('nt-toggle').hidden = false;
  stickers.load();
  const setup = await api(`/api/library/${id}/setup`).catch(() => ({}));
  if (token !== state.token) { player.dispose(); return; }
  applyPrefs({ ...loadPrefs(id), ...(setup.semitones != null && { semitones: setup.semitones }) });
  // setups saved before the lock existed held the chords' offset from the audio's key
  const legacy = setup.chordLock == null && !!setup.chordKey;
  player.setChordLock(true);
  if (setup.chordLock === false || legacy) {
    player.setChordLock(false);
    player.setChordKey(legacy ? player.semitones + setup.chordKey : setup.chordKey ?? 0);
  }
  score.tuning.set(setup.tuning ?? 'std');
  skips.open(id, skipsOf(setup));
  state.current.setup = currentSetup();
  state.current.shared = setup;
  band.publish();
  $('loading').hidden = true;
  $('mixer').classList.remove('busy');
  mountStudio(id, model, meta, token);
}

/** The views of an opened studio; also used when coming back to a song that kept playing in the background. */
function mountStudio(id, model, meta, token) {
  setAccent(`/media/${id}/thumb.jpg`);
  $('nt-toggle').hidden = false;
  $('dock').hidden = false;
  syncDock();
  syncPlaylistNav();
  syncMixer();
  syncFrame();
  if (isUpload(id)) video.hide(); else video.setTrack(id);
  score.syncSeed();
  score.open(id, model, meta, token, (t) => t === state.token);
  lyrics.open(id);
  sources.setTrack(id);
  tabView.open(id);
  markers.open(id);
  skips.open(id);
  offerVoiceSplit(id, model);
}

/** Follows a queue job until it ends: calls `tick(job)` on every look, resolves with the finished job (stage "done"), rejects when it fails. */
async function followJob(jobId, tick) {
  for (;;) {
    const job = (await api('/api/jobs').catch(() => [])).find((j) => j.id === jobId);
    if (!job) throw new Error('The job is gone from the queue');
    tick(job);
    if (job.stage === 'done') return job;
    if (job.stage === 'error') throw new Error(job.message || 'Failed');
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** The button that splits the vocal stem into lead and backing. Hidden when the song is split or was checked and has a single voice;
 *  highlighted when a second voice with its own melody was found; plain (and unchecked) otherwise. With harmony detection on, a song
 *  not yet checked is checked now: as a job in the processing queue, like the split itself. */
function offerVoiceSplit(id, model) {
  const btn = $('voice-split');
  btn.hidden = true;
  btn.classList.remove('found');
  if (model === 'mix') return;
  const here = () => state.current?.id === id;
  const label = (j) => (j.stage === 'queued' ? 'Waiting in the queue…' : `Splitting voices… ${Math.round(j.progress * 100)}%`);
  const show = (st) => {
    const again = st.split && !st.singers; // cut into lead and backing already: a duet can be cut by singer instead
    if (!here() || !st.hasVocals || (st.split && !again) || (again && (st.harmony?.duet === false || st.oneSinger)) || (!st.split && st.harmony?.harmony === false)) { btn.hidden = true; return; }
    const duet = st.harmony?.duet === true;
    const found = st.harmony?.harmony === true;
    btn.hidden = false;
    btn.classList.toggle('found', found);
    btn.disabled = false;
    btn.textContent = again ? 'Split by singer' : duet ? 'Split duet' : found ? 'Split harmony' : 'Split vocals';
    btn.title = again ? 'A duet: put each singer on a stem of their own, wherever the lead passes from one to the other'
      : duet ? 'Two singers were found: one stem for each, even where the lead passes from one to the other'
      : found ? 'A second voice with its own melody was found: split it from the lead' : 'Separate the lead singer from any backing voices, or the two singers of a duet (a minute or two; the first run downloads ~600 MB)';
    btn.onclick = async () => {
      btn.disabled = true;
      btn.textContent = 'Queueing…';
      try {
        const { job } = await api(`/api/voices/${id}/${model}${again ? '/singers' : ''}`, { method: 'POST' });
        queue.refresh();
        if (job) await followJob(job.id, (j) => { if (here()) btn.textContent = label(j); });
        queue.refresh();
        if (here()) openStudio(id, model);
      } catch (err) {
        notice(err.message);
        show(st);
      }
    };
  };
  api(`/api/voices/${id}/${model}`).then(async (st) => {
    show(st);
    if (!here() || state.current.meta.fromCloud || st.harmony || st.split || !st.hasVocals) return;
    const e = await api('/api/enhance').catch(() => null);
    if (!e || e.level === 'off') return; // detection is opt-in: it runs a 600 MB model over the song
    const r = await api(`/api/voices/${id}/${model}/detect`, { method: 'POST' }).catch(() => null);
    if (!r) return;
    if (r.job) {
      queue.refresh();
      await followJob(r.job.id, () => {}).catch(() => null);
      queue.refresh();
      if (!here()) return;
      show(await api(`/api/voices/${id}/${model}`));
    } else if (r.harmony) show({ ...st, harmony: r.harmony });
  }).catch(() => { /* the split is optional */ });
}

api('/api/version').then((v) => {
  const a = $('ver');
  a.textContent = `v${v.version}`;
  a.title = `Prismix ${v.version}: click to check for updates`;
  a.hidden = false;
  wireEggs({ label: a, version: v.version, notice });
}).catch(() => { /* the version label is optional */ });

let updateWired = false;

/** Asks the server whether a newer release exists (`force` skips its cache) and shows it; wires the install controls once. */
async function checkUpdates(force = false) {
  const u = force ? await fetch('/api/update/check', { method: 'POST' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText)))) : await api('/api/update');
  if (!u.available || updateWired) return u;
  updateWired = true;
  wireUpdate(u);
  return u;
}

function wireUpdate(u) {
  const a = $('upd');
  a.hidden = false;
  $('upd-none').hidden = true;
  $('settings-btn').dataset.update = '1';
  $('settings-btn').title = `Settings · update to v${u.latest} available`;
  a.textContent = `Update to v${u.latest}`;
  if (!u.installable) {
    a.href = u.download || u.url;
    a.title = u.download ? 'Download the new installer, then run it' : 'Open the release page';
    return;
  }
  // Packaged app: the server downloads the release by itself; the user only picks when to restart.
  a.removeAttribute('target');
  a.href = u.url;
  const label = { downloading: 'Downloading', installing: 'Installing', restarting: 'Restarting' };
  let busy = false;
  const dlg = $('update-dialog');
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // no Escape while files are being swapped
  const progress = (pct, msg) => {
    if (!dlg.open) dlg.show();
    $('update-dlg-msg').textContent = msg;
    $('update-dlg-bar').firstElementChild.style.width = `${pct}%`;
    $('update-dlg-pct').textContent = pct ? `${pct}%` : '';
  };
  const fail = (why) => { busy = false; dlg.open && dlg.close(); a.textContent = 'Update failed, open download'; a.href = u.download || u.url; a.target = '_blank'; a.title = why; };
  const toast = $('update-toast');
  const hideToast = () => { toast.hidden = true; sessionStorage.setItem(`upd-later-${u.latest}`, '1'); };
  $('update-toast-close').addEventListener('click', hideToast);
  const show = (st) => {
    const pct = Math.round((st.percent ?? 0) * 100);
    const live = st.state in label;
    const ready = st.state === 'ready';
    a.dataset.ready = ready ? '1' : '';
    a.textContent = ready ? `Install update v${u.latest}` : live ? `${label[st.state]} · ${pct}%` : `Update to v${u.latest}`;
    a.title = ready ? (st.waiting ? `Waiting until Prismix stops ${st.waiting}` : 'The update is downloaded. Install it and Prismix restarts by itself') : 'Download and install the update, then restart Prismix';
    a.classList.toggle('is-wait', ready && !!st.waiting);
    a.setAttribute('aria-disabled', String(ready && !!st.waiting));
    if (ready && st.waiting) a.textContent = `Install update · after ${st.waiting}`;
    // Nothing is running any more: say so with a popup (once per version and session), plus the banner the host sends
    $('update-toast-title').textContent = `Prismix ${u.latest} is ready`;
    toast.hidden = !(ready && !st.waiting && !live && !sessionStorage.getItem(`upd-later-${u.latest}`));
    if (busy || live) progress(pct, st.message || `${label[st.state] ?? 'Updating'}…`);
    $('upd-bar').hidden = !live;
    $('upd-bar').firstElementChild.style.width = `${pct}%`;
    $('upd-msg').textContent = live || st.state === 'ready' ? st.message || '' : '';
    $('upd-msg').hidden = !$('upd-msg').textContent;
  };
  const poll = async () => {
    const st = await api('/api/update').catch(() => null);
    if (!st) { a.textContent = 'Restarting…'; if (busy) progress(100, 'Restarting Prismix…'); return setTimeout(poll, 800); } // server gone: the app is swapping itself
    if (st.state === 'error') return fail(st.error);
    show(st);
    if (st.state === 'ready' && !busy) { setTimeout(poll, 4000); return; }
    setTimeout(poll, st.state === 'idle' ? 10000 : 600);
  };
  a.addEventListener('click', async (e) => {
    if (a.target === '_blank') return; // after a failure it is a plain download link
    e.preventDefault();
    go(!!a.dataset.ready);
  });
  async function go(ready) {
    if (busy) return;
    if (a.classList.contains('is-wait')) { notice(`Prismix will be ready to restart after ${a.textContent.split('after ')[1]}`, 'info'); return; }
    busy = true;
    toast.hidden = true;
    a.textContent = 'Starting…';
    progress(0, 'Starting the update…');
    const r = await fetch(ready ? '/api/update/restart' : '/api/update/install', { method: 'POST' });
    if (r.status === 409) { busy = false; dlg.close(); notice((await r.text().then((t) => { try { return JSON.parse(t).detail; } catch { return t; } })), 'info'); poll(); return; }
    if (!r.ok) return fail(await r.text());
    poll();
  }
  $('update-toast-go').addEventListener('click', () => go(true));
  poll();
}

// Look at launch, every few minutes while the window is open (the host app keeps its own fresh copy, so this is cheap), again
// whenever the window comes back after a while (the laptop slept, the app sat in the background), and on demand.
const UPDATE_EVERY = 2 * 60 * 1000;
let updateCheckedAt = Date.now();
const lookForUpdate = () => {
  if (updateWired || document.visibilityState !== 'visible' || Date.now() - updateCheckedAt < UPDATE_EVERY - 1000) return;
  updateCheckedAt = Date.now();
  checkUpdates().catch(() => {});
};
checkUpdates().catch(() => { /* the update notice is optional */ });
setInterval(lookForUpdate, UPDATE_EVERY);
document.addEventListener('visibilitychange', lookForUpdate);
$('tabfolder-btn').addEventListener('click', async () => {
  const b = $('tabfolder-btn');
  const api = window.pywebview?.api;
  let folder = '';
  try { folder = api?.pick_folder ? await api.pick_folder() : (prompt('Folder with Guitar Pro, MusicXML or MIDI files:') || ''); } catch { /* cancelled */ }
  if (!folder) return;
  b.disabled = true;
  b.textContent = 'Matching…';
  try {
    const r = await fetch('/api/tabfiles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || 'failed');
    notice(j.matched.length
      ? `Matched ${j.matched.length} song${j.matched.length > 1 ? 's' : ''} from ${j.scanned} files: ${j.matched.slice(0, 3).map((m) => m.title).join(', ')}${j.matched.length > 3 ? '…' : ''}`
      : `No song matched among ${j.scanned} files`, 'info');
  } catch (e) { notice(`Tab folder: ${e.message}`, 'error'); }
  b.disabled = false;
  b.textContent = 'Pick a folder…';
});
async function checkNow() {
  const b = $('upd-check');
  if (b.disabled) return;
  b.disabled = true;
  b.textContent = 'Checking…';
  try {
    const u = await checkUpdates(true);
    if (u.failed) throw new Error('offline');
    updateCheckedAt = Date.now();
    notice(u.available ? `Prismix ${u.latest} is available` : `Prismix ${u.current ?? ''} is the latest version`.replace('  ', ' '), 'info');
  } catch { notice('Could not reach GitHub to check for updates', 'error'); }
  b.disabled = false;
  b.textContent = 'Check for updates';
}
$('upd-check').addEventListener('click', checkNow);
$('ver').addEventListener('click', (e) => { if (!e.shiftKey) checkNow(); });

function renderModelSwitch(id, current, available) {
  const box = $('th-models');
  box.replaceChildren(...state.models.filter((m) => (m.legacy ? m.id === current : available.includes(m.id) || m.id !== 'mix')).map((m) => {
    const have = available.includes(m.id);
    const b = el('button', { type: 'button', className: have ? '' : 'todo', textContent: m.label, title: m.hint });
    b.setAttribute('aria-pressed', String(m.id === current));
    b.addEventListener('click', async () => {
      if (m.id === current) return;
      if (have) { location.hash = `#/v/${id}/${m.id}`; return; }
      await startProcess(id, m.id, 'all');
    });
    return b;
  }));
}

/** What a stem is called on screen: your own takes are "name (rec)", lead and backing lose their underscore. */
const stemLabel = (s) => (s.recorded ? `${s.label || s.name.replace(/^rec_/, '').replace(/_[0-9a-f]{4}$/, '').replace(/_/g, ' ')} (rec)` : s.name.replace('_', ' '));
const isVoice = (n) => n === 'vocals' || n.startsWith('vocals_'); // the whole vocal stem, or its lead and backing parts
let shownPresets = []; // the quick mixes on screen: the fixed ones, plus one pair per singer of a duet
const PRESETS = [
  { label: 'All', mute: () => [] },
  { label: 'No vocals', mute: (names) => names.filter(isVoice) },
  { label: 'Vocals only', mute: (names) => names.filter((n) => !isVoice(n)) },
  { label: 'No lead vocal', mute: () => ['vocals_lead'], when: (names) => names.includes('vocals_lead') },
  { label: 'Lead only', mute: (names) => names.filter((n) => n !== 'vocals_lead'), when: (names) => names.includes('vocals_lead') },
  { label: 'No drums', mute: () => ['drums'] },
  { label: 'No bass', mute: () => ['bass'] },
  { label: 'Drums & bass', mute: (names) => names.filter((n) => !['drums', 'bass'].includes(n)) },
];

/** The delete button of a stem you recorded (the separated stems have none): the first press asks, the second deletes. */
function dropButton(s, meta) {
  const b = el('button', { type: 'button', className: 'tog drop', textContent: '×', title: 'Delete this recording' });
  let armed = 0;
  b.addEventListener('click', async () => {
    if (!armed) {
      b.textContent = 'Delete?';
      b.classList.add('armed');
      armed = setTimeout(() => { armed = 0; b.textContent = '×'; b.classList.remove('armed'); }, 3500);
      return;
    }
    clearTimeout(armed);
    b.disabled = true;
    try {
      const id = state.current?.id, model = state.current?.model;
      const r = await api(`/api/recordings/${id}/${model}/${encodeURIComponent(s.name)}`, { method: 'DELETE' });
      notice(r.cloud ? 'Recording deleted here and in the band cloud' : 'Recording deleted', 'ok');
      if (state.current?.id === id) openStudio(id, model);
    } catch (e) { b.disabled = false; armed = 0; b.textContent = '×'; b.classList.remove('armed'); notice(e.message); }
  });
  return b;
}

function renderMixer(meta) {
  const names = meta.stems.map((s) => s.name);
  // presets
  const singers = names.filter((n) => /^vocals_(male|female|low|high)$/.test(n)); // the two singers of a duet
  shownPresets = [...PRESETS, ...singers.flatMap((n) => {
    const who = n.slice(7);
    return [{ label: `No ${who} voice`, mute: () => [n] }, { label: `${who[0].toUpperCase()}${who.slice(1)} voice only`, mute: (all) => all.filter((m) => m !== n) }];
  })];
  $('presets').replaceChildren(...shownPresets.filter((p) => p.label === 'All' || (p.when ? p.when(names) : names.some(isVoice))).map((p) => {
    const b = el('button', { type: 'button', className: 'chip', textContent: p.label });
    b.dataset.preset = p.label;
    b.addEventListener('click', () => { player.clearSolo(); player.setMuteSet(p.mute(names)); });
    return b;
  }));
  // rows
  const ctl = $('ctl-col');
  const lanes = $('lane-col');
  ctl.querySelectorAll('.stem').forEach((n) => n.remove());
  lanes.querySelectorAll('.lane').forEach((n) => n.remove());
  meta.stems.forEach((s, i) => {
    const mute = el('button', { type: 'button', className: 'tog', textContent: 'M', title: 'Mute' });
    mute.dataset.kind = 'mute';
    const solo = el('button', { type: 'button', className: 'tog', textContent: 'S', title: 'Solo' });
    solo.dataset.kind = 'solo';
    const vol = el('input', { type: 'range', className: 'vol', min: 0, max: 200, step: 1, value: 100, ariaLabel: `${s.name} volume`, title: 'Double-click to reset to 100%' });
    const row = el('div', { className: 'stem' },
      el('div', { className: 'name' }, stemLabel(s), i < 6 ? el('kbd', { textContent: String(i + 1) }) : ''),
      el('div', { className: 'btns' }, mute, solo, ...(s.recorded ? [dropButton(s, meta)] : [])), vol);
    row.dataset.stem = s.name;
    row.querySelector('.name').dataset.ico = stemIcon(s.name);
    mute.addEventListener('click', () => player.setMuted(s.name, !player._stem(s.name).muted));
    solo.addEventListener('click', () => player.setSolo(s.name, !player._stem(s.name).solo));
    vol.addEventListener('input', () => { setPct(vol); player.setVolume(s.name, vol.value / 100); });
    vol.addEventListener('dblclick', () => { vol.value = 100; setPct(vol); player.setVolume(s.name, 1); });
    setPct(vol);
    ctl.append(row);

    const base = el('canvas', { className: 'base' });
    const lit = el('canvas', { className: 'lit' });
    const lane = el('div', { className: 'lane' }, base, lit);
    lane.dataset.stem = s.name;
    lanes.insertBefore(lane, $('shade'));
    requestAnimationFrame(() => { drawPeaks(base, s.peaks); drawPeaks(lit, s.peaks); });
  });
  renderMiniStems(meta);
}

/** The mixer again in small, inside the player's three-dots menu: reachable while the big one is scrolled away. */
function renderMiniStems(meta) {
  const box = $('mini-stems');
  box.hidden = !meta.stems.length;
  box.replaceChildren(...meta.stems.map((s) => {
    const btn = (kind, text, title, on) => {
      const b = el('button', { type: 'button', className: 'tog', textContent: text, title });
      b.dataset.kind = kind;
      b.addEventListener('click', () => on(player._stem(s.name)));
      return b;
    };
    const vol = el('input', { type: 'range', className: 'vol', min: 0, max: 200, step: 1, value: Math.round((player.stems.find((st) => st.name === s.name)?.volume ?? 1) * 100), ariaLabel: `${s.name} volume`, title: 'Double-click to reset to 100%' });
    vol.addEventListener('input', () => { setPct(vol); player.setVolume(s.name, vol.value / 100); });
    vol.addEventListener('dblclick', () => { vol.value = 100; setPct(vol); player.setVolume(s.name, 1); });
    setPct(vol);
    const row = el('div', { className: 'mini-stem' }, el('span', { className: 'name', textContent: stemLabel(s) }),
      btn('mute', 'M', 'Mute', (st) => player.setMuted(s.name, !st.muted)),
      btn('solo', 'S', 'Solo', (st) => player.setSolo(s.name, !st.solo)), vol);
    row.dataset.stem = s.name;
    return row;
  }));
}

function setPct(range) {
  const pct = ((range.value - range.min) / (range.max - range.min)) * 100;
  range.style.setProperty('--pct', `${pct}%`);
}

function drawPeaks(canvas, peaks) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.fillStyle = getComputedStyle(canvas.parentElement).getPropertyValue('--c').trim() || '#8af';
  const bar = 3, gap = 1.5, n = Math.floor(w / (bar + gap));
  for (let i = 0; i < n; i++) {
    const p = peaks[Math.min(peaks.length - 1, Math.floor((i / n) * peaks.length))] / 255;
    const bh = Math.max(2, p * (h - 14));
    g.beginPath();
    g.roundRect(i * (bar + gap), (h - bh) / 2, bar, bh, 1.5);
    g.fill();
  }
}

let resizeTimer;
function redrawLanes() {
  const meta = state.current?.meta;
  if (!meta) return;
  document.querySelectorAll('.lane').forEach((lane) => {
    const stem = meta.stems.find((s) => s.name === lane.dataset.stem);
    if (stem) lane.querySelectorAll('canvas').forEach((c) => drawPeaks(c, stem.peaks));
  });
}
const redrawSoon = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(redrawLanes, 100); };
window.addEventListener('resize', redrawSoon);
// the waveforms are drawn at the lane's size: a pane that was hidden when the song opened (the Stems toggle) is drawn when it appears
new ResizeObserver(redrawSoon).observe($('lane-col'));

function applyPrefs(p) {
  // Every song starts from its own saved state, or from the plain song: the last song's speed, key and tuning never carry over.
  player.setTempo(p.tempo || 1);
  player.setSemitones(p.semitones ?? 0);
  player.setCents(p.cents ?? 0);
  player.setFormants(p.formants ?? false);
  for (const s of player.stems) {
    if (p.vol?.[s.name] != null) s.volume = p.vol[s.name];
    if (p.mute) s.muted = p.mute.includes(s.name); // no saved mix: keep the default (vocals muted)
    s.solo = !!p.solo?.includes(s.name);
  }
  player._applyGains();
  player.setMaster(Number($('master').value) / 100);
  $('master-out').textContent = `${$('master').value}%`;
  $('master').style.setProperty('--p', `${$('master').value}%`);
  player.stems.forEach((s) => {
    for (const v of document.querySelectorAll(`[data-stem="${s.name}"] .vol`)) { v.value = Math.round(s.volume * 100); setPct(v); }
  });
}

// ── reflect player state into the UI ──
function syncMixer() {
  const names = player.stems.map((s) => s.name);
  for (const s of player.stems) {
    const audible = player.isAudible(s);
    for (const mini of document.querySelectorAll(`.mini-stem[data-stem="${s.name}"]`)) {
      mini.classList.toggle('silent', !audible);
      mini.querySelector('[data-kind=mute]').setAttribute('aria-pressed', String(s.muted));
      mini.querySelector('[data-kind=solo]').setAttribute('aria-pressed', String(s.solo));
    }
    const row = document.querySelector(`.stem[data-stem="${s.name}"]`);
    const lane = document.querySelector(`.lane[data-stem="${s.name}"]`);
    row?.classList.toggle('silent', !audible);
    lane?.classList.toggle('silent', !audible);
    row?.querySelector('[data-kind=mute]').setAttribute('aria-pressed', String(s.muted));
    row?.querySelector('[data-kind=solo]').setAttribute('aria-pressed', String(s.solo));
  }
  const anySolo = player.stems.some((s) => s.solo);
  const muted = player.stems.filter((s) => s.muted).map((s) => s.name);
  document.querySelectorAll('#presets .chip').forEach((chip) => {
    const p = shownPresets.find((x) => x.label === chip.dataset.preset);
    if (!p) return;
    const want = p.mute(names);
    const on = !anySolo && want.length === muted.length && want.every((n) => muted.includes(n));
    chip.setAttribute('aria-pressed', String(on));
  });
  savePrefs();
}
player.addEventListener('mix', syncMixer);

function syncFollow() {
  const on = rehearse.on;
  $('drum-follow').checked = on;
  $('follow-opts').hidden = !on;
  $('follow-src').value = rehearse.src;
  const note = $('follow-note');
  note.hidden = !on;
  note.textContent = on ? rehearse.status : '';
  const sel = $('follow-port'), ports = rehearse.ports;
  sel.hidden = !on || rehearse.src === 'mic' || !ports.length || (ports.length === 1 && !!rehearse.open);
  if (sel.dataset.ports !== ports.join('\n') || sel.value !== rehearse.open) {
    sel.dataset.ports = ports.join('\n');
    sel.replaceChildren(new Option('Choose kit…', ''), ...ports.map((p) => new Option(p, p)));
    sel.value = rehearse.open;
  }
  $('follow-trim').hidden = !on || !rehearse.canTrim;
}
$('drum-follow').addEventListener('change', (e) => rehearse.setOn(e.target.checked));
$('follow-src').addEventListener('change', (e) => rehearse.setSource(e.target.value));
$('follow-port').addEventListener('change', (e) => rehearse.use(e.target.value));
$('follow-trim').addEventListener('click', () => { if (rehearse.trimNow()) notice('Stems now count as in time with the drummer', 'info'); });
player.addEventListener('rate', () => syncDock());

function syncDock() {
  $('play').innerHTML = player.playing ? ICON.pause : ICON.play;
  $('play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  const edited = skips.editedDuration();
  $('t-total').textContent = fmt(edited);
  $('t-total').title = edited < player.duration ? `${fmt(player.duration)} without the skipped stretches` : '';
  $('tempo-l').textContent = state.baseBpm ? `${Math.round(state.baseBpm * player.tempo)} BPM` : 'Tempo';
  $('tempo-out').textContent = `${Math.round(player.tempo * 100)}%`;
  $('tempo-out').classList.toggle('changed', Math.round(player.tempo * 100) !== 100);
  $('tempo-reset').hidden = Math.round(player.tempo * 100) === 100;
  $('key-l').textContent = state.baseKey ? keyName(state.baseKey, player.semitones) : 'Key';
  $('key-out').textContent = player.semitones > 0 ? `+${player.semitones}` : String(player.semitones);
  $('key-out').classList.toggle('changed', player.semitones !== 0);
  $('key-reset').hidden = player.semitones === 0;
  $('cents').value = player.cents;
  $('cents-out').textContent = `${player.cents > 0 ? '+' : ''}${player.cents} ct`;
  $('formants').checked = player.formants;
  const loop = player.loop;
  $('loop-clear').hidden = !loop;
  $('loop-a').classList.toggle('active', !!loop);
  $('loop-b').classList.toggle('active', !!loop);
  const lr = $('loop-region'), sl = $('seek-loop');
  lr.hidden = sl.hidden = !loop;
  if (loop) {
    const a = (loop.a / player.duration) * 100, w = ((loop.b - loop.a) / player.duration) * 100;
    lr.style.left = sl.style.left = `${a}%`;
    lr.style.width = sl.style.width = `${w}%`;
  }
}
['state', 'tune', 'loop'].forEach((t) => player.addEventListener(t, () => { syncDock(); if (t !== 'state') savePrefs(); }));
player.addEventListener('skips', () => syncDock());
player.addEventListener('frame', syncFrame);
player.addEventListener('tune', () => { score.tuned(); saveSetup(); });

// "Follow playback": appears once the playing position has scrolled out of view in lyrics, chords or tabs, or off the page.
const followBtn = (() => {
  const btn = $('follow');
  const panes = () => [lyrics.pane(), sidePane()].filter((p) => p.active());
  let next = 0;
  const away = () => !!$('panes').offsetParent && panes().some((p) => p.away());
  /** How far the page has to move so the panes being followed are wholly between the top bar and the dock; 0 when they are. */
  const pageOff = () => {
    if (!$('panes').offsetParent) return 0; // the song view is not on screen
    const rects = panes().map((p) => p.box().getBoundingClientRect());
    if (!rects.length) return 0;
    const row = rects.filter((r) => Math.abs(r.top - rects[0].top) < 60); // stacked on a narrow window: the first one is followed
    const block = $('panes').getBoundingClientRect(), area = openArea();
    return seatDelta({ top: Math.min(...row.map((r) => r.top)), bottom: Math.max(...row.map((r) => r.bottom)), blockTop: block.top, blockBottom: block.bottom, areaTop: area.top, areaBottom: area.bottom });
  };
  const seat = () => {
    const d = pageOff();
    if (!d) return;
    document.dispatchEvent(new Event('page:seat')); // the settling in snap.js stays out of this move
    scrollBy({ top: d, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const go = () => {
    elsewhere = false;
    panes().forEach((p) => p.resume());
    seat();
    btn.hidden = true;
  };
  // Lyrics and the current chord stay in view while playing: a few seconds after the last scroll or touch, whatever drifted away comes back.
  // The page itself moves only until the user goes somewhere else on it (the mixer, the video); play or Follow brings it back.
  let touched = 0, elsewhere = false, wasPlaying = false;
  for (const ev of ['wheel', 'touchmove', 'pointerdown', 'keydown']) addEventListener(ev, (e) => {
    touched = performance.now();
    if (ev === 'keydown' ? ['PageUp', 'PageDown', 'Home', 'End'].includes(e.key) : !e.target.closest?.('.ly-body, .chart, .tab-body, #dock, #follow')) elsewhere = true;
  }, { passive: true, capture: true });
  player.addEventListener('state', () => {
    if (player.playing && !wasPlaying && !document.querySelector('dialog[open]')) { elsewhere = false; seat(); }
    wasPlaying = player.playing;
  });
  const check = () => {
    const off = !!state.current && away(), page = !!state.current && pageOff() !== 0;
    if (player.playing && performance.now() - touched > 5000 && !document.querySelector('dialog[open]')) {
      if (off) { panes().forEach((p) => p.resume()); btn.hidden = true; return; }
      if (page && !elsewhere) { seat(); btn.hidden = true; return; }
    }
    btn.hidden = !(off || page);
  };
  let queued = 0;
  btn.addEventListener('click', go);
  const sing = $('sing');
  sing.addEventListener('click', go);
  sing.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  // Frames only come while playing; scrolling a pane or the page by hand also moves the position in or out of view, paused or not.
  window.addEventListener('scroll', () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; check(); }); }, true);
  return {
    go,
    hide: () => { btn.hidden = true; },
    frame() {
      if (performance.now() < next) return;
      next = performance.now() + 250;
      check();
    },
  };
})();

function syncFrame() {
  if (!player.duration) return;
  const pos = player.position;
  const pct = `${(pos / player.duration) * 100}%`;
  $('lane-col').style.setProperty('--p', pct);
  $('seek').style.setProperty('--sp', pct);
  $('seek').setAttribute('aria-valuenow', String(Math.floor(pos)));
  $('seek').setAttribute('aria-valuemax', String(Math.floor(player.duration)));
  $('t-now').textContent = fmt(skips.editedPosition(pos));
  $('seek').setAttribute('aria-valuetext', fmt(skips.editedPosition(pos)));
  const heard = Math.max(0, pos - player.outLatency * player.tempo); // what is audible now, not what was just handed to the speakers
  score.frame(heard);
  lyrics.frame(heard);
  tabView.frame(heard);
  markers.frame(heard);
  followBoth(heard);
  followBtn.frame();
}

// ── dock wiring ──
$('play').addEventListener('click', () => metronome.toggle());
$('rew').addEventListener('click', () => player.seek(player.position - 5));
$('fwd').addEventListener('click', () => player.seek(player.position + 5));
$('tempo-down').addEventListener('click', () => player.setTempo(Math.round(player.tempo * 20 - 1) / 20));
$('tempo-up').addEventListener('click', () => player.setTempo(Math.round(player.tempo * 20 + 1) / 20));
$('key-down').addEventListener('click', () => player.setSemitones(player.semitones - 1));
$('key-up').addEventListener('click', () => player.setSemitones(player.semitones + 1));
$('cents').addEventListener('input', (e) => player.setCents(Number(e.target.value)));
$('formants').addEventListener('change', (e) => player.setFormants(e.target.checked));
$('master').addEventListener('input', (e) => { e.target.style.setProperty('--p', `${e.target.value}%`); player.setMaster(e.target.value / 100); $('master-out').textContent = `${e.target.value}%`; $('master-btn').setAttribute('aria-pressed', String(Number(e.target.value) === 0)); band.publish(); });
// the speaker button switches the sound off, and back on to the level it had
let masterBefore = 90;
$('master-btn').addEventListener('click', () => {
  const m = $('master');
  if (Number(m.value) > 0) { masterBefore = Number(m.value); m.value = '0'; } else m.value = String(masterBefore);
  m.dispatchEvent(new Event('input'));
});
$('tempo-reset').addEventListener('click', () => player.setTempo(1));
$('key-reset').addEventListener('click', () => player.setSemitones(0));
$('tempo-out').addEventListener('dblclick', () => player.setTempo(1));
$('key-out').addEventListener('dblclick', () => player.setSemitones(0));
$('reset-tune').addEventListener('click', () => { player.setTempo(1); player.setSemitones(0); player.setCents(0); });
$('back').addEventListener('click', () => { location.hash = state.plist ? `#/p/${state.plist}` : '#/'; });

// ── playlist navigation inside the studio ──
function plNow() { return state.plist ? plview.find(state.plist) : null; }
function activeList() {
  const p = plNow();
  if (p && p.items.length) return { id: p.id, name: p.name, items: p.items };
  if (state.library.length > 1) return { id: null, name: 'Library', items: state.library };
  return null;
}
function plStep(d) {
  const list = activeList(), c = state.current;
  if (!list || !c) return;
  const i = list.items.findIndex((x) => x.id === c.id);
  const next = list.items[i + d];
  if (next) openFrom(next.id, list.id);
}
function closeStudioPlaylist() {
  $('sn-pl-pop').hidden = true;
  $('sn-pl-btn').setAttribute('aria-expanded', 'false');
}
function renderStudioPlaylist() {
  const list = activeList(), c = state.current;
  if (!list) return;
  $('sn-pl-pop-title').textContent = list.name;
  $('sn-pl-pop-count').textContent = [`${list.items.length} song${list.items.length === 1 ? '' : 's'}`, totalTime(list.items)].filter(Boolean).join(' · ');
  $('sn-pl-full').hidden = !plNow();
  const ul = $('sn-pl-list');
  ul.replaceChildren(...list.items.map((item, idx) => {
    const active = c && item.id === c.id;
    const img = cover(el('img', { className: 'sn-pl-cover', alt: '' }), item.id);
    const b = el('button', { type: 'button', className: active ? 'sn-pl-item active' : 'sn-pl-item' },
      el('span', { className: 'sn-pl-idx', textContent: String(idx + 1) }),
      img,
      el('span', { className: 'sn-pl-t', textContent: songOf(item), title: item.title || item.id }),
      item.duration ? el('span', { className: 'sn-pl-dur muted', textContent: fmt(playTime(item)) }) : '');
    b.addEventListener('click', () => { closeStudioPlaylist(); if (!active) openFrom(item.id, list.id); });
    return el('li', {}, b);
  }));
  const cur = ul.querySelector('.active');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}
const songOf = (it) => nameOf(it.id, { title: it.title || it.id, channel: it.channel }).title;
function syncPlaylistNav() {
  const list = activeList(), c = state.current;
  const i = list && c ? list.items.findIndex((x) => x.id === c.id) : -1;
  const has = i >= 0 && list.items.length > 1;
  $('pl-prev').hidden = $('pl-next').hidden = !has;
  $('pl-prev').disabled = i <= 0;
  $('pl-next').disabled = i < 0 || i >= (list?.items.length || 0) - 1;
  const nav = $('studio-nav');
  const pl = plNow();
  const showPl = !!(has || pl);
  nav.hidden = !showPl;
  $('back').title = $('back').ariaLabel = pl ? `Back to “${pl.name}”` : 'Back to library';
  $('sn-pl-btn').hidden = !showPl;
  $('sn-prev').hidden = $('sn-next').hidden = !has;
  if (!showPl) { closeStudioPlaylist(); return; }
  $('sn-pl-name').textContent = list ? list.name : pl.name;
  $('sn-pl-pos').textContent = list && i >= 0 ? `${i + 1}/${list.items.length}` : `${pl.items.length}`;
  if (has) {
    const prev = list.items[i - 1], next = list.items[i + 1];
    $('sn-prev').disabled = !prev;
    $('sn-prev-title').textContent = prev ? songOf(prev) : '';
    $('sn-prev').title = prev ? '' : 'This is the first song'; // the name itself unfolds on hover
    $('sn-prev').ariaLabel = prev ? `Previous: ${songOf(prev)}` : 'Previous song';
    const prevCover = $('sn-prev-cover');
    prevCover.hidden = !prev;
    if (prev) cover(prevCover, prev.id, true);
    $('sn-next').disabled = !next;
    $('sn-next-title').textContent = next ? songOf(next) : '';
    $('sn-next').title = next ? '' : 'This is the last song';
    $('sn-next').ariaLabel = next ? `Next: ${songOf(next)}` : 'Next song';
    const nextCover = $('sn-next-cover');
    nextCover.hidden = !next;
    if (next) cover(nextCover, next.id, true);
  }
  if (!$('sn-pl-pop').hidden) renderStudioPlaylist();
}
$('pl-prev').addEventListener('click', () => plStep(-1));
$('pl-next').addEventListener('click', () => plStep(1));
$('sn-prev').addEventListener('click', () => plStep(-1));
$('sn-next').addEventListener('click', () => plStep(1));
$('sn-pl-full').addEventListener('click', () => {
  closeStudioPlaylist();
  if (state.plist) location.hash = `#/p/${state.plist}`;
});
$('sn-pl-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const pop = $('sn-pl-pop');
  const open = pop.hidden;
  if (open) renderStudioPlaylist();
  pop.hidden = !open;
  $('sn-pl-btn').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => {
  if (!$('sn-pl-pop').hidden && !e.target.closest('.sn-pl-wrap')) closeStudioPlaylist();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('sn-pl-pop').hidden) closeStudioPlaylist();
});

let loopA = null;
$('loop-a').addEventListener('click', () => { loopA = player.position; if (player.loop) player.setLoop(loopA, player.loop.b > loopA ? player.loop.b : null); });
$('loop-b').addEventListener('click', () => {
  const b = player.position;
  player.setLoop(loopA ?? Math.max(0, b - 8), b);
});
$('loop-clear').addEventListener('click', () => { loopA = null; player.setLoop(null, null); });

// seek bar: click seeks, Shift-drag marks a stretch to skip
function pointerSeek(el_, e) {
  const r = el_.getBoundingClientRect();
  player.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * player.duration);
}
const seek = $('seek');
seek.addEventListener('pointerdown', (e) => {
  seek.setPointerCapture(e.pointerId);
  if (e.shiftKey && player.duration) {
    const r = seek.getBoundingClientRect();
    const at = (ev) => clamp((ev.clientX - r.left) / r.width, 0, 1) * player.duration;
    const start = at(e);
    let cur = start;
    const move = (ev) => { cur = at(ev); skips.preview({ s: Math.min(start, cur), e: Math.max(start, cur) }); };
    seek.addEventListener('pointermove', move);
    seek.addEventListener('pointerup', () => {
      seek.removeEventListener('pointermove', move);
      skips.preview(null);
      skips.addRange(start, cur);
    }, { once: true });
    return;
  }
  pointerSeek(seek, e);
  const move = (ev) => pointerSeek(seek, ev);
  seek.addEventListener('pointermove', move);
  seek.addEventListener('pointerup', () => seek.removeEventListener('pointermove', move), { once: true });
});
seek.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') { player.seek(player.position - 5); e.preventDefault(); e.stopPropagation(); }
  if (e.key === 'ArrowRight') { player.seek(player.position + 5); e.preventDefault(); e.stopPropagation(); }
});

// waveform: click seeks, shift-drag selects a loop
const laneCol = $('lane-col');
laneCol.addEventListener('pointerdown', (e) => {
  if (!player.duration) return;
  const r = laneCol.getBoundingClientRect();
  const at = (ev) => clamp((ev.clientX - r.left) / r.width, 0, 1) * player.duration;
  laneCol.setPointerCapture(e.pointerId);
  if (!e.shiftKey) {
    player.seek(at(e));
    const move = (ev) => player.seek(at(ev));
    laneCol.addEventListener('pointermove', move);
    laneCol.addEventListener('pointerup', () => laneCol.removeEventListener('pointermove', move), { once: true });
    return;
  }
  const start = at(e);
  const move = (ev) => {
    const cur = at(ev);
    player.setLoop(Math.min(start, cur), Math.max(start, cur));
  };
  laneCol.addEventListener('pointermove', move);
  laneCol.addEventListener('pointerup', () => {
    laneCol.removeEventListener('pointermove', move);
    if (player.loop) loopA = player.loop.a;
  }, { once: true });
});

// ── export ──
const FORMATS = [
  { id: 'mp3', label: 'MP3', hint: 'Plays everywhere. High-quality VBR (~245 kbps).' },
  { id: 'm4a', label: 'M4A', hint: 'AAC 256 kbps. Best for Apple devices.' },
  { id: 'flac', label: 'FLAC', hint: 'Lossless, about half the size of WAV. Best quality, with tags and cover.' },
  { id: 'wav', label: 'WAV', hint: 'Lossless 24-bit. Biggest files, for editing in a DAW.' },
  { id: 'ogg', label: 'OGG', hint: 'Vorbis, good quality at small size.' },
  { id: 'opus', label: 'Opus', hint: '160 kbps; the most efficient lossy codec.' },
];
const exportState = { format: localStorage.getItem('stems:format') || 'flac', picked: new Set(), source: 'mix' };
const ORIGINAL = {
  audio: [
    { id: 'best', label: 'Best (tagged)', hint: 'The best stream YouTube serves (Opus or AAC), untouched, with title, artist and cover embedded. No quality loss.' },
    { id: 'original', label: 'Raw stream', hint: 'The audio stream exactly as YouTube serves it, without tags or cover.' },
    ...FORMATS,
  ],
  video: [
    { id: 'mp4', label: 'MP4', hint: 'H.264 + AAC where available. Plays everywhere.' },
    { id: 'webm', label: 'WebM', hint: 'VP9 or AV1 + Opus. Often the sharpest picture.' },
    { id: 'mkv', label: 'MKV', hint: 'Takes whatever is best, with no conversion.' },
  ],
};
const HEIGHTS = [['', 'Best available'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']];
const orig = { kind: 'audio', audio: 'best', video: 'mp4', height: '' };

const pitchLabel = () => {
  const p = player.pitch;
  return `${p > 0 ? '+' : ''}${Number.isInteger(p) ? p : p.toFixed(2)} st`;
};

function openExport() {
  if (!state.current) return;
  const names = player.stems.map((s) => s.name);
  const heard = player.stems.filter((s) => player.isAudible(s)).map((s) => s.name);
  exportState.picked = new Set(heard.length ? heard : names);
  const changes = [];
  if (Math.round(player.tempo * 100) !== 100) changes.push(`tempo ${Math.round(player.tempo * 100)}%`);
  if (player.pitch !== 0) changes.push(`key ${pitchLabel()}`);
  $('ex-summary').textContent = changes.length
    ? `Rendered with ${changes.join(' and ')}, same as you hear it.`
    : 'Original tempo and key. Change them in the player first to download a modified version.';
  $('ex-heard').textContent = heard.length === names.length ? 'All stems' : heard.length ? heard.join(' + ') : 'Nothing is audible';
  document.querySelector('input[name=scope][value=heard]').checked = true;
  $('ex-stems').replaceChildren(...names.map((n) => {
    const b = el('button', { type: 'button', className: 'chip', textContent: n });
    b.setAttribute('aria-pressed', String(exportState.picked.has(n)));
    b.addEventListener('click', () => {
      exportState.picked.has(n) ? exportState.picked.delete(n) : exportState.picked.add(n);
      b.setAttribute('aria-pressed', String(exportState.picked.has(n)));
      syncExport();
    });
    return b;
  }));
  renderFormats();
  setSource(exportState.source);
  $('ex-error').hidden = true;
  syncExport();
  $('export').showModal();
}

function setSource(src) {
  exportState.source = src;
  document.querySelectorAll('#ex-source button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === src)));
  $('ex-mix').hidden = src !== 'mix';
  $('ex-orig').hidden = src !== 'orig';
  if (src === 'orig') renderOriginal();
  syncExport();
}
document.querySelectorAll('#ex-source button').forEach((b) => b.addEventListener('click', () => setSource(b.dataset.src)));

function renderOriginal() {
  const upload = isUpload(state.current.id);
  const seg = (box, items, current, pick) => box.replaceChildren(...items.map((f) => {
    const b = el('button', { type: 'button', textContent: f.label, title: f.hint || '' });
    b.setAttribute('aria-pressed', String(f.id === current));
    b.addEventListener('click', () => { pick(f.id); renderOriginal(); });
    return b;
  }));
  seg($('eo-kind'), [{ id: 'audio', label: 'Audio' }, { id: 'video', label: 'Video' }], orig.kind, (k) => { orig.kind = k; });
  const list = orig.kind === 'video' && upload
    ? [{ id: 'original', label: 'Original file', hint: 'The file you added, untouched.' }]
    : ORIGINAL[orig.kind];
  const current = orig.kind === 'video' && upload ? 'original' : orig[orig.kind];
  seg($('eo-formats'), list, current, (f) => { orig[orig.kind] = f; });
  $('eo-hint').textContent = list.find((f) => f.id === current)?.hint || '';
  const quality = orig.kind === 'video' && !upload;
  $('eo-height-row').hidden = !quality;
  $('eo-height').replaceChildren(...HEIGHTS.map(([v, t]) => el('option', { value: v, textContent: t, selected: v === orig.height })));
}
$('eo-height').addEventListener('change', (e) => { orig.height = e.target.value; });

function renderFormats() {
  $('ex-formats').replaceChildren(...FORMATS.map((f) => {
    const b = el('button', { type: 'button', textContent: f.label });
    b.setAttribute('aria-pressed', String(f.id === exportState.format));
    b.addEventListener('click', () => { exportState.format = f.id; renderFormats(); });
    return b;
  }));
  $('ex-fmt-hint').textContent = FORMATS.find((f) => f.id === exportState.format).hint;
}

function exportSelection() {
  const scope = document.querySelector('input[name=scope]:checked').value;
  const all = player.stems.map((s) => s.name);
  if (scope === 'all') return all;
  if (scope === 'pick') return all.filter((n) => exportState.picked.has(n));
  return player.stems.filter((s) => player.isAudible(s)).map((s) => s.name);
}

function syncExport() {
  if (exportState.source === 'orig') { $('ex-go').disabled = false; return; }
  const scope = document.querySelector('input[name=scope]:checked').value;
  $('ex-stems').hidden = scope !== 'pick';
  const sel = exportSelection();
  $('ex-sep').disabled = sel.length < 2;
  if (sel.length < 2) $('ex-sep').checked = false;
  $('ex-go').disabled = sel.length === 0;
}
document.querySelectorAll('input[name=scope]').forEach((r) => r.addEventListener('change', syncExport));
$('export-btn').addEventListener('click', openExport);

// ── sharing: a link to this song, optionally to the moment being played ──
// An https page (docs/open) is what chats make clickable and browsers accept; it hands the song on to the installed app.
// prismix://song/… links, and a link pasted into the search box, open the same way.
const SHARE_PAGE = 'https://rsx-xxx.github.io/prismix/open/';
/** The studio route of a shared-song link (either form), or null for any other text. */
const sharedRoute = (text) => {
  const m = text.trim().match(/^(?:prismix:\/\/song\/|https:\/\/rsx-xxx\.github\.io\/prismix\/open\/?#song\/)([\w-]{11})(?:\?([^\s#]*))?$/);
  if (!m) return null;
  const q = new URLSearchParams(m[2] || '');
  const model = /^\w+$/.test(q.get('m') || '') ? q.get('m') : state.defaultModel;
  return `#/v/${m[1]}/${model}${/^\d+(\.\d+)?$/.test(q.get('t') || '') ? `?t=${q.get('t')}` : ''}`;
};
/** Clipboard write that also works where navigator.clipboard is denied (the desktop webview); never blocks the UI. */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}
function shareUrl() {
  const { id, model } = state.current;
  const at = document.querySelector('input[name="share-at"]:checked').value === 'moment' ? `&t=${Math.floor(player.position)}` : '';
  return `${SHARE_PAGE}#song/${id}?m=${model}${at}`;
}
function refreshShare() { $('share-link').value = shareUrl(); }
$('share-btn').addEventListener('click', () => {
  if (!state.current) return;
  $('share-song').textContent = $('th-title').textContent;
  $('share-time').textContent = fmt(player.position);
  document.querySelector('input[name="share-at"][value="song"]').checked = true;
  refreshShare();
  $('share').showModal();
});
$('pl-add-btn').addEventListener('click', async () => {
  if (!state.current) return;
  const it = state.library.find((i) => i.id === state.current.id) || { id: state.current.id, ...state.current.meta };
  await addToPlaylist(it);
});
document.querySelectorAll('input[name="share-at"]').forEach((r) => r.addEventListener('change', refreshShare));
$('share-link').addEventListener('focus', (e) => e.target.select());
$('share-close').addEventListener('click', () => $('share').close());
$('share-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const link = shareUrl();
  if (await copyText(link)) { $('share').close(); notice('Link copied', 'ok'); }
  else { $('share-link').select(); notice('Could not copy. Select the link and copy it by hand'); }
});
$('ex-cancel').addEventListener('click', () => $('export').close());

$('export-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = state.current;
  if (c && exportState.source === 'orig') { await downloadOriginal(c); return; }
  const stems = exportSelection();
  if (!c || !stems.length) return;
  const scope = document.querySelector('input[name=scope]:checked').value;
  const go = $('ex-go');
  go.disabled = true;
  go.textContent = 'Rendering…';
  $('ex-error').hidden = true;
  try {
    const res = await fetch('/api/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: c.id, model: c.model, stems, separate: $('ex-sep').checked,
        tempo: player.tempo, semitones: player.pitch, format: exportState.format,
        // "as you hear it" keeps the mixer levels; the other scopes are untouched stems
        volumes: scope === 'heard' ? Object.fromEntries(player.stems.map((s) => [s.name, s.volume])) : {},
      }),
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).detail || msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    const name = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'audio');
    const url = URL.createObjectURL(await res.blob());
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    try { localStorage.setItem('stems:format', exportState.format); } catch { /* ignore */ }
    $('export').close();
  } catch (err) {
    $('ex-error').textContent = err.message;
    $('ex-error').hidden = false;
  } finally {
    go.textContent = 'Download';
    syncExport();
  }
});

async function downloadOriginal(c) {
  const go = $('ex-go');
  const upload = isUpload(c.id);
  const format = orig.kind === 'video' && upload ? 'original' : orig[orig.kind];
  go.disabled = true;
  go.textContent = orig.kind === 'video' ? 'Fetching video…' : 'Converting…';
  $('ex-error').hidden = true;
  try {
    const res = await fetch('/api/original', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: c.id, kind: orig.kind, format, height: orig.kind === 'video' && orig.height ? Number(orig.height) : null }),
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).detail || msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    const name = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'original');
    const url = URL.createObjectURL(await res.blob());
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    $('export').close();
  } catch (err) {
    $('ex-error').textContent = err.message;
    $('ex-error').hidden = false;
  } finally {
    go.textContent = 'Download';
    syncExport();
  }
}

// ── keyboard ──
function dispatch(e) {
  if (!state.current) return false;
  const step = e.shiftKey ? 15 : 5;
  const digit = /^Digit([1-6])$/.exec(e.code);
  const handlers = {
    Space: () => metronome.toggle(),
    ArrowLeft: () => player.seek(player.position - step),
    ArrowRight: () => player.seek(player.position + step),
    BracketLeft: () => $('tempo-down').click(),
    BracketRight: () => $('tempo-up').click(),
    Comma: () => $('key-down').click(),
    Period: () => $('key-up').click(),
    KeyA: () => $('loop-a').click(),
    KeyB: () => $('loop-b').click(),
    KeyC: () => $('loop-clear').click(),
    Digit0: () => player.seek(0),
    KeyD: () => openExport(),
    KeyR: () => (e.shiftKey ? $('key-reset').click() : $('tempo-reset').click()),
    KeyH: () => blocks.toggle('chords'),
    KeyL: () => blocks.toggle('lyrics'),
    KeyF: () => followBtn.go(),
    KeyM: () => $('master-btn').click(),
    KeyT: () => blocks.toggle('tabs'),
    KeyV: () => $('video-btn').click(),
    KeyN: () => plStep(1),
    KeyP: () => plStep(-1),
    KeyX: () => (player.stems.some((s) => s.solo) ? player.clearSolo() : player.unmuteAll()),
  };
  if (digit) {
    const s = player.stems[Number(digit[1]) - 1];
    if (s) e.shiftKey ? player.setSolo(s.name, !s.solo) : player.setMuted(s.name, !s.muted);
    e.preventDefault();
    return true;
  }
  const fn = handlers[e.code];
  if (!fn) return false;
  e.preventDefault();
  fn();
  return true;
}

const stickers = createNotes({
  id: () => state.current?.id || null,
  roots: () => [$('ly-body'), $('sc-body'), $('tabview')],
  button: $('nt-toggle'),
});
touchLock($('touch-lock'));
const band = createBand({ player, metronome, current: () => state.current, onNotes: (m) => stickers.onMessage(m), $ });
createOutput({ player, band, $ });
for (const nav of [$('botnav'), $('sidebar')]) {
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-go]');
    if (b) $(b.dataset.go).click();
  });
}

const joiner = createJoin({ $, onCloudJoin: (link) => cloud.signIn(link) });
const tuner = createTuner({ onOpen: () => player.pause(), guitarTuning: () => score.tuning.get() });
for (const id of ['side-tuner', 'bot-tuner']) $(id).addEventListener('click', tuner.open);
const cloud = createCloud({
  $, el, api, notice, fmt, onChange: () => { renderLibrary(); plview.rerender(); },
  lookup: (id) => { const item = state.library.find((i) => i.id === id); return item && { item, model: item.models.includes(state.defaultModel) ? state.defaultModel : item.models[0] }; },
  onDownloaded: async () => { await loadLibrary(); await cloud.refresh(); },
  onSignedIn: () => { cloud.syncSharedVocals(); return plview.load(); },
  onLocalJoin: (addr) => joiner.connectLocal(addr),
  onVocals: (id) => {
    if (state.current?.id === id) notice('Vocal parts updated. Reopen this song to load them.', 'info');
  },
  onListen: () => player.pause() });
// A signed-in computer takes the band's playlists on start, not on the load after: a phone's changes are here at once.
cloud.refresh().then(() => {
  if (!cloud.signedIn) return;
  cloud.syncSharedVocals();
  return api('/api/cloud/playlists/sync', { method: 'POST' }).then(() => plview.load());
}).catch(() => {});
setInterval(() => cloud.syncSharedVocals(true), 2 * 60 * 1000);
// A library song starting stops a cloud song that is still playing.
player.addEventListener('state', () => { if (player.playing) cloud.stop(); });
const queue = createQueue({ $, api, notice: (m, k) => notice(m, k) });
// Media keys, Now Playing and the Windows media overlay drive the studio player.
const media = createMedia({
  play: () => metronome.play(),
  pause: () => player.pause(),
  seek: (s) => player.seek(s),
  step: (d) => player.seek(Math.max(0, player.position + d)),
});
let mediaOn = false;
function syncMedia() {
  const c = state.current;
  if (!c) { if (mediaOn) { media.clear(); mediaOn = false; } return; }
  mediaOn = true;
  media.update({ ...nameOf(c.id, c.meta), art: `/media/${c.id}/thumb.jpg`, playing: player.playing, pos: player.position, dur: c.meta.duration, rate: player.tempo });
}
['state', 'seek', 'tune'].forEach((t) => player.addEventListener(t, syncMedia));
setInterval(syncMedia, 1000);
initLinks();
const cheats = initCheatsheet($('cheats'), () => $('export').open || $('playlists').open);

// Page scale: Ctrl+/-/0 and Ctrl+scroll (Cmd on macOS) work inside the desktop webview too.
const SCALE_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
let uiScale = Number(localStorage.getItem('prismix.uiScale')) || 1;
const applyUiScale = (next) => {
  uiScale = Math.min(1.6, Math.max(0.4, Math.round(next * 10) / 10));
  document.documentElement.style.zoom = uiScale === 1 ? '' : String(uiScale);
  document.dispatchEvent(new Event('layout:change'));
  try { localStorage.setItem('prismix.uiScale', String(uiScale)); } catch { /* ignore */ }
};
if (uiScale !== 1) applyUiScale(uiScale);
$('now-song').addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
onScaleWheel((d) => applyUiScale(uiScale + d * 0.1));

window.addEventListener('keydown', (e) => {
  const scaleMod = SCALE_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (scaleMod && !e.altKey) {
    if (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); applyUiScale(uiScale + 0.1); return; }
    if (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); applyUiScale(uiScale - 0.1); return; }
    if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); applyUiScale(1); return; }
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' && e.target.type === 'text') return;
  if (tag === 'SELECT' || tag === 'TEXTAREA') return;
  if ($('export').open || $('split-dlg').open) return;
  if (e.code === 'KeyF' && e.getModifierState?.('Fn')) return; // fn+F is the Mac's full-screen key, not "follow"
  if (e.repeat && e.code === 'KeyM') return;
  if (e.key === '?') { cheats.toggle(); return; }
  dispatch(e);
});

// buttons fire their click on Space keyup; swallow it so Space only ever toggles playback
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if ((t.tagName === 'INPUT' && t.type === 'text') || ['SELECT', 'TEXTAREA'].includes(t.tagName)) return;
  e.preventDefault();
});

// Settings: a drawer on the right; closes on Esc, the close button or a click outside it. The page behind stays usable.
const settingsPanel = $('settings');
const closeSettings = () => { settingsPanel.hidden = true; };
$('settings-btn').addEventListener('click', () => {
  if (!settingsPanel.hidden) return closeSettings();
  settingsPanel.hidden = false;
  countReprocess();
  loadHardware();
  loadEnhance();
});
document.addEventListener('pointerdown', (e) => { if (!settingsPanel.hidden && !e.target.closest('#settings, #settings-btn, [data-go="settings-btn"], dialog')) closeSettings(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !settingsPanel.hidden) closeSettings(); });
$('settings-close').addEventListener('click', closeSettings);
$('acc-sel').value = getAccidentals();
$('acc-sel').addEventListener('change', () => { setAccidentals($('acc-sel').value); window.dispatchEvent(new Event('accidentals')); });
$('fing-sel').value = getFingInstrument();
$('fing-sel').addEventListener('change', () => setFingInstrument($('fing-sel').value));
window.addEventListener('fing-instr', () => { $('fing-sel').value = getFingInstrument(); });
$('help-btn').addEventListener('click', () => { closeSettings(); cheats.toggle(); });

// Mobile app: one QR to a landing page that sends each scanner to its own install route
$('getapp-btn').addEventListener('click', async () => {
  closeSettings();
  const dlg = $('getapp');
  try {
    const g = await api('/api/getapp');
    $('getapp-qr').innerHTML = g.qr || '';
    $('getapp-qr').hidden = !g.qr;
    $('getapp-url').textContent = g.url;
  } catch (err) { notice(err.message); return; }
  dlg.showModal();
});
$('getapp-close').addEventListener('click', () => $('getapp').close());

// Split modes: Default is the profile that suits this computer (see "Split engine" in Settings); the other model stays
// one click away. Each is one model, and the server runs every model at its own quality. The hidden #quality select
// holds the choice for the rest of the page.
const fmtDur = (s) => (s < 90 ? `${s} s` : `${Math.round(s / 60)} min`);
const MODE_TEXT = { bs_roformer_sw: ['Deep', '6 stems · best quality'], htdemucs_ft: ['Fast', '4 stems · quickest'] };
const modeText = (id, m) => (id === m.default ? ['Default', `${m.profile.stems} stems · ${m.profile.label}`] : MODE_TEXT[id]);
/** Builds the mode buttons from /api/models; run again when the split engine changes. */
async function loadModes() {
  const m = await api('/api/models');
  state.models = m.models;
  state.defaultModel = m.default;
  const modes = m.models.filter((x) => x.id !== 'mix' && !x.legacy && MODE_TEXT[x.id]).sort((x, y) => (x.id === m.default ? -1 : y.id === m.default ? 1 : 0));
  $('quality').replaceChildren(...modes.map((x) => el('option', { value: x.id, selected: x.id === m.default })));
  $('modes').replaceChildren(...modes.map((x) => {
    const [name, sub] = modeText(x.id, m);
    const b = el('button', { type: 'button', role: 'radio', title: x.hint }, el('b', { textContent: name }), el('span', { textContent: sub }));
    b.dataset.model = x.id;
    b.addEventListener('click', () => { $('quality').value = x.id; $('quality').dispatchEvent(new Event('change')); paintModes(); });
    return b;
  }));
  paintModes();
}
function paintModes() {
  const cur = $('quality').value;
  [...$('modes').children].forEach((b) => b.setAttribute('aria-checked', String(b.dataset.model === cur)));
}
async function loadQuality() {
  paintModes();
  try {
    const q = await api(`/api/quality?model=${encodeURIComponent($('quality').value || state.defaultModel || '')}`);
    const lv = q.levels.find((l) => l.id === q.current);
    const note = q.measured ? 'measured on this machine' : `estimated for ${q.device.toUpperCase()}`;
    $('q-est').textContent = `Per ${Math.round(q.seconds / 60)}-min song: about ${fmtDur(lv.timeSec)} (${note}), ~${Math.round(q.sizeMB)} MB, ${q.stems} stems in lossless FLAC.`;
  } catch (err) { $('q-est').textContent = err.message; }
}
const reprocessCall = (dryRun) => api('/api/library/reprocess', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dryRun }) });
/** Shows how many songs lack a Default split, so the button says exactly what it will do. */
async function countReprocess() {
  const btn = $('q-all');
  try {
    const plan = await reprocessCall(true);
    btn.textContent = plan.songs ? `Upgrade ${plan.songs}` : 'Up to date';
    btn.disabled = !plan.songs;
    btn.title = plan.titles.join('\n');
    $('q-all-note').textContent = plan.songs ? `${plan.songs} song${plan.songs > 1 ? 's' : ''} without it · about ${fmtDur(plan.seconds)}` : '';
    $('q-all-note').hidden = !plan.songs;
  } catch (err) { $('q-all-note').textContent = err.message; }
}
$('q-all').addEventListener('click', async () => {
  const note = $('q-all-note');
  try {
    const plan = await reprocessCall(true);
    if (!plan.songs) return;
    if (!confirm(`Split ${plan.songs} song${plan.songs > 1 ? 's' : ''} in Default mode (${plan.mode})? It takes about ${fmtDur(plan.seconds)} in total on this computer. Songs stay playable meanwhile and keep their current stems too; copies already in the band cloud keep the old stems until you upload them again.`)) return;
    await reprocessCall(false);
    note.hidden = false;
    note.textContent = `${plan.songs} queued · see the queue`;
    queue.refresh();
    countReprocess();
  } catch (err) { note.textContent = err.message; }
});
$('quality').addEventListener('change', () => { if (splitDlg.open) loadQuality(); });
window.addEventListener('beforeunload', () => { savePrefs(); flushSetup(); });

// ── Harmony: a second voice with a melody of its own is detected, listed and (optionally) split; notation is written too if asked ──
const WORK_TEXT = { harmony: 'Listening for harmony', notation: 'Writing notation' };
const JSON_PUT = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function loadEnhance() {
  try {
    const [e, h] = await Promise.all([api('/api/enhance'), api('/api/harmony')]);
    $('detail-sel').value = e.level;
    $('detail-notation').checked = e.notation;
    $('detail-notation').disabled = !e.notationAvailable;
    $('detail-notation').closest('label').title = e.notationAvailable ? 'Write vocal and guitar parts from the recording' : 'Needs the optional autotab install';
    const open = h.songs.filter((x) => !x.split).length;
    $('harmony-open').textContent = h.songs.length ? (open ? `${open} to split` : `${h.songs.length} split`) : 'None yet';
    $('harmony-open').disabled = !h.songs.length;
    const cur = e.work?.active && WORK_TEXT[e.work.current?.step] ? e.work : null;
    $('detail-work').hidden = !cur;
    if (cur) {
      $('detail-work').textContent = `${WORK_TEXT[cur.current.step]}: ${cur.current.title}`;
      setTimeout(() => { if (!settingsPanel.hidden) loadEnhance(); }, 8000);
    }
  } catch { /* optional */ }
}
const saveEnhance = () => api('/api/enhance', JSON_PUT('PUT', { level: $('detail-sel').value, notation: $('detail-notation').checked })).then(loadEnhance).catch((err) => notice(err.message));
$('detail-sel').addEventListener('change', saveEnhance);
$('detail-notation').addEventListener('change', saveEnhance);

const harmonyDlg = $('harmony-dlg');
async function openHarmony() {
  const { songs } = await api('/api/harmony');
  const list = $('harmony-list');
  list.replaceChildren(...songs.map((x) => {
    const box = el('input', { type: 'checkbox', value: x.id, checked: !x.split, disabled: x.split });
    return el('li', { className: x.split ? 'done' : '' }, el('label', {}, box, el('span', {}, el('b', { textContent: x.title }), el('br'), el('small', { textContent: x.split ? `${x.channel} · already split` : x.channel }))));
  }));
  $('harmony-note').textContent = songs.length ? 'These songs have a second voice with its own melody.' : 'No song has been found with a second voice yet.';
  syncHarmonyGo();
  harmonyDlg.showModal();
}
const harmonyBoxes = () => [...$('harmony-list').querySelectorAll('input:not(:disabled)')];
function syncHarmonyGo() {
  const n = harmonyBoxes().filter((b) => b.checked).length;
  $('harmony-go').disabled = !n;
  $('harmony-go').textContent = n ? `Split ${n} song${n > 1 ? 's' : ''}` : 'Split';
  $('harmony-all').textContent = harmonyBoxes().every((b) => b.checked) ? 'Select none' : 'Select all';
}
$('harmony-open').addEventListener('click', () => { closeSettings(); openHarmony().catch((err) => notice(err.message)); });
$('harmony-list').addEventListener('change', syncHarmonyGo);
$('harmony-all').addEventListener('click', () => { const on = !harmonyBoxes().every((b) => b.checked); harmonyBoxes().forEach((b) => { b.checked = on; }); syncHarmonyGo(); });
$('harmony-close').addEventListener('click', () => harmonyDlg.close());
$('harmony-go').addEventListener('click', async () => {
  const ids = harmonyBoxes().filter((b) => b.checked).map((b) => b.value);
  try {
    const r = await api('/api/harmony/split', JSON_PUT('POST', { ids }));
    harmonyDlg.close();
    notice(r.queued ? `${r.queued} song${r.queued > 1 ? 's' : ''} queued for splitting (see the queue).` : 'Nothing to split.', 'info');
    queue.refresh();
  } catch (err) { notice(err.message); }
});

// ── Split engine: what this computer is, and which split profile it runs by default ──
const DEVICE_TEXT = { cuda: 'NVIDIA graphics card (CUDA)', mps: 'Apple graphics (Metal)', cpu: 'processor only, no graphics acceleration' };
async function loadHardware() {
  try {
    const h = await api('/api/hardware');
    const m = h.machine;
    const sel = $('prof-sel');
    const autoP = h.profiles.find((p) => p.id === h.auto.id);
    sel.replaceChildren(
      el('option', { value: 'auto', textContent: `Auto · ${autoP.label}` }),
      ...h.profiles.map((p) => el('option', { value: p.id, textContent: `${p.label} · ${p.stems} stems${p.fits ? '' : ' · too big'}` })));
    sel.value = h.profile;
    const mem = m.device === 'cuda' && m.vramGB ? `${m.vramGB} GB graphics memory` : `${m.ramGB} GB memory`;
    $('prof-machine').textContent = `${m.name} · ${m.cores} cores · ${mem} · ${DEVICE_TEXT[m.device]}`;
    const live = h.profiles.find((p) => p.id === h.active);
    const how = h.profile === 'auto' ? `Picked for this computer: ${h.auto.why}. ` : '';
    $('prof-why').textContent = `${how}${live.detail} About ${fmtDur(live.timeSec)} for a ${Math.round(h.seconds / 60)}-min song (${h.measured ? 'measured on this computer' : 'estimated'}).`;
    sel.title = h.profiles.map((p) => `${p.label}: ${p.hint}, about ${fmtDur(p.timeSec)} per song`).join('\n');
  } catch (err) { $('prof-why').textContent = err.message; }
}
$('prof-sel').addEventListener('change', async () => {
  try {
    await api('/api/hardware/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: $('prof-sel').value }) });
    await Promise.all([loadHardware(), loadModes()]);
    countReprocess();
  } catch (err) { $('prof-why').textContent = err.message; }
});

// ── boot ──
wireIcons();
(async function init() {
  try {
    try { $('task').value = localStorage.getItem('stems:task') || 'all'; } catch { /* ignore */ }
    syncTask();
    await loadModes();
  } catch (err) {
    notice(err.message);
  }
  // still joined (this page was only reloaded): back to the band. Answered by this computer, so it takes no time.
  if ((!location.hash || location.hash === '#/') && (await api('/api/client').catch(() => null))?.connected) { location.replace('/remote'); return; }
  await loadLibrary().catch(() => {});
  route();
  watchBand();
})();

// A band this window joined last time is looked for in the background: the library is never held up, and a pop-up offers to join once
// a host answers. The address may have changed since, so the whole network is searched too, first at once and then now and then.
async function watchBand() {
  let last;
  try { last = (await api('/api/client/prefs')).resume; } catch { return; }
  if (last?.mode === 'join' && last.host && !sessionStorage.getItem('host-later')) watchHost(last.host);
}

const HOST_WAIT = [3000, 10000, 15000, 30000, 60000]; // quick at first, then once a minute for a host that stays away
const HOST_SEARCH_EVERY = 2 * 60 * 1000;
function watchHost(address) {
  let timer = 0, tries = 0, searchedAt = 0, stopped = false, busy = false;

  const find = async () => {
    const r = await api(`/api/client/probe?host=${encodeURIComponent(address)}`);
    if (r.available) return r;
    if (Date.now() - searchedAt < HOST_SEARCH_EVERY) return null;
    searchedAt = Date.now();
    return (await api('/api/client/hosts'))[0] || null;
  };
  const check = async () => {
    if (stopped || busy || document.visibilityState !== 'visible') return;
    clearTimeout(timer);
    busy = true;
    const h = await find().catch(() => null);
    busy = false;
    if (h) { stop(); offerHost(h); return; }
    timer = setTimeout(check, HOST_WAIT[Math.min(tries++, HOST_WAIT.length - 1)]);
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
  };
  document.addEventListener('visibilitychange', check);
  check();
}

function offerHost(h) {
  const no = el('button', { type: 'button', className: 'btn', textContent: 'Not now' });
  const yes = el('button', { type: 'button', className: 'btn primary', textContent: 'Connect' });
  no.dataset.i = 'x';
  yes.dataset.i = 'login';
  const popup = el('div', { className: 'host-popup', role: 'dialog', ariaLabel: 'Band host found' },
    el('b', { textContent: `${h.name || h.address} is available` }),
    el('span', { textContent: 'Join it to play live with the band, in sync with the host.' }),
    el('div', { className: 'host-popup-actions' }, no, yes));
  no.addEventListener('click', () => { sessionStorage.setItem('host-later', '1'); popup.remove(); });
  yes.addEventListener('click', async () => {
    yes.disabled = true;
    yes.textContent = 'Connecting…';
    try {
      await api('/api/client/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host: h.address }) });
      location.replace('/remote');
    } catch (e) {
      yes.disabled = false;
      yes.textContent = 'Connect';
      notice(e.message);
    }
  });
  document.body.append(popup);
}

// The more-options popover closes on a click outside it or on Escape.
const more = document.querySelector('details.more');
document.addEventListener('pointerdown', (e) => { if (more?.open && !more.contains(e.target)) more.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && more?.open) { more.open = false; e.stopPropagation(); } }, true);

// Pane scrollbars appear only while the user scrolls by hand, not while playback scrolls the panes.
{
  const timers = new WeakMap();
  const show = (e) => {
    const box = e.target.closest?.('.ly-body, .chart, .tab-body, .fing-side');
    if (!box) return;
    box.classList.add('manual');
    clearTimeout(timers.get(box));
    timers.set(box, setTimeout(() => box.classList.remove('manual'), 900));
  };
  for (const ev of ['wheel', 'touchmove', 'pointerdown', 'keydown']) document.addEventListener(ev, show, { passive: true, capture: true });
}

// ── first-run setup: what macOS still has to allow (microphone, unlock). Listed only while missing, checked again whenever the window returns. ──
async function paintSetup() {
  let todo = [];
  try { todo = await api('/api/permissions'); } catch { todo = []; }
  $('setup-bar').hidden = $('perm-sec').hidden = !todo.length;
  $('setup-list').textContent = todo.map((p) => p.label.toLowerCase()).join(', ');
  $('perm-rows').replaceChildren(...todo.map((p) => {
    const b = el('button', { className: 'btn small', type: 'button', textContent: p.how === 'ask' ? `Allow ${p.label.toLowerCase()}` : `Open ${p.label} settings`, title: p.why });
    b.addEventListener('click', async () => {
      try { await api(`/api/permissions/${p.id}`, { method: 'POST' }); } catch (err) { notice(err.message); }
      setTimeout(paintSetup, 1500);
    });
    return b;
  }));
}
$('setup-open').addEventListener('click', () => $('settings-btn').click());
document.addEventListener('visibilitychange', () => { if (!document.hidden) paintSetup(); });
window.addEventListener('focus', paintSetup);
paintSetup();
