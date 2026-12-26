import { touchLock } from './touch-lock.js';
// Band mode, phone side. Follows the host's player over a WebSocket (server clock as the shared
// timeline), shows lyrics (optionally with chords above the syllables they land on) or the bar chart,
// and can drive the host, hear it locally, or go solo.
import { TUNINGS, chordName, chordPaint, keyName, nameHue, useFlats, getAccidentals, setAccidentals, shapeChoiceKey, simplify, voicing, pianoInversions, pianoSequence, pianoVoicing } from './theory.js';
import { createChoices, guitarDiagram, hasServerPrefs, pianoDiagram, pickFingering, saveServerPrefs, serverPrefs } from './fingerings.js';
import { createMedia } from './media.js';
import { offsetIn } from './scroll.js';
import { paintCover } from './cover.js';
import { describe } from './band.js';
import { timeLine, splitAt, chordRoom } from './lyrics.js';
import { createSocket } from './socket.js';
import { nameOf, windowTitle } from './names.js';
import { onScaleWheel } from './scale-wheel.js';
import { createNotes } from './notes.js';
import { toAlphaTex, timeline, transposeFrets, pianoPart } from './alphatex.js';
import { createNotation } from './notation.js';
import { scoreLayout, paintScore, segmentsOf, partFifths } from './studio-staff.js';
import { createTuner } from './tuner.js';
import { createMetronome } from './metronome.js';
import { instrumentIcon } from './instruments.js';
import { newestRelease, watchUpdates } from './updates.js';
import { playTime, totalTime } from './playlist-view.js';
import { watchInstall } from './install.js';
import { createClock, createServo, loopGap } from './sync.js';

const $ = (id) => document.getElementById(id);
const touchLocked = touchLock($('touch-lock'));
const LS = 'prismix.remote';
// The Android app answers https://offline.prismix itself, from songs kept on the phone: no host, solo only.
let cloudName = 'Band cloud';
const CLOUD = location.hostname === 'cloud.prismix'; // the app's band cloud: same page, data from the cloud
const OFFLINE = location.hostname === 'offline.prismix' || CLOUD;
const store = (() => {
  try {
    const mine = JSON.parse(localStorage.getItem(LS)) || {};
    // each origin has its own localStorage: the app keeps one copy of the settings for both
    if (OFFLINE) return { ...mine, ...JSON.parse((window.PrismixShell || window.Android)?.stashed?.() || '{}'), pin: '' };
    return mine;
  } catch { return {}; }
})();
let lastMe = '';
const save = () => {
  localStorage.setItem(LS, JSON.stringify(store));
  if (hasServerPrefs && store.name && store.role) { // the desktop window forgets its storage on every start: the computer keeps who you are
    const me = JSON.stringify({ name: store.name, role: store.role, chords: store.chords, view: store.view });
    if (me !== lastMe) { lastMe = me; saveServerPrefs({ me: JSON.parse(me) }); }
  }
  try { (window.PrismixShell || window.Android)?.stash?.(JSON.stringify({ ...store, pin: undefined })); } catch { /* the copy is a convenience */ }
};
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const droid = window.PrismixShell || window.Android; // bridge from the native shell (Android or iOS), absent in a plain browser
{
  const v = String(droid?.appVersion?.() || '');
  if (v) { $('app-ver').textContent = v; $('app-ver').hidden = false; }
  $('app-ver').onclick = async () => {
    if (hasServerPrefs) return updates.check();
    if (droid?.checkUpdate) return droid.checkUpdate(); // the Android app downloads the update and offers to install it
    notice('Checking for updates…');
    try {
      const u = await newestRelease(v);
      notice(u.newer ? `Prismix ${u.version} is available on GitHub` : `Prismix ${v} is the latest version`);
    } catch { notice('Could not reach GitHub to check for updates'); }
  };
}

if (!droid && !hasServerPrefs) {
  watchInstall({ row: $('install-row'), button: $('install'), how: $('install-how'), hint: $('j-install') });
  // a plain browser runs whatever version the host serves
  fetch('/remote/hello').then((r) => r.json()).then((h) => {
    $('app-ver').textContent = h.version; $('app-ver').hidden = false;
    $('app-ver').removeAttribute('data-i'); $('app-ver').disabled = true; $('app-ver').title = 'The version the host runs';
  }).catch(() => { /* the label is optional */ });
}

// Who you are follows you to every computer: each one is its own origin with its own empty storage, so the name and part are also kept
// by the app (Android, iOS) or, in the desktop window, by the computer itself.
{
  let me = {};
  try { me = JSON.parse(droid?.stashed?.() || '{}'); } catch { /* nothing kept */ }
  if (hasServerPrefs) me = { ...me, ...((await serverPrefs()).me || {}) };
  if (!store.name || !store.role) {
    for (const k of ['name', 'role', 'chords', 'view']) if (me[k] != null && store[k] == null) store[k] = me[k];
  }
}

function floorIndex(arr, x) {
  let lo = 0, hi = arr.length - 1, r = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) { r = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return r;
}

// The hub's PIN rides along on every same-origin request, including the player's stem fetches.
const rawFetch = window.fetch.bind(window);
// The desktop window shows this page while it is joined to a host: its own updates are still offered here.
const updates = hasServerPrefs ? watchUpdates({ fetch: (...a) => rawFetch(...a), notice: (t) => notice(t), onVersion: (v) => { $('app-ver').textContent = v; $('app-ver').hidden = false; } }) : null;
window.fetch = (input, init = {}) => {
  if (store.pin && typeof input === 'string' && input.startsWith('/')) {
    init = { ...init, headers: { ...init.headers, 'x-band-token': store.pin } };
  }
  return rawFetch(input, init);
};
const getJson = async (url) => {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
};

// ── state ──
const S = {
  rtt: null,
  host: null, // last state broadcast by the host
  want: null, // id/model of the song last requested from the host
  fail: null, // {id, model, text} when that song could not be loaded
  hostOnline: false,
  track: null, // {id, model, meta, structure, chords[], chordT[], barT[], lyrics}
  mode: OFFLINE ? 'solo' : store.mode || 'follow', // follow | listen | solo
  view: store.view || 'lyrics', // lyrics | chords
  withChords: store.chords ?? false,
  tabChords: store.tabChords ?? true, // chords above the tab staff
  part: store.part || null, // guitar | bass, which tab to show
  simple: store.simple ?? false, // simpler chord names, on this phone only
  locked: false,
  local: null, // StemPlayer, created on demand
  localTrack: null,
  lat: store.lat || 0, // ms
  solo: { tempo: 1, semitones: 0, chord: 0, lock: true },
  capo: 0, // this phone's own capo for the open song: never taken from the host, and each song keeps its own
};
const shared = createClock();
const serverNow = () => performance.now() + shared.offset;

// ── appearance ──
const BARS = { light: '#f6f3ec', dark: '#121110' };
function applyLook() {
  const root = document.documentElement;
  root.style.setProperty('--fs', String(store.fs || 1));
  // dark or light; a phone that never chose (or chose the old "auto") starts from the system's setting
  const dark = store.theme === 'dark' || (store.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? BARS.dark : BARS.light;
  droid?.setBars?.(dark ? BARS.dark : BARS.light, !dark);
  document.querySelectorAll('#theme-seg button').forEach((b) => b.setAttribute('aria-checked', String((dark ? 'dark' : 'light') === b.dataset.theme)));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);
applyLook();

let seekDrag = false, seekHold = 0; // see the seek bar handlers

// ── connection + clock ──
let welcomed = false;
const net = createSocket({
  url: () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
  fatal: [4001, 4003],
  auto: false,
  onopen: () => {
    net.send({ t: 'hello', name: store.name, role: store.role, token: store.pin });
    pings();
  },
  onmessage: onMessage,
  onclose: (e, fatal) => {
    S.hostOnline = false;
    if (fatal) { setLink('bad', 'Disconnected'); showJoin(e.code === 4001 ? 'Wrong PIN.' : 'The host removed you.', e.code === 4001); return; }
    setLink('bad', 'Reconnecting…');
    if (!welcomed) $('boot').querySelector('p').textContent = 'Looking for the host…';
  },
});
const ping = () => net.send({ t: 'ping', c: performance.now() });
const pings = () => { for (let i = 0; i < 8; i++) setTimeout(ping, i * 120); };
setInterval(ping, 4000);

function setLink(state, text) {
  $('dot').className = `dot ${state}`;
  $('dot').title = text;
  $('net').textContent = text;
}

function onMessage(m) {
  if (m.t === 'welcome') {
    welcomed = true;
    $('boot').hidden = true;
    $('join').hidden = true;
    $('app').hidden = false;
    layout();
    S.locked = m.locked;
    const wasSpeaker = S.speaker != null && S.speaker === S.id;
    S.id = m.id;
    S.speaker = m.speaker;
    if (wasSpeaker && S.mode === 'listen' && S.local) sendSpeaker(true); // back after a Wi-Fi gap under a new id: or the host would sound as well
    paintSpeaker();
    $('locked').hidden = !m.locked;
    if (m.state?.t) setHost(m.state);
    chrome();
    if (!S.shown) { S.shown = true; render(); } // a reconnect keeps the page as it is: no rebuild, no scroll reset
  } else if (m.t === 'denied') {
    showJoin('This host needs a PIN.', true);
  } else if (m.t === 'pong') {
    shared.add(m.c, performance.now(), m.s);
    S.rtt = shared.rtt;
    net.send({ t: 'rtt', v: S.rtt });
    setLink(S.hostOnline ? 'live' : 'bad', `${S.hostOnline ? 'Connected' : 'Host offline'} · ${Math.round(S.rtt)} ms`);
  } else if (m.t === 'state') {
    setHost(m);
  } else if (m.t === 'roster') {
    S.locked = m.locked;
    S.hostOnline = m.hostOnline;
    const wasMe = S.speaker != null && S.speaker === S.id;
    S.speaker = m.speaker;
    paintSpeaker();
    if (S.speaker === S.id && S.mode !== 'listen' && !OFFLINE) setMode('listen'); // the host picked this phone
    else if (wasMe && S.speaker !== S.id && S.mode === 'listen') setMode('follow'); // the host took the sound back
    $('locked').hidden = !m.locked;
    if (!m.hostOnline) { $('sub').textContent = 'Host offline'; setLink('bad', 'Host offline'); }
  } else if (m.t === 'changed') {
    const text = describe(m);
    if (text) { notice(text); lastChange = performance.now(); }
  } else if (m.t === 'notes' || m.t === 'noteerr') {
    stickers.onMessage(m);
  } else if (m.t === 'locked') {
    $('locked').hidden = false;
  } else if (m.t === 'kicked') {
    showJoin('The host removed you.');
  }
}

let lastChange = -1e4; // when someone else's change was last announced
function setHost(m) {
  const before = S.host ? hostPos() : null;
  const wasPlaying = !!S.host?.playing;
  const prev = S.host;
  S.host = m;
  if (prev && prev.id === m.id && performance.now() - lastChange > 2000) { // the computer changed a shared setting itself
    const tell = (op, v) => notice(describe({ who: 'Host', op, v }));
    if (prev.tempo !== m.tempo) tell('tempo', m.tempo);
    else if (prev.semitones !== m.semitones) tell('pitch', m.semitones);
    else if ((prev.chordKey ?? 0) !== (m.chordKey ?? 0)) tell('chordkey', m.chordKey ?? 0);
    else if ((prev.chordLock ?? true) !== (m.chordLock ?? true)) tell('chordlock', m.chordLock ?? true);
  }
  S.hostOnline = true;
  paintMetro();
  // Compare with the last song asked for, not the last state: a failed song must not be retried on every update.
  const key = m.id ? `${m.id}/${m.model}` : null;
  if (key && key !== S.want && S.mode !== 'solo') { S.want = key; loadTrack(m.id, m.model); }
  // The host refreshes its state every couple of seconds; only a seek or a play/pause is worth a hard re-sync.
  syncMedia();
  if (S.mode === 'listen') syncLocal(before == null || wasPlaying !== !!m.playing || Math.abs(hostPos() - before) > 0.4);
}

const send = (op, v) => {
  if (S.locked) { notice('Stage lock is on. Only the host can change playback.'); return; }
  net.send({ t: 'cmd', op, v });
};

// Stickers go through the band socket: a phone is read-only over HTTP.
const stickers = createNotes({ id: () => S.track?.id || null, send: (m) => net.send(m), roots: () => [$('stage')], button: $('nt-btn') });
if (OFFLINE) $('nt-btn').hidden = true;

// ── the shared timeline ──
/** Where the room is in the song, `ahead` seconds from now. */
const hostPos = (ahead = 0) => {
  const h = S.host;
  if (!h) return 0;
  let p = h.pos;
  if (h.playing) {
    p += Math.max(0, (serverNow() - h.s) / 1000 + ahead - (h.startIn || 0)) * h.tempo;
    if (h.loop && p >= h.loop.b) p = h.loop.a + ((p - h.loop.a) % (h.loop.b - h.loop.a));
  }
  return clamp(p, 0, S.track?.meta.duration ?? p);
};
// Offset estimates and the host's periodic state refresh move the raw position by tens of milliseconds. Slew a
// local clock towards it instead of following it, so lines and bars do not flicker at their boundaries.
const clock = { p: 0, at: 0, key: '' };
function smoothPos() {
  const raw = hostPos(), now = performance.now(), h = S.host;
  const key = `${S.track?.id}|${h?.playing}|${h?.tempo}`;
  if (h?.count && hostPos() === 0) { clock.at = 0; return 0; }
  const dt = Math.min((now - clock.at) / 1000, 0.25);
  let p = clock.p + (h?.playing ? dt * h.tempo : 0);
  const err = raw - p;
  if (key !== clock.key || clock.at === 0 || Math.abs(err) > 0.35) p = raw; else p += err * Math.min(1, dt * 4);
  Object.assign(clock, { p, at: now, key });
  return p;
}
const soloActive = () => S.mode === 'solo' && S.local;
const pos = () => (soloActive() ? Math.max(0, S.local.position - S.local.outLatency * S.local.tempo) : smoothPos());
const playing = () => (soloActive() ? S.local.playing : !!S.host?.playing);
const tempo = () => (S.mode === 'solo' ? S.solo.tempo : S.host?.tempo ?? 1);
const chordKey = () => (S.mode === 'solo' ? S.solo.chord : S.host?.chordKey ?? 0);
const semis = () => (S.mode === 'solo' ? S.solo.semitones : S.host?.semitones ?? 0);
const chordLock = () => (S.mode === 'solo' ? S.solo.lock : S.host?.chordLock ?? true);
/** Semitones the chords are read from the original key: with the audio while locked, else only the chord key. */
const chordShift = () => (chordLock() ? semis() : chordKey());
/** What the written shapes sit below the sounding chords: the capo lowers what is fretted. */
const shapeShift = () => chordShift() - S.capo;
/** What the tab is written in: the capo moves it only when this phone's "Tab follows capo" is on. */
const tabShift = () => shapeShift() + (store.tabCapo ? 0 : S.capo);
const masterLevel = () => (S.mode === 'follow' ? S.host?.master ?? 1 : store.master ?? 1);

// ── track data ──
/**
 * The analyser can hand back the same chord twice in a row, a one-beat blip between two equal chords, or a
 * change that lands a hair before the bar line. Fold those so a chord is written once, where it really starts.
 */
function tidyChords(st, simple = false) {
  const same = (a, b) => a && b && a.r === b.r && a.q === b.q;
  let cs = st.chords.map((c) => ({ ...(simple ? simplify(c) : c) }));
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

function buildChords(t) {
  t.chords = tidyChords(t.structure, S.simple);
  t.chordT = t.chords.map((c) => t.beatSec(c.b));
}

let loadToken = 0;
async function loadTrack(id, model) {
  const mine = ++loadToken;
  S.track = null;
  metro.setStructure(null);
  S.fail = null;
  S.capo = clamp(Number(store.capos?.[id]) || 0, 0, 7);
  S.view = store.view || 'lyrics'; // chrome() falls back to lyrics for a song without a tab: the next song gets the chosen view back
  stickers.load();
  $('title').textContent = 'Loading…';
  $('sub').textContent = '';
  render();
  try {
    const [meta, structure] = await Promise.all([
      getJson(`/api/library/${id}/${model}`),
      getJson(`/media/${id}/structure.json`).catch(() => null),
    ]);
    if (mine !== loadToken) return;
    const t = { id, model, meta, structure, lyrics: null, pending: true, tabDone: !structure };
    // The host may have to recognise or align the words first, which takes minutes: show the song meanwhile.
    getJson(`/api/lyrics/${id}`).then((lyrics) => {
      if (mine !== loadToken) return;
      t.lyrics = lyrics;
      t.pending = false;
      render();
    }).catch((e) => { console.error('lyrics', e); t.pending = false; if (mine === loadToken) render(); });
    if (structure) {
      getJson(`/api/tabdata/${id}`).then((d) => {
        if (mine !== loadToken) return;
        t.tabDone = true;
        if (!d?.found) { chrome(); if (S.view === 'tab') render(); return; }
        t.tab = d;
        if (!OFFLINE && off.have.has(id)) droid?.offlineRefreshTab?.(id, store.pin || ''); // the copy saved on the phone follows the host's tab
        for (const [k, p] of Object.entries(d.tracks)) p.kind ||= k.replace(/\d+$/, '');
        // a part the user imported (their own file or a Soundslice slice) opens first, in their instrument when it has one; the rest stay in the picker
        const imported = Object.keys(d.tracks).filter((k) => !d.tracks[k].auto && ['file', 'soundslice', 'recorded'].includes(d.tracks[k].source || d.source));
        S.part = imported.find((k) => d.tracks[k].kind === roleKey()) || imported[0]
          || (d.tracks[S.part] ? S.part : firstOf(d, roleKey()) || Object.keys(d.tracks)[0]);
        chrome();
        if (S.view === 'tab') render();
      }).catch(() => { t.tabDone = true; });
      const b = structure.beats;
      t.beatSec = (x) => {
        if (x <= 0) return b[0] + x * (b[1] - b[0]);
        if (x >= b.length - 1) return b.at(-1) + (x - b.length + 1) * (b.at(-1) - b.at(-2));
        const i = Math.floor(x);
        return b[i] + (b[i + 1] - b[i]) * (x - i);
      };
      t.barT = structure.bars.map(t.beatSec);
      buildChords(t);
    }
    S.track = t;
    getJson(`/api/library/${id}/setup`).then((s) => { t.skips = s?.skips ?? s?.autoSkips ?? []; applySkips(); }).catch(() => { /* no setup: the whole song plays */ });
    metro.setStructure(t.structure);
    stickers.load();
    const name = nameOf(id, meta);
    $('title').textContent = name.title;
    $('title').title = meta.title;
    $('sub').textContent = name.artist;
    document.title = windowTitle(name);
    $('t-dur').textContent = fmt(meta.duration);
    if (S.pl && !S.pl.items.some((x) => x.id === id)) S.pl = null;
    syncPlNav();
    render();
    if (S.mode !== 'follow') ensureLocal().then(claimSpeaker, (e) => notice(`Could not load audio: ${e?.message || e}`));
    if (store.autosave && !OFFLINE && !off.have.has(id)) keep(id, model);
  } catch (err) {
    if (mine !== loadToken) return;
    const code = +err.message;
    S.fail = {
      id, model,
      text: code === 404 ? 'The host has no ready copy of this song. It may still be processing, or it was removed.'
        : code === 401 ? 'The host asked for a PIN. Change your name or part in the menu to enter it.'
        : 'Could not reach the host. Check that both devices are on the same Wi-Fi.',
    };
    $('title').textContent = 'Song unavailable';
    document.title = 'Prismix';
    render();
  }
}

// ── rendering ──
const flats = () => S.track?.structure && useFlats(S.track.structure.key, shapeShift());
const cname = (c) => chordName(c, shapeShift(), flats());
const hueOf = (c) => chordPaint(c, chordShift()).hue;
function pill(c, i) {
  const e = el('span', { className: 'chord', textContent: cname(c) });
  e.style.setProperty('--h', hueOf(c));
  nodes.chords.push({ el: e, c, i });
  return e;
}
function relabel() {
  for (const r of nodes.chords || []) {
    r.el.textContent = cname(r.c);
    r.el.style.setProperty('--h', hueOf(r.c));
  }
  fit();
}

// A chord wider than its syllable would push the rest of the word away. Let it hang over the next syllable
// when that one has no chord of its own, so words stay whole.
function fit() {
  if (S.view !== 'lyrics' || !nodes.lines) return;
  const sys = nodes.lines.map((n) => n.syl).filter((l) => l.length);
  for (const line of sys) for (const sy of line) { sy.el.style.marginRight = ''; }
  const plan = [];
  for (const line of sys) {
    line.forEach((sy, k) => {
      const chs = sy.el.firstElementChild;
      const nx = line[k + 1];
      if (!chs?.classList.contains('chs') || !nx) return;
      const tx = sy.el.querySelector('.tx');
      const over = chs.offsetWidth - tx.offsetWidth;
      if (over <= 0) return;
      if (nx.el.firstElementChild?.classList.contains('chs')) {
        return;
      }
      plan.push([sy.el, -Math.min(over, nx.el.querySelector('.tx').offsetWidth)]);
    });
  }
  for (const [e, m] of plan) e.style.marginRight = `${m}px`;
}

let last = {};
let nodes = { chords: [] }; // per-view handles for cheap per-frame updates
const scrollLock = { until: 0 };

const roleKey = () => (store.role === 'bass' ? 'bass' : store.role === 'keys' ? 'keys' : store.role === 'drums' ? 'drums' : 'guitar');
const KINDS = ['vocals', 'guitar', 'bass', 'keys', 'drums', 'other'];
// Drum lanes, top to bottom: cymbals/hats, toms, snare, kick. Each hit becomes a mark in its lane.
const firstOf = (tab, kind) => Object.keys(tab.tracks).find((k) => tab.tracks[k].kind === kind);
const cap = (k) => k[0].toUpperCase() + k.slice(1);
// Where a part came from: the web (Songsterr), a Soundslice slice, the user's own file, or Prismix's own transcription.
const sourceOf = (tab, p) => (p.auto ? 'auto' : p.source || tab.source || 'songsterr');
// Shared through the band cloud: marked by the host, or (reading from the cloud itself) every part the user brought in or edited.
const syncedPart = (p) => !!p.synced || (CLOUD && !p.auto && (!!p.edited || ['file', 'soundslice', 'recorded'].includes(p.source)));
const sourceName = (tab, p) => ({ auto: 'Prismix', recorded: 'Your recording', soundslice: 'Soundslice', file: p.label || 'Your file', songsterr: 'Songsterr' })[sourceOf(tab, p)] || 'Songsterr';

function paintParts() {
  const tab = S.track?.tab, on = !!tab && S.view === 'tab';
  const kinds = on ? KINDS.filter((k) => firstOf(tab, k)) : [];
  const kind = tab?.tracks[S.part]?.kind;
  const mk = (text, data, pressed) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    Object.assign(b.dataset, data);
    b.setAttribute('aria-selected', String(pressed));
    return b;
  };
  $('tab-part').replaceChildren(...kinds.map((k) => {
    const b = mk(cap(k), { kind: k }, k === kind);
    b.insertAdjacentHTML('afterbegin', instrumentIcon(k));
    b.classList.toggle('synced', Object.values(tab.tracks).some((p) => p.kind === k && syncedPart(p)));
    return b;
  }));
  $('tab-part').hidden = kinds.length < 2;
  const same = on ? Object.keys(tab.tracks).filter((k) => tab.tracks[k].kind === kind) : [];
  const mixed = on && new Set(same.map((k) => sourceOf(tab, tab.tracks[k]))).size > 1; // parts from different places: say where each is from
  $('tab-variant').replaceChildren(...same.map((k, i) => {
    const b = mk(mixed ? `${i + 1} · ${sourceName(tab, tab.tracks[k])}` : String(i + 1), { part: k }, k === S.part);
    b.classList.toggle('synced', syncedPart(tab.tracks[k]));
    return b;
  }));
  $('tab-variant').hidden = same.length < 2;
  const part = on ? tab.tracks[S.part] : null;
  // how the part is written: tab or score for strings, repeated patterns or the whole chart for drums
  const looks = !part ? [] : part.kind === 'drums'
    ? [['repeat', 'Patterns', 'stems:tab-pattern', '1', drumPatterns()], ['scroll', 'Scroll', 'stems:tab-pattern', '0', !drumPatterns()]]
    : FRETTED.has(part.kind)
      ? [['tab', 'Tab', 'prismix.tabPiano', '0', !wantsPiano(part)], ['score', 'Score', 'prismix.tabPiano', '1', wantsPiano(part)]] : [];
  $('tab-view').replaceChildren(...looks.map(([icon, text, key, value, on]) => {
    const b = mk(text, { i: icon }, on);
    b.onclick = () => { if (on) return; localStorage.setItem(key, value); chrome(); render(); };
    return b;
  }));
  $('tab-view').hidden = !looks.length;
}

function chrome() {
  if (S.view === 'tab' && S.track?.tabDone && !S.track.tab) S.view = 'lyrics'; // this song has no tab
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === S.view)));
  const tab = !!S.track?.tab;
  $('tab-btn').hidden = !tab;
  paintParts();
  $('chord-sw').hidden = S.view === 'chords' || (S.view === 'tab' && S.track?.tab?.tracks[S.part]?.kind === 'drums');
  $('chord-lbl').textContent = S.view === 'tab' ? 'Chords above tab' : 'Chords on lyrics';
  $('with-chords').checked = S.view === 'tab' ? S.tabChords : S.withChords;
}

function render() {
  last = { semis: tabShift() };
  nodes.at?.api.destroy();
  nodes = { chords: [] };
  const stage = $('stage');
  stage.replaceChildren();
  stage.scrollTop = 0;
  aim.top = null;
  chrome();
  const t = S.track;
  if (!t && S.fail) {
    stage.append(el('div', { className: 'empty' },
      el('p', { textContent: S.fail.text }),
      el('button', { className: 'btn', type: 'button', textContent: 'Try again', onclick: () => loadTrack(S.fail.id, S.fail.model) })));
    return;
  }
  if (!t) { stage.append(el('p', { className: 'empty', textContent: S.host?.id ? 'Loading…' : 'Waiting for the host to open a song.' })); return; }
  if (S.view === 'chords') renderChart(stage, t); else if (S.view === 'tab' && t.tab) renderTab(stage, t); else renderLyrics(stage, t);
  fit();
  fitTab();
  update();
}

function renderLyrics(stage, t) {
  const ly = t.lyrics;
  if (!ly?.lines?.length) { stage.append(el('p', { className: 'empty', textContent: t.pending ? 'Finding the lyrics… the host may be listening to the song.' : t.structure ? 'No lyrics for this song. The Chords tab has the bars.' : 'No lyrics for this song.' })); return; }
  const withChords = S.withChords && ly.synced && !!t.chords;
  const box = el('div', { className: `ly${ly.synced ? '' : ' plain'}${withChords ? ' with-chords' : ''}` });
  nodes.lines = [];
  nodes.lineT = [];
  nodes.gaps = []; // stretches without singing: a ♪ row lit with a countdown while it plays
  const REST_S = 4;
  const restRow = (t0, t1) => {
    const cnt = el('span', { className: 'cnt' });
    const chs = el('span', { className: 'chs' });
    const row = el('div', { className: 'ln rest' }, el('span', { className: 'mark', textContent: '♪' }), chs, cnt);
    nodes.gaps.push({ el: row, cnt, chs, t0, t1 });
    return row;
  };
  const lines = ly.lines;
  const cs = withChords ? t.chordT.map((tt, i) => ({ t: tt, i, c: t.chords[i] })) : [];
  let ci = 0;
  const instr = (label, list, rest) => {
    if (!list.length) { if (rest) box.append(rest.el); return; }
    if (label) box.append(el('div', { className: 'sec', textContent: label }));
    if (rest) { rest.chs.append(...list.map((k) => pill(k.c, k.i))); box.append(rest.el); return; } // the chords of a pause sit beside its countdown
    box.append(el('div', { className: 'ln instr' }, el('span', { className: 'chs' }, ...list.map((k) => pill(k.c, k.i)))));
  };
  let sec = null;
  lines.forEach((ln, i) => {
    const text = ln.text || '♪';
    const row = el('div', { className: 'ln' });
    if (/[\u0400-\u04FF]/.test(text)) row.lang = 'ru'; // tells the phone to pick a font with proper Cyrillic and drops the tight tracking
    const node = { el: row, syl: [], t: ln.t ?? Infinity };
    const head = () => { if (ln.sec && ln.sec !== sec) box.append(el('div', { className: 'sec', textContent: ln.sec })); sec = ln.sec || sec; };
    if (!ly.synced || ln.t == null) {
      head();
      row.textContent = text;
    } else {
      let next = null;
      for (let k = i + 1; k < lines.length; k++) if (lines[k].t != null) { next = lines[k].t; break; }
      const tl = timeLine(text, ln.t, next, ln.ws, ln.we);
      const lo = i === 0 ? ln.t - 0.15 : ln.t;
      const gap = [];
      while (ci < cs.length && cs[ci].t < lo) gap.push(cs[ci++]);
      if (!nodes.lines.some((n) => n.end != null) && ln.t >= REST_S) restRow(0, ln.t);
      const rest = nodes.gaps.at(-1)?.t1 === ln.t ? nodes.gaps.at(-1) : null; // the pause that ends with this line
      instr(i === 0 ? 'Intro' : '', rest || i === 0 || ln.t - (lines[i - 1].e ?? lines[i - 1].t) > 2 ? gap : [], rest);
      head();
      const here = [];
      while (ci < cs.length && cs[ci].t < tl.end) here.push(cs[ci++]);
      splitAt(tl, here.map((k) => k.t));
      const slots = tl.syl.map(() => []);
      for (const k of here) slots[Math.max(0, tl.syl.findLastIndex((o) => o.t <= k.t + 0.08))].push(k);
      // chips are .6 of the text's size: their letters, padding and the gap after them, in the line's own em
      const room = chordRoom(tl, (k) => (slots[k].length ? `${slots[k].reduce((w, x) => w + (cname(x.c).length * 0.62 + 1) * 0.6 + 0.25, 0).toFixed(2)}em` : ''));
      let si = 0;
      for (const p of tl.parts) {
        if (p.space) continue;
        const word = el('span', { className: 'w' });
        row.append(word);
        word.append(...p.pieces.map((o, j) => {
          const sy = el('span', { className: 'sy' });
          if (room.has(si)) (j ? sy : word).style.marginLeft = room.get(si);
          if (slots[si].length) {
            sy.append(el('span', { className: 'chs' }, ...slots[si].map((k) => { const pl = pill(k.c, k.i); if (k.carry) pl.classList.add('carry'); return pl; })));
          }
          const tx = el('span', { className: 'tx', textContent: o.txt });
          sy.append(tx);
          sy.dataset.t = String(o.t);
          sy.dataset.e = String(o.e);
          node.syl.push({ el: sy, t: o.t, e: o.e, s: 0 });
          si++;
          return sy;
        }));
      }
      node.end = tl.end;
    }
    nodes.lines.push(node);
    nodes.lineT.push(node.t);
    box.append(row);
    if (node.end != null) { // a long pause before the next sung line
      const nx = lines.slice(i + 1).find((x) => x.t != null && x.text);
      if (nx && nx.t - node.end >= REST_S) restRow(node.end, nx.t); // shown right above the line it leads to
    }
  });
  if (withChords && ci < cs.length) instr('Outro', cs.slice(ci));
  stage.append(box);
}

// ── tab ──
// Songsterr's bars were matched to the recording's bars on the host, so a tab bar is drawn over exactly the
// stretch of the song it is played in: notes, chords and words all sit at their time inside the bar.
const TAB_BAR_MIN = 11; // rem a bar needs before a row takes one more

function tabWords(t) {
  const ly = t.lyrics;
  if (!ly?.synced) return [];
  const out = [];
  ly.lines.forEach((ln, i) => {
    if (!ln.text || ln.t == null) return;
    let next = null;
    for (let k = i + 1; k < ly.lines.length; k++) if (ly.lines[k].t != null) { next = ly.lines[k].t; break; }
    for (const p of timeLine(ln.text, ln.t, next, ln.ws, ln.we).parts) {
      if (p.pieces) out.push({ txt: p.pieces.map((o) => o.txt).join(''), t: p.pieces[0].t, e: p.pieces.at(-1).e });
    }
  });
  return out;
}

// bars per row; a drum bar holds up to sixteen notes, so it wants about twice the room of a fret bar
const tabRows = (stage, drums) => Math.max(1, Math.floor(stage.clientWidth / (TAB_BAR_MIN * (drums ? 2 : 1) * parseFloat(getComputedStyle(document.documentElement).fontSize))));

// Keys, voices and other pitched parts are always a score at sounding pitch; guitar and bass can be read as one too, like on the desktop.
const FRETTED = new Set(['guitar', 'bass']);
const wantsPiano = (part) => !!part && part.kind !== 'drums' && (!FRETTED.has(part.kind) || localStorage.getItem('prismix.tabPiano') === '1');

const drumPatterns = () => localStorage.getItem('stems:tab-pattern') !== '0';

// Drums in pattern mode: the pattern that is playing stays put while a line sweeps its bars and a countdown runs; a few bars before it
// ends the next pattern shows dimmed below and takes over when its time comes.
const PAT_NEXT = 4;
function patternTo(j) {
  const P = nodes.pat, at = clamp(j, P.from, P.to), sg = P.segOf[at], seg = P.segs[sg];
  const left = P.from + seg.first + seg.len - 1 - at;
  const nextOn = left < PAT_NEXT && !!P.segs[sg + 1];
  const key = `${sg}:${nextOn}`;
  if (key !== P.shown) {
    P.shown = key;
    for (const { row, seg: rs } of P.rows) { row.hidden = !(rs === sg || (nextOn && rs === sg + 1)); row.classList.toggle('next', rs === sg + 1); }
  }
  const c = $('stage').querySelector('.tab-count');
  if (c) {
    c.textContent = String(left + 1);
    c.style.setProperty('--cd', String(seg.len > 1 ? Math.round(145 - 120 * ((seg.len - 1 - left) / (seg.len - 1))) : 25)); // green on the first bar, red on the last
    c.classList.add('counted');
  }
  const cell = j >= P.from && j <= P.to ? nodes.bars[j] : null;
  for (const n of P.cells) n.classList.toggle('now', n === cell);
}
// The bar a tap means: in a pattern, the round that is playing now.
function patternBar(bar) {
  const P = nodes.pat, j0 = nodes.bars.indexOf(bar);
  if (j0 < 0) return j0;
  const seg = P.segs[P.segOf[j0]], q = j0 - P.from - seg.first;
  const now = clamp(last.bi ?? 0, P.from, P.to);
  const round = P.segOf[now] === P.segOf[j0] ? Math.floor((now - P.from - seg.first) / seg.p) : 0;
  return P.from + seg.first + round * seg.p + q;
}

function renderTab(stage, t) {
  const tab = t.tab, st = t.structure, part = tab.tracks[S.part];
  if (!part || !st) return;
  const rows = tabRows(stage, part.kind === 'drums');
  const bars = st.bars;
  const diffs = bars.slice(1).map((b, i) => b - bars[i]).sort((a, b) => a - b);
  const bpb = diffs.length ? diffs[diffs.length >> 1] : 4;
  const endT = (j) => t.beatSec(bars[j + 1] ?? bars[j] + bpb);
  const of = new Map(); // recording bar -> tab bar
  tab.map.forEach((j, i) => { if (j != null && !of.has(j) && i < part.bars.length) of.set(j, i); });
  const first = [...of.keys()].reduce((a, b) => Math.min(a, b), Infinity);
  const last = [...of.keys()].reduce((a, b) => Math.max(a, b), -1);
  const piano = wantsPiano(part) && !notationFailed.has(`${t.id}:${S.part}:piano`);
  if (piano && renderNotation(stage, t, pianoPart(part))) return;
  if (part.kind !== 'drums' && !notationFailed.has(`${t.id}:${S.part}`) && localStorage.getItem('prismix.tabEngine') !== 'classic' && renderNotation(stage, t, part)) return;
  const drums = part.kind === 'drums';
  const pat = drums && drumPatterns(); // like the desktop: a repeated drum pattern is drawn once, with a bar countdown, and nothing scrolls
  const words = pat ? [] : tabWords(t);
  const lay = drums ? scoreLayout(part, st.key) : null; // drums are written on the same five-line staff as on the desktop
  const strings = part.tuning.length;
  const box = el('div', { className: `tab${S.tabChords && !drums ? ' with-chords' : ''}${drums ? ' drums' : ''}${pat ? ' pat' : ''}`, style: `--strings:${strings}` });
  const srcName = sourceName(tab, part), link = sourceOf(tab, part) === 'songsterr' || sourceOf(tab, part) === 'soundslice' ? part.url || tab.url : '';
  box.append(el('p', { className: 'tab-src' },
    `${part.name.split('|').at(-1).trim() || S.part} · tab from `,
    link ? el('a', { href: link, target: '_blank', rel: 'noopener', textContent: srcName }) : srcName,
    ' · original key',
    ...(syncedPart(part) ? [el('span', { className: 'sync-chip', textContent: '☁ synced', title: 'Shared through the band cloud' })] : [])));
  nodes.bars = [];
  nodes.tabWords = [];
  nodes.tabCells = [];
  let row = null, rowLane = null, rowStart = 0;
  const wa = words.length ? floorIndex(t.barT, words[0].t) : Infinity, wz = words.length ? floorIndex(t.barT, words.at(-1).t) : -1;
  const from = Math.max(0, Math.min(first - 1, wa)), to = Math.min(bars.length - 1, Math.max(last + 1, wz));
  let segs = null; const segOf = [], segCells = [];
  if (pat) {
    const shown = [];
    for (let j = from; j <= to; j++) { const tb = of.has(j) ? part.bars[of.get(j)] : null; shown.push({ n: tb ? tb.n : null, mark: tb?.mark }); }
    segs = segmentsOf(shown);
    segs.forEach((g, k) => { for (let i = g.first; i < g.first + g.len; i++) segOf[from + i] = k; });
    nodes.pat = { from, to, segs, segOf, rows: [], cells: [], shown: null };
    box.prepend(el('div', { className: 'tab-count', 'aria-live': 'off' }));
  }
  for (let j = from; j <= to; j++) {
    const sg = pat ? segOf[j] : -1, seg = pat ? segs[sg] : null;
    if (pat && j - from >= seg.first + seg.p) { // another round of a pattern already drawn: it lights the same bars
      nodes.bars[j] = segCells[sg][(j - from - seg.first) % seg.p];
      nodes.tabCells[j] = [t.barT[j], endT(j)];
      continue;
    }
    if (pat ? j - from === seg.first : !row || (j - from) % rows === 0) {
      rowLane = el('div', { className: 'tly' });
      row = el('div', { className: 'trow', style: `--cols:${pat ? Math.min(seg.p, rows) : rows}` });
      rowStart = j;
      box.append(row, rowLane);
      rowLane.hidden = !words.length;
      if (pat) nodes.pat.rows.push({ row, seg: sg });
    }
    const b0 = t.barT[j], b1 = endT(j);
    const tb = of.has(j) ? part.bars[of.get(j)] : null;
    const cell = el('div', { className: `bar tb${tb ? '' : ' blank'}` });
    cell.append(el('span', { className: 'n', textContent: String(j + (bars[0] > 0 ? 0 : 1)) }));
    if (tb?.mark) cell.append(el('span', { className: 'sec-tag', textContent: tb.mark }));
    const stf = el('div', { className: drums ? 'stf score' : 'stf', style: drums ? `height:calc(${lay.height} * var(--hs))` : '' });
    if (drums) paintScore(stf, tb ? of.get(j) : -1, lay);
    else {
      if (tb) {
        for (const [pos, , frets] of tb.n) for (const [s, f] of frets) {
          const n = el('span', { className: 'f', textContent: String(f) });
          n.style.left = `${pos * 100}%`;
          n.style.top = `calc(${s} * var(--row))`;
          stf.append(n);
        }
      }
      stf.append(el('span', { className: 'cursor' }));
    }
    if (S.tabChords && t.chords && !drums) {
      const lane = el('div', { className: 'tchs' });
      t.chords.forEach((c, i) => {
        if (c.b < bars[j] - 0.01 || c.b >= (bars[j + 1] ?? bars[j] + bpb) - 0.01) return;
        const pl = pill(c, i);
        pl.style.left = `${((c.b - bars[j]) / ((bars[j + 1] ?? bars[j] + bpb) - bars[j])) * 100}%`;
        lane.append(pl);
      });
      cell.append(lane);
    }
    cell.append(stf);
    row.append(cell);
    cell.dataset.t0 = String(b0);
    cell.dataset.t1 = String(b1);
    nodes.bars[j] = cell;
    nodes.tabCells[j] = [b0, b1];
    if (pat) { (segCells[sg] ??= [])[j - from - seg.first] = cell; nodes.pat.cells.push(cell); }
    const col = j - rowStart;
    for (const w of words) {
      if (w.t < b0 - 1e-6 || w.t >= b1) continue;
      const sp = el('span', { className: 'tw', textContent: w.txt });
      sp.dataset.at = String((col + (w.t - b0) / (b1 - b0)) / rows);
      rowLane.append(sp);
      nodes.tabWords.push({ el: sp, t: w.t, e: w.e });
    }
  }
  box.append(el('div', { className: 'pad' }));
  stage.append(box);
  nodes.tabWords.sort((a, b) => a.t - b.t);
  nodes.tabWordT = nodes.tabWords.map((w) => w.t);
}

// The same notation the desktop draws (alphaTab): a tab staff for guitar and bass, a standard staff for keys. False when it cannot, and the classic bars take over.
function renderNotation(stage, t, part) {
  const tab = t.tab, st = t.structure;
  const bars = st.bars;
  const diffs = bars.slice(1).map((b, i) => b - bars[i]).sort((a, b) => a - b);
  const bpb = diffs.length ? diffs[diffs.length >> 1] : 4;
  const barEnd = (j) => bars[j + 1] ?? bars[j] + bpb;
  const by = part.piano ? chordShift() : tabShift(); // a piano is read as it sounds: no capo
  const moved = transposeFrets(part, by);
  const label = (c) => (part.piano ? chordName(c, by, useFlats(st.key, by)) : cname(c));
  const hues = new Map();
  const tex = toAlphaTex(moved, {
    title: tab.title, artist: tab.artist, bpm: st.bpm, fifths: part.piano ? partFifths(moved, st.key, by) : null,
    chords: (i) => {
      if (!S.tabChords) return [];
      const j = tab.map[i];
      const named = j == null || !t.chords ? [] : t.chords.filter((c) => c.b >= bars[j] - 0.01 && c.b < barEnd(j) - 0.01)
        .map((c) => ({ name: label(c), f: (c.b - bars[j]) / (barEnd(j) - bars[j]), hue: hueOf(c) }));
      const shown = named.length ? named : (part.piano && by ? [] : part.bars[i]?.ch || []).map(([f, name]) => ({ name, f, hue: nameHue(name) }));
      for (const c of shown) if (c.hue != null) hues.set(c.name, c.hue);
      return shown.map(({ name, f }) => ({ name, f }));
    },
  });
  if (!tex) return false;
  const recEnds = t.barT.map((_, j) => t.beatSec(barEnd(j)));
  const { starts, ends } = timeline(tab.map, part.bars.length, t.barT, recEnds);
  const box = el('div', { className: 'tab notation' });
  box.append(el('p', { className: 'tab-src' }, `${part.name.split('|').at(-1).trim() || S.part} · tab from `, sourceName(tab, part), by ? ` · ${by > 0 ? '+' : '−'}${Math.abs(by)} semitones` : ' · original key'));
  const host = el('div', { className: 'at-host' });
  box.append(host, el('div', { className: 'pad' }));
  stage.append(box);
  const failed = () => { notationFailed.add(`${t.id}:${S.part}${part.piano ? ':piano' : ''}`); render(); };
  const api = createNotation(host, { onRendered: () => { last.tb = null; update(); }, onError: failed });
  try { api.load(tex, 0.8, hues); } catch { return false; }
  nodes.at = { api, host, starts, ends, tex };
  tabCols = Math.floor(stage.clientWidth);
  return true;
}
const notationFailed = new Set(); // parts alphaTab could not read this session: they are drawn as classic bars

function placeNotation(p) {
  const { api, host, starts, ends } = nodes.at;
  const j = floorIndex(starts, p);
  if (j < 0 || !api.ready()) return;
  const f = clamp((p - starts[j]) / Math.max(1e-6, ends[j] - starts[j]), 0, 1);
  const at = api.place(j, f);
  if (at && j !== last.tb) { last.tb = j; centreNode(host, at.y + at.h / 2); }
}
function centreNode(host, y) {
  if (Date.now() < scrollLock.until) return;
  const stage = $('stage');
  aim.top = Math.max(0, offsetIn(stage, host) + stage.scrollTop + y - stage.clientHeight * 0.3);
}

// Words are placed at their time; push right the ones that would overlap the previous word.
function fitTab() {
  if (S.view !== 'tab') return;
  last.bi = null; // lane heights change below: aim again
  document.querySelectorAll('.tly').forEach((lane) => {
    const w = lane.clientWidth;
    let edge = 0, level = 0;
    for (const sp of lane.children) {
      const sw = sp.offsetWidth;
      let x = Math.max(+sp.dataset.at * w, edge);
      if (x + sw > w && edge > 0) { level++; x = clamp(+sp.dataset.at * w, 0, Math.max(0, w - sw)); } // no room left on this line
      sp.style.left = `${x}px`;
      sp.style.top = `${level * 1.25}rem`;
      edge = x + sw + 4;
    }
    lane.style.height = `${(level + 1) * 1.25 + 0.1}rem`;
  });
}

// A bar is a row of chord slots sized by beats. A chord is labelled in the bar where it starts and only
// drawn as a tie where it carries on, so one chord is never written twice.
function renderChart(stage, t) {
  const st = t.structure;
  if (!st) { stage.append(el('p', { className: 'empty', textContent: 'No chords yet. Analyse the song on the host.' })); return; }
  const bars = st.bars;
  const first = bars[0] > 0 ? 0 : 1;
  const diffs = bars.slice(1).map((b, i) => b - bars[i]).sort((a, b) => a - b);
  const bpb = diffs.length ? diffs[diffs.length >> 1] : 4;
  const cs = t.chords;
  const endOf = (i) => (cs[i + 1] ? Math.min(cs[i].b + cs[i].d, cs[i + 1].b) : cs[i].b + cs[i].d);
  const secs = new Map();
  (t.lyrics?.lines || []).forEach((ln) => { if (ln.sec && t.lyrics.synced) secs.set(ln.t, ln.sec); });
  const secAt = (j) => { // a lyric section opening inside this bar
    for (const [tt, name] of secs) if (tt >= t.barT[j] - 0.3 && tt < (t.barT[j + 1] ?? Infinity) - 0.3) return name;
    return '';
  };
  const chart = el('div', { className: 'chart' });
  nodes.bars = [];
  bars.forEach((b0, j) => {
    const b1 = bars[j + 1] ?? b0 + bpb;
    const cell = el('div', { className: 'bar' }, el('span', { className: 'n', textContent: String(j + first) }));
    const tag = secAt(j);
    if (tag) cell.append(el('span', { className: 'sec-tag', textContent: tag }));
    cs.forEach((c, i) => {
      const s = Math.max(c.b, b0), e = Math.min(endOf(i), b1);
      if (e - s < 0.2) return;
      const slot = el('div', { className: 'seg-c' });
      slot.style.setProperty('--w', String(e - s));
      slot.style.setProperty('--h', hueOf(c));
      if (c.b >= b0 - 0.01) slot.append(pill(c, i)); else slot.append(el('span', { className: 'tie' }));
      cell.append(slot);
    });
    cell.dataset.t0 = String(t.beatSec(b0));
    cell.dataset.t1 = String(t.beatSec(b1));
    nodes.bars[j] = cell;
    chart.append(cell);
  });
  const grid = fgOn() && cs.length ? fingerGrid(t) : null;
  if (grid) stage.append(el('div', { className: 'fg-sec', textContent: 'Chords in this song' }), grid);
  stage.append(chart);
}

let frameAt = performance.now();
function tick(now = performance.now()) {
  requestAnimationFrame(tick);
  glide(Math.min((now - frameAt) / 1000, 0.1));
  frameAt = now;
  update();
}

const setSy = (sy, s) => {
  if (sy.s === s) return;
  sy.s = s;
  sy.el.classList.toggle('done', s === 1);
  sy.el.classList.toggle('cur', s === 2);
  // Every syllable of the lit line is painted by the same gradient, so none of them switches rendering
  // (plain colour <-> clipped text) at the moment it is sung, which is what flashed.
  if (s !== 2) { sy.p = s === 1 ? 100 : 0; sy.el.style.setProperty('--p', `${sy.p}%`); }
};
const QUICK = 0.18; // a syllable this short is not worth a sweep: the clipped-text fill flashes when it comes and goes within a few frames
function paintLine(node, p) {
  for (const sy of node.syl) {
    if (p >= sy.e || (p >= sy.t && sy.e - sy.t < QUICK)) setSy(sy, 1);
    else if (p >= sy.t) {
      setSy(sy, 2);
      const step = Math.min(100, Math.round(((p - sy.t) / Math.max(0.05, sy.e - sy.t)) * 500) / 5); // 0.2% steps: finer than a pixel
      if (sy.p !== step) { sy.p = step; sy.el.style.setProperty('--p', `${step}%`); }
    } else setSy(sy, 0);
  }
}
// Scrolling is eased by hand each frame: restarting a native smooth scroll on every line change stutters.
const aim = { top: null, v: 0 };
// Aim so the span node..end (end defaults to node) sits at `frac` of the stage height, or is top-aligned when taller.
function centre(node, frac, end = node) {
  if (Date.now() < scrollLock.until) return;
  const stage = $('stage');
  const top = offsetIn(stage, node) + stage.scrollTop;
  const h = offsetIn(stage, end) + end.offsetHeight - offsetIn(stage, node);
  const room = stage.clientHeight;
  aim.top = Math.max(0, h > room * 0.7 ? top - room * 0.12 : top + h / 2 - room * frac);
}
function glide(dt) {
  const stage = $('stage');
  if (aim.top == null) return;
  if (Date.now() < scrollLock.until) { aim.top = null; return; }
  const d = aim.top - stage.scrollTop;
  // Critically damped spring: starts and stops gently and never leaves a tail of one-pixel steps.
  const w = 6.5;
  const x = -d, e = Math.exp(-w * dt);
  const tmp = (aim.v + w * x) * dt;
  const nx = (x + tmp) * e;
  aim.v = (aim.v - w * tmp) * e;
  if (Math.abs(d) < 0.4 && Math.abs(aim.v) < 4) { stage.scrollTop = aim.top; aim.top = null; aim.v = 0; return; }
  stage.scrollTop = aim.top + nx;
}
// Tabs: keep the playing row together with its lyric lane in view.
function centreBar(j) {
  const cell = nodes.bars[j];
  const lane = S.view === 'tab' ? cell.parentElement?.nextElementSibling : null;
  centre(cell, 0.3, lane?.classList.contains('tly') && !lane.hidden ? lane : cell);
}
const LEAD = 0.25; // light a line slightly early: reading is faster than singing

function update() {
  if ($('app').hidden) return;
  const t = S.track;
  const p = pos();
  const dur = t?.meta.duration || 1;
  const pl = playing();
  if (last.pl !== pl) { $('play-i').setAttribute('href', pl ? '#i-pause' : '#i-play'); last.pl = pl; }
  if (!seekDrag && performance.now() > seekHold) { $('seek').value = String(Math.round((p / dur) * 1000)); $('seek').style.setProperty('--fill', `${(p / dur) * 100}%`); }
  const cur = fmt(p);
  if (last.cur !== cur) { $('t-cur').textContent = cur; last.cur = cur; }
  const tp = Math.round(tempo() * 100), sm = semis(), ck = chordKey();
  const st0 = t?.structure, bpm = st0?.bpm ? Math.round(st0.bpm * tp / 100) : 0, kn = st0?.key ? keyName(st0.key, sm) : '';
  const cl = chordLock(), tuneKey = `${tp}|${sm}|${bpm}|${kn}|${ck}|${cl}`;
  if (last.capo !== S.capo) {
    last.capo = S.capo;
    $('cp-out').textContent = S.capo ? `fret ${S.capo}` : 'off';
    $('cp-down').disabled = $('cp-reset').disabled = !S.capo;
    $('cp-up').disabled = S.capo >= 7;
  }
  if (last.tune !== tuneKey) {
    last.tune = tuneKey;
    $('tune-v').textContent = `${tp}% · ${sm > 0 ? '+' : ''}${sm}`;
    $('tune-v').classList.toggle('changed', tp !== 100 || sm !== 0);
    $('tune-l').textContent = bpm ? `${bpm} BPM · Key` : 'Tempo · Key';
    $('t-out').textContent = bpm ? `${tp}% · ${bpm} BPM` : `${tp}%`;
    const cs = cl ? sm : ck;
    $('c-out').textContent = `${cl ? 'follows key' : `${cs > 0 ? '+' : ''}${cs}`}${st0?.key ? ` · ${keyName(st0.key, cs)}` : ''}`;
    $('c-lock').setAttribute('aria-pressed', String(cl)); $('c-lock').title = cl ? 'Chords follow the key. Tap to unlock' : 'Chords set on their own. Tap to follow the key';
    for (const id of ['c-down', 'c-up', 'c-reset']) $(id).disabled = cl;
    $('k-out').textContent = `${sm > 0 ? '+' : ''}${sm}${kn ? ` · ${kn}` : ''}`;
  }
  const mv = Math.round(masterLevel() * 100);
  if (last.mv !== mv && document.activeElement !== $('m-range')) { last.mv = mv; $('m-range').value = String(mv); $('m-range').style.setProperty('--p', `${mv}%`); $('m-out').textContent = `${mv}%`; }
  if (!t) return;
  const st = t.structure;
  const bi = st ? floorIndex(t.barT, p) : -1;
  const ci = st ? floorIndex(t.chordT, p) : -1;
  const barNo = st && bi >= 0 ? bi + (st.bars[0] > 0 ? 0 : 1) : 0;
  const fk = `${ci}|${chordShift()}|${S.capo}|${fgKind()}|${S.simple}|${S.view}|${S.part}|${store.fgStrip}|${store.role}`;
  if (last.fk !== fk) { last.fk = fk; paintStrip(t, ci); }
  const wb = barNo > 0 ? String(barNo) : '–', wc = ci >= 0 && bi >= 0 ? cname(t.chords[ci]) : '';
  if (last.wb !== wb) { $('w-bar').textContent = wb; last.wb = wb; }
  if (last.wc !== wc) { $('w-chord').textContent = wc; last.wc = wc; }
  if (last.semis !== tabShift() && nodes.at) { render(); return; } // the notation is drawn in the key it is read in
  if (last.semis !== tabShift()) { relabel(); last.semis = tabShift(); last.wc = null; }

  if (S.view === 'lyrics' && nodes.lines) {
    const synced = !!t.lyrics?.synced;
    if (!synced) return;
    // clock corrections can nudge the position back a few ms; a small step back is jitter, not a seek
    const q = pl && last.q !== undefined && p < last.q && last.q - p < 0.25 ? last.q : p;
    last.q = q;
    const li = floorIndex(nodes.lineT, q + LEAD);
    const gi = nodes.gaps.findIndex((g) => q >= g.t0 && q < g.t1 - LEAD);
    const rest = gi >= 0 ? nodes.gaps[gi] : null;
    nodes.gaps.forEach((g) => g.el.classList.toggle('on', g === rest));
    if (rest) { // the last bar counts the beats (4 3 2 1, each number on its beat); before that, the seconds
      const end = rest.t1 - LEAD, bt = S.track.structure?.beats ? S.track.beatT ??= S.track.structure.beats.slice() : [];
      let lo = 0, hi = bt.length - 1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (bt[mid] <= q) lo = mid + 1; else hi = mid - 1; }
      let k = lo;
      while (k < bt.length && bt[k] <= end && k - lo < 5) k++;
      const n = k - lo, beat = n >= 1 && n <= 4;
      // the number only changes on a beat, like the metronome: seconds are read at the last beat that sounded
      const at = lo > 0 ? bt[lo - 1] : q;
      const text = beat ? String(n) : n === 0 && bt.length ? '' : String(Math.max(1, Math.ceil(end - at - 0.05)));
      const shown = `${gi}:${bt.length ? lo : text}`;
      if (rest.shown !== shown) {
        rest.shown = shown;
        rest.cnt.textContent = text;
        rest.cnt.classList.toggle('beat', beat);
        if (text) { rest.cnt.classList.remove('tick'); void rest.cnt.offsetWidth; rest.cnt.classList.add('tick'); }
      }
    }
    const key = rest ? `r${gi}` : li;
    if (key !== last.li) {
      nodes.lines.forEach((n, k) => {
        n.el.classList.toggle('on', !rest && k === li);
        n.el.classList.toggle('past', k < li || (!!rest && k === li));
        if (k !== li && k !== li - 1) n.syl.forEach((sy) => setSy(sy, k < li ? 1 : 0));
      });
      last.li = key;
      if (rest) centre(rest.el, 0.36); else if (li >= 0) centre(nodes.lines[li].el, 0.36); else aim.top = 0;
    }
    for (const k of [li - 1, li]) if (k >= 0) paintLine(nodes.lines[k], q);
    if (nodes.chords.length && last.ci !== ci) { nodes.chords.forEach((r) => r.el.classList.toggle('on', r.i === ci)); last.ci = ci; }
  } else if (S.view === 'tab' && nodes.at) {
    placeNotation(p);
  } else if ((S.view === 'chords' || S.view === 'tab') && nodes.bars) {
    if (bi !== last.bi) {
      if (nodes.pat) patternTo(bi);
      else nodes.bars.forEach((n, j) => { n.classList.toggle('now', j === bi); n.classList.toggle('past', j < bi); });
      last.bi = bi;
      if (!nodes.pat && bi >= 0 && nodes.bars[bi]) centreBar(bi);
    }
    if (last.ci !== ci) { nodes.chords.forEach((r) => r.el.classList.toggle('on', r.i === ci)); last.ci = ci; }
    if (S.view === 'tab' && bi >= 0 && nodes.tabCells[bi]) {
      const [b0, b1] = nodes.tabCells[bi];
      const x = Math.round(clamp((p - b0) / (b1 - b0), 0, 1) * 500) / 5;
      if (last.cx !== x || last.cb !== bi) { nodes.bars[bi].style.setProperty('--x', `${x}%`); last.cx = x; last.cb = bi; }
      const wi = floorIndex(nodes.tabWordT, p + 0.05);
      if (wi !== last.tw) {
        nodes.tabWords.forEach((w, k) => { w.el.classList.toggle('done', k < wi); w.el.classList.toggle('cur', k === wi); });
        last.tw = wi;
      }
    }
  }
}
['touchstart', 'wheel', 'pointerdown'].forEach((ev) => $('stage').addEventListener(ev, () => { scrollLock.until = Date.now() + 4000; }, { passive: true }));

// ── chord fingering: the chord now and the next ones stay in view; tap any chord or diagram for a big one, and pick another way (remembered for every song) ──
const choices = createChoices({
  read: () => store.fing || {},
  write: (m) => { store.fing = m; save(); },
  remote: hasServerPrefs,
  onChange: () => { if (fgChord) showFingering(fgChord); last.fk = null; },
});
const fgRole = () => store.role !== 'singer' && store.role !== 'drums'; // vocals and drums have no chord to finger
const fgOn = () => fgRole() && store.fgStrip !== false;
/** What the diagrams are drawn for: the part's own instrument (keys: piano, the rest: guitar), unless chosen in Settings. */
const fgKind = () => (store.fgKind === 'guitar' || store.fgKind === 'piano' ? store.fgKind : store.role === 'keys' ? 'piano' : 'guitar');
const pianoAlt = new Map(); // inversion picked per chord this session
const pianoKey = (c) => `${c.r}:${c.q}`;
/** The piano voicing of chord `ci` (or of a loose chord): a picked inversion, else the one led smoothly from the chord before. */
function pianoPick(c, ci) {
  const alt = pianoAlt.get(pianoKey(c)) || 0;
  if (alt > 0) return pianoVoicing(c, chordShift(), { inv: alt });
  const t = S.track;
  if (ci != null && t?.chords?.[ci]) {
    const key = `${chordShift()}|${S.simple}|${t.chords.length}`;
    if (t.pseq?.key !== key) t.pseq = { key, list: pianoSequence(t.chords, chordShift()) };
    return t.pseq.list[ci] ?? pianoVoicing(c, chordShift());
  }
  return pianoVoicing(c, chordShift());
}
/** One chord's fingering as an SVG at `width`, or null when it has no shape. */
function fingerSvg(c, ci, width) {
  if (fgKind() === 'piano') { const v = pianoPick(c, ci); const svg = v && pianoDiagram(v); if (svg) svg.setAttribute('width', String(width * 1.9)); return svg; }
  const v = voicing(c, shapeShift(), { open: TUNINGS.guitar, pick: choices.get(shapeChoiceKey(c, shapeShift())) });
  return v ? guitarDiagram(v, width) : null;
}
const fgCard = el('div', { className: 'fg-card', hidden: true, role: 'dialog', ariaLabel: 'Chord fingering' });
document.body.append(fgCard);
let fgChord = null, fgIndex = null;
function hideFingering() { fgChord = null; fgCard.hidden = true; }
function showFingering(c, ci = null) {
  if (!fgRole()) { hideFingering(); return; }
  if (ci != null) fgIndex = ci;
  const piano = fgKind() === 'piano';
  const svg = fingerSvg(c, fgIndex, piano ? 150 : 112);
  if (!svg) { hideFingering(); return; }
  fgChord = c;
  const more = piano ? pianoInversions(c, chordShift()).length > 1 : true;
  const other = el('button', { className: 'primary', type: 'button', textContent: piano ? 'Other inversion' : 'Other fingering' });
  other.onclick = piano
    ? () => { pianoAlt.set(pianoKey(c), ((pianoAlt.get(pianoKey(c)) || 0) + 1) % pianoInversions(c, chordShift()).length); last.fk = null; showFingering(c); }
    : () => pickFingering({ chord: c, label: cname(c), semitones: shapeShift(), open: TUNINGS.guitar, choices, onChange: () => showFingering(c) });
  const close = el('button', { type: 'button', textContent: 'Close' });
  close.onclick = hideFingering;
  const pic = el('button', { type: 'button', className: 'fg-big', ariaLabel: piano ? 'Show another inversion' : 'Choose another fingering' }, svg);
  if (more) pic.onclick = other.onclick;
  pic.style.cssText = 'background:none;min-height:0;padding:0;border-radius:8px';
  const b = el('b', { textContent: cname(c) });
  b.className = 'chord';
  b.style.setProperty('--h', hueOf(c));
  fgCard.replaceChildren(b, pic, el('div', { className: 'row' }, ...(more ? [other] : []), close));
  fgCard.hidden = false;
}

// The strip in the dock: the chord playing now, large, and the next three, smaller, each with the beats to go.
const FG_NEXT = 3;
function paintStrip(t, ci) {
  const box = $('fg-strip');
  const on = fgOn() && !!t?.chords?.length && !(S.view === 'tab' && t.tab?.tracks[S.part]?.kind === 'drums');
  box.hidden = !on;
  if (!on) return;
  const cs = t.chords, piano = fgKind() === 'piano';
  const items = [];
  for (let i = Math.max(0, ci); i < cs.length && items.length < 1 + FG_NEXT; i++) {
    if (items.length && cname(cs[i]) === cname(cs[i - 1])) continue;
    const svg = fingerSvg(cs[i], i, items.length ? (piano ? 48 : 42) : (piano ? 80 : 66));
    if (!svg) continue;
    const b = el('button', { type: 'button', className: `fg-i${items.length ? ' next' : ' now'}`, ariaLabel: `${cname(cs[i])} fingering` }, svg);
    const name = el('span', { className: 'chord', textContent: cname(cs[i]) });
    name.style.setProperty('--h', hueOf(cs[i]));
    b.append(name);
    b.onclick = () => showFingering(cs[i], i);
    items.push(b);
  }
  box.classList.toggle('piano', piano);
  box.replaceChildren(...items);
}
/** Every chord of the song as a diagram, most played first, at the top of the Chords tab. */
function fingerGrid(t) {
  const tally = new Map();
  t.chords.forEach((c, i) => { const k = pianoKey(c); (tally.get(k) || tally.set(k, { c, i, n: 0 }).get(k)).n++; });
  const grid = el('div', { className: `fg-grid${fgKind() === 'piano' ? ' piano' : ''}` });
  for (const { c, i } of [...tally.values()].sort((a, b) => b.n - a.n)) {
    const svg = fingerSvg(c, fgKind() === 'piano' ? null : i, fgKind() === 'piano' ? 120 : 56);
    if (!svg) continue;
    const name = el('span', { className: 'chord', textContent: cname(c) });
    name.style.setProperty('--h', hueOf(c));
    grid.append(el('button', { type: 'button', className: 'fg-i', onclick: () => showFingering(c, null), ariaLabel: `${cname(c)} fingering` }, svg, name));
  }
  return grid.childElementCount ? grid : null;
}
// capture phase: a chord tap shows its fingering instead of jumping to that line
$('stage').addEventListener('click', (e) => {
  const n = e.target.closest?.('.chord');
  const hit = n && nodes.chords?.find((r) => r.el === n);
  if (!hit) return;
  e.stopPropagation();
  showFingering(hit.c, hit.i);
}, true);
document.addEventListener('pointerdown', (e) => { if (fgChord && !fgCard.contains(e.target) && !e.target.closest?.('.fg-pick, .chord')) hideFingering(); }, true);
$('fg-on').checked = store.fgStrip !== false;
$('fg-on').onchange = (e) => { store.fgStrip = e.target.checked; save(); last.fk = null; update(); };
const paintFgKind = () => document.querySelectorAll('#fg-kind button').forEach((b) => b.setAttribute('aria-checked', String((store.fgKind || 'auto') === b.dataset.k)));
$('fg-kind').onclick = (e) => { const v = e.target.dataset?.k; if (v) { store.fgKind = v === 'auto' ? undefined : v; save(); paintFgKind(); last.fk = null; if (S.view === 'chords') render(); else update(); } };
paintFgKind();

// Tap a lyric line or a bar to jump there, as on the desktop (follow modes ask the host).
$('stage').addEventListener('click', (e) => {
  if (!S.track) return;
  const row = e.target.closest('.ln'), bar = e.target.closest('.bar');
  let at = null;
  if (row && nodes.lines) at = nodes.lines.find((n) => n.el === row)?.t;
  else if (nodes.at && e.target.closest('.at-host')) {
    const r = nodes.at.host.getBoundingClientRect(), i = nodes.at.api.barAt(e.clientX - r.left, e.clientY - r.top);
    if (i >= 0) at = nodes.at.starts[i];
  }
  else if (bar && nodes.bars) { const j = nodes.pat ? patternBar(bar) : nodes.bars.indexOf(bar); if (j >= 0) at = S.track.barT[j]; }
  if (at == null || !Number.isFinite(at)) return;
  act.seek(Math.max(0, at - 0.05));
  if (S.mode === 'solo' && !S.local?.playing) metro.play();
});

// ── controls ──
// In follow modes a control asks the host; solo drives the local player.
// the Android shell hands the phone's volume buttons over as master-volume steps; the popover pops open to show the level
let volFlash = 0;
window.prismixVolumeKey = (dir) => {
  if (touchLocked()) return;
  act.master(Math.min(1, Math.max(0, Math.round((masterLevel() + dir * 0.06) * 100) / 100)));
  $('mvol').classList.add('show');
  clearTimeout(volFlash);
  volFlash = setTimeout(() => $('mvol').classList.remove('show'), 1600);
};
droid?.volumeKeys?.(true);

const act = {
  toggle: () => (S.mode === 'solo' ? metro.toggle() : send(playing() ? 'pause' : 'play')),
  seek: (s) => {
    if (S.locked && S.mode !== 'solo') return;
    s = clamp(s, 0, S.track?.meta.duration ?? s);
    scrollLock.until = 0;
    if (S.mode === 'solo') S.local?.seek(s); else { if (S.host) { S.host = { ...S.host, pos: s, s: serverNow() }; clock.at = 0; } send('seek', s); }
  },
  tempo: (v) => {
    v = clamp(Math.round(v * 20) / 20, 0.5, 1.5);
    if (S.mode === 'solo') { S.solo.tempo = v; S.local?.setTempo(v); } else send('tempo', v);
  },
  chord: (v) => {
    v = clamp(Math.round(v), -12, 12);
    if (S.mode === 'solo') { S.solo.chord = v; relabel(); last.semis = null; } else send('chordkey', v);
  },
  chordLock: (on) => {
    if (S.mode === 'solo') { if (!on) S.solo.chord = S.solo.semitones; S.solo.lock = on; relabel(); last.semis = null; last.tune = null; } else send('chordlock', on);
  },
  capo: (v) => {
    S.capo = clamp(Math.round(v), 0, 7);
    const id = S.track?.id;
    if (id) { store.capos = { ...store.capos, [id]: S.capo || undefined }; save(); }
    relabel(); last.semis = null;
  },
  master: (v) => {
    v = clamp(v, 0, 1);
    if (S.mode === 'follow') send('master', v); else { store.master = v; save(); S.local?.setMaster(v); }
  },
  key: (v) => {
    if (S.mode === 'solo') { S.solo.semitones = v; S.local?.setSemitones(v); } else send('pitch', v);
  },
};
const throttle = (fn, ms) => { let t = 0; return (...a) => { const n = performance.now(); if (n - t >= ms) { t = n; fn(...a); } }; };
// ── metronome ──
// In "Room only" it is the host's: its state arrives with the host's and a change is a command. In "Hear here" and "Solo" it is a click on this
// phone's own player, locked to the stems it plays.
const metro = createMetronome({ $, ui: false, onChange: () => paintMetro(), onBeat: (strong) => { const b = $('tune'); b.classList.remove('tick', 'tick-strong'); void b.offsetWidth; b.classList.add(strong ? 'tick-strong' : 'tick'); } });
const metroHere = () => S.mode !== 'follow';
const metroState = () => (metroHere() ? (S.local ? metro.state() : null) : S.host?.metro ?? null);
let metroHold = 0; // while a finger is on the volume, the host's older value must not pull the thumb back
function paintMetro() {
  const m = metroState(), ready = !!m?.ready;
  for (const id of ['metro-on', 'metro-countin', 'metro-vol', 'metro-sound', 'metro-accent', 'metro-sub']) $(id).disabled = !m;
  $('metro-on').checked = !!m?.on;
  $('metro-countin').checked = !!m?.countIn;
  if (m && performance.now() > metroHold) {
    const v = Math.round(m.vol * 100);
    $('metro-vol').value = String(v); $('metro-vol').style.setProperty('--fill', `${v}%`); $('metro-out').textContent = `${v}%`;
  }
  if (m) { $('metro-sound').value = m.sound; $('metro-accent').checked = m.accent; $('metro-sub').checked = m.sub; }
  $('metro-note').textContent = metroHere()
    ? (S.local ? (ready ? 'Clicks on this phone, on the beats of the song it plays, at any tempo or key.' : 'This song has not been analysed, so there are no beats to click on.') : 'Still loading the sound for this phone.')
    : (m ? 'Clicks from the host\'s speakers, on the beats of the song. Hear here or Solo puts it on this phone instead.' : (S.hostOnline ? 'The host needs a newer Prismix to share its metronome.' : 'Waiting for the host.'));
}
const metroAct = (patch) => {
  if (metroHere()) { metro.set(patch); return; }
  if (S.locked || !S.host?.metro) return;
  S.host = { ...S.host, metro: { ...S.host.metro, ...patch } };
  send('metro', patch);
  paintMetro();
};
$('metro-countin').onchange = (e) => metroAct({ countIn: e.target.checked });
$('metro-on').onchange = (e) => metroAct({ on: e.target.checked });
const sendMetroVol = throttle((v) => metroAct({ vol: v }), 80);
$('metro-vol').oninput = (e) => { metroHold = performance.now() + 900; e.target.style.setProperty('--fill', `${e.target.value}%`); $('metro-out').textContent = `${e.target.value}%`; sendMetroVol(e.target.value / 100); };
$('metro-vol').onchange = (e) => { metroHold = performance.now() + 900; metroAct({ vol: e.target.value / 100 }); };
$('metro-sound').onchange = (e) => metroAct({ sound: e.target.value });
$('metro-accent').onchange = (e) => metroAct({ accent: e.target.checked });
$('metro-sub').onchange = (e) => metroAct({ sub: e.target.checked });
paintMetro();

$('play').onclick = () => act.toggle();
$('t-down').onclick = () => act.tempo(tempo() - 0.05);
$('t-up').onclick = () => act.tempo(tempo() + 0.05);
$('t-reset').onclick = () => act.tempo(1);
$('k-down').onclick = () => act.key(semis() - 1);
$('k-up').onclick = () => act.key(semis() + 1);
$('c-reset').onclick = () => act.chord(0);
$('m-range').oninput = throttle((e) => { e.target.style.setProperty('--p', `${e.target.value}%`); $('m-out').textContent = `${e.target.value}%`; act.master(e.target.value / 100); }, 60);
$('m-range').onchange = (e) => act.master(e.target.value / 100);
$('c-lock').onclick = () => act.chordLock(!chordLock());
$('cp-down').onclick = () => act.capo(S.capo - 1);
$('cp-up').onclick = () => act.capo(S.capo + 1);
$('cp-reset').onclick = () => act.capo(0);
$('c-down').onclick = () => act.chord(chordKey() - 1);
$('c-up').onclick = () => act.chord(chordKey() + 1);
$('k-reset').onclick = () => act.key(0);
// The bar follows the finger while it is down and seeks once on release; touch WebViews do not focus a range input,
// so a drag flag (not activeElement) keeps the ticker from pulling the thumb back.
const seekStart = () => { seekDrag = true; };
const seekEnd = () => { if (!seekDrag) return; seekDrag = false; seekHold = performance.now() + 1200; };
$('seek').addEventListener('pointerdown', seekStart);
$('seek').addEventListener('touchstart', seekStart, { passive: true });
['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach((ev) => $('seek').addEventListener(ev, seekEnd));
$('seek').oninput = (e) => { $('t-cur').textContent = fmt((e.target.value / 1000) * (S.track?.meta.duration || 0)); e.target.style.setProperty('--fill', `${e.target.value / 10}%`); };
$('seek').onchange = (e) => { seekDrag = false; seekHold = performance.now() + 1200; act.seek((e.target.value / 1000) * (S.track?.meta.duration || 0)); };
$('tabs').onclick = (e) => {
  const v = e.target.dataset?.view;
  if (!v) return;
  S.view = store.view = v;
  save();
  render();
};
$('simple').checked = S.simple;
$('simple').onchange = (e) => {
  S.simple = store.simple = e.target.checked;
  save();
  if (S.track?.structure) { buildChords(S.track); render(); }
};
$('with-chords').onchange = (e) => {
  if (S.view === 'tab') S.tabChords = store.tabChords = e.target.checked; else S.withChords = store.chords = e.target.checked;
  save();
  render();
};
$('tab-capo').checked = !!store.tabCapo;
$('tab-capo').onchange = (e) => { store.tabCapo = e.target.checked; save(); last.semis = null; };
$('tab-part').onclick = (e) => {
  const k = e.target.closest?.('button')?.dataset.kind, tab = S.track?.tab;
  if (!k || !tab || tab.tracks[S.part]?.kind === k) return;
  const last = store['part:' + k];
  pickPart(tab.tracks[last]?.kind === k ? last : firstOf(tab, k));
};
$('tab-variant').onclick = (e) => pickPart(e.target.dataset?.part);
function pickPart(v) {
  if (!v || v === S.part) return;
  store['part:' + S.track.tab.tracks[v].kind] = v;
  S.part = store.part = v;
  save();
  chrome();
  render();
}
let tabCols = 0;
addEventListener('resize', () => { // a rotated phone fits a different number of bars per row
  if (S.view !== 'tab') return;
  if (nodes.at) { if (Math.abs($('stage').clientWidth - tabCols) > 40) render(); return; }
  const c = tabRows($('stage'), S.track?.tab?.tracks[S.part]?.kind === 'drums');
  if (c !== tabCols) { tabCols = c; render(); }
});

// ── sheet ──
const sheet = $('sheet');
const songs = $('songs');
let library = [];
// Platform: the iOS shell sets data-platform itself; a browser on an iPad is told apart by iPadOS posing as a Mac with a touch screen.
const root = document.documentElement;
const ipadLike = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
root.dataset.platform ||= ipadLike ? 'ipad' : /iPhone|iPod/.test(navigator.userAgent) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'web';
// A wide, tall touch screen (iPad, Android tablet, unfolded foldable) keeps the song list beside the player instead of in a sheet.
const wide = matchMedia(root.dataset.platform === 'android'
  ? '(min-width: 600px) and (min-height: 600px)'
  : '(min-width: 900px) and (min-height: 600px) and (pointer: coarse)');
const isSplit = () => wide.matches;
const openSongs = () => { if (isSplit()) songs.show(); else songs.showModal(); $('song-q').value = ''; loadLibrary(); loadPlaylists(); };
const layout = () => {
  root.classList.toggle('split', wide.matches);
  if (wide.matches) {
    if (songs.open && songs.matches(':modal')) songs.close();
    if (!songs.open && !$('app').hidden) openSongs();
  } else if (songs.open && !songs.matches(':modal')) songs.close();
};
wide.addEventListener('change', layout);
$('songs-btn').onclick = openSongs;
$('who')?.addEventListener('click', openSongs);
$('songs-close').onclick = () => songs.close();
songs.addEventListener('click', (e) => { if (!isSplit() && e.target === songs) songs.close(); });
$('song-q').oninput = () => paintLibrary();
const SORT_KEY = 'prismix.songSort';
let songSort = localStorage.getItem(SORT_KEY) === 'added' ? 'added' : 'alpha';
$('song-sort').value = songSort;
$('song-sort').onchange = (e) => { songSort = e.target.value; localStorage.setItem(SORT_KEY, songSort); paintLibrary(); paintPlaylists(); };
/** Library in the picked order: alphabetical by title (default) or newest first. */
const sortedLibrary = () => [...library].sort(songSort === 'added'
  ? (a, b) => (b.added || 0) - (a.added || 0)
  : (a, b) => (a.title || a.id).localeCompare(b.title || b.id, undefined, { sensitivity: 'base', numeric: true }));
// ── press feedback: a ripple and a short tick on every tap ──
let toastTimer;
function notice(text) {
  let t = $('toast');
  if (!t) { t = el('div', { id: 'toast', role: 'status' }); t.popover = 'manual'; document.body.append(t); } // the top layer, above open sheets
  t.textContent = text;
  try { if (!t.matches(':popover-open')) t.showPopover(); } catch { /* no popover support: stays behind sheets */ }
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove('on'); try { t.hidePopover(); } catch { /* not shown */ } }, 2600);
}
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest?.('button, [role=tab], [role=radio], .lib li, .pls li, .pls button');
  if (!b || b.disabled) return;
  if (droid?.tap) droid.tap(); else navigator.vibrate?.(8);
  const r = b.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * 1.6;
  const dot = el('span', { className: 'rip' });
  Object.assign(dot.style, { width: `${size}px`, height: `${size}px`, left: `${e.clientX - r.left - size / 2}px`, top: `${e.clientY - r.top - size / 2}px` });
  b.append(dot);
  dot.addEventListener('animationend', () => dot.remove());
}, { passive: true });

// one glyph per stem, the same set the join screen uses for parts
const STEM_ICON = { vocals: 'singer', drums: 'drums', bass: 'bass', guitar: 'guitar', piano: 'keys' };
function stemIcon(n) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'sico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${STEM_ICON[n] || (n.startsWith('vocals_') ? 'singer' : 'other')}`);
  svg.append(use);
  return svg;
}
// ── stem volumes (on the host in "Follow"; on this phone in "Hear here" and "Solo") ──
const mixer = $('mixer');
const mix = store.mix || {};
const mixOf = (n) => mix[n] || (mix[n] = { v: 1, m: n === 'vocals' || n.startsWith('vocals_'), s: false });
// Names to silence on this phone: everything but the soloed stems, else the muted ones.
function mixMuted() {
  const names = (S.track?.meta.stems || []).map((x) => x.name);
  const solos = names.filter((n) => mix[n]?.s);
  return solos.length ? names.filter((n) => !solos.includes(n)) : names.filter((n) => mixOf(n).m);
}
function applyMix() {
  const p = S.local;
  if (!p) return;
  for (const s of p.stems) p.setVolume(s.name, mixOf(s.name).v);
  if (S.mode === 'solo') p.setMuteSet(mixMuted());
}
// "Follow" has no sound on the phone, so the mixer drives the host's stems (the room hears it); the other modes
// shape this phone's own sound.
const mixRemote = () => S.mode === 'follow';
const isVoiceStem = (n) => n === 'vocals' || n.startsWith('vocals_');
/** The quick mixes for these stems: the same ones the computer offers, with a pair for each singer of a duet. */
function quickMixes(names) {
  const out = [{ label: 'All', mute: [] }];
  const voices = names.filter(isVoiceStem);
  if (voices.length) out.push({ label: 'No vocals', mute: voices }, { label: 'Vocals only', mute: names.filter((n) => !isVoiceStem(n)) });
  if (names.includes('vocals_lead')) out.push({ label: 'No lead vocal', mute: ['vocals_lead'] }, { label: 'Lead only', mute: names.filter((n) => n !== 'vocals_lead') });
  for (const n of names.filter((x) => /^vocals_(male|female|low|high)$/.test(x))) {
    const who = n.slice(7);
    out.push({ label: `No ${who} voice`, mute: [n] }, { label: `${who[0].toUpperCase()}${who.slice(1)} voice only`, mute: names.filter((m) => m !== n) });
  }
  for (const n of ['drums', 'bass']) if (names.includes(n)) out.push({ label: `No ${n}`, mute: [n] });
  return out;
}
function paintMixer() {
  const names = (S.track?.meta.stems || []).map((s) => s.name);
  const remote = mixRemote();
  const stateOf = (n) => (remote ? { m: !!S.host?.muted?.includes(n), s: !!S.host?.solo?.includes(n) } : mixOf(n));
  $('mix-presets').replaceChildren(...quickMixes(names).map((q) => {
    const on = names.every((n) => !stateOf(n).s) && names.every((n) => stateOf(n).m === q.mute.includes(n));
    const b = el('button', { type: 'button', className: 'chip', textContent: q.label });
    b.ariaPressed = String(on);
    b.onclick = () => {
      for (const n of names) {
        const mute = q.mute.includes(n);
        if (remote) { send('solo', { name: n, on: false }); send('mute', { name: n, on: mute }); } else { mixOf(n).s = false; mixOf(n).m = mute; }
      }
      if (remote) { setTimeout(paintMixer, 300); return; }
      store.mix = mix; save(); applyMix(); syncLocal(false); paintMixer();
    };
    return b;
  }));
  $('mix-note').textContent = !names.length ? 'No song yet.' : remote ? 'M mutes, S solos. Changes apply to the host, so everyone hears them.' : 'M mutes, S solos. Changes apply to the sound on this phone only.';
  $('mix-list').replaceChildren(...names.map((n) => {
    const m = remote ? { v: S.host?.volumes?.[n] ?? 1, m: !!S.host?.muted?.includes(n), s: !!S.host?.solo?.includes(n) } : mixOf(n);
    const out = el('output', { textContent: `${Math.round(m.v * 100)}%` });
    const range = el('input', { type: 'range', min: 0, max: 200, step: 1, value: Math.round(m.v * 100), ariaLabel: `${n} volume` });
    const tog = (kind, txt, label) => el('button', { type: 'button', className: 'tog', textContent: txt, ariaLabel: label });
    const bm = tog('mute', 'M', `Mute ${n}`), bs = tog('solo', 'S', `Solo ${n}`);
    bm.dataset.kind = 'mute'; bs.dataset.kind = 'solo';
    const row = el('div', { className: 'mrow' }, el('b', {}, stemIcon(n), (/^rec_/.test(n) ? `${n.replace(/^rec_/, '').replace(/_[0-9a-f]{4}$/, '').replace(/_/g, ' ')} (rec)` : n).replace(/^./, (c) => c.toUpperCase()).replace('_', ' ')), el('span', { className: 'btns' }, bm, bs), range, out);
    const paint = () => {
      bm.ariaPressed = String(m.m); bs.ariaPressed = String(m.s);
      bm.ariaLabel = `${m.m ? 'Unmute' : 'Mute'} ${n}`; bm.title = bm.ariaLabel;
      bs.ariaLabel = `${m.s ? 'Unsolo' : 'Solo'} ${n}`; bs.title = bs.ariaLabel;
      row.classList.toggle('off', m.m && !m.s);
    };
    paint();
    const setVol = throttle((v) => send('volume', { name: n, v }), 30);
    range.oninput = () => {
      m.v = range.value / 100; out.textContent = `${range.value}%`;
      if (remote) { setVol(m.v); return; }
      S.local?.setVolume(n, m.v);
    };
    range.onchange = () => {
      if (remote) { send('volume', { name: n, v: range.value / 100 }); return; }
      store.mix = mix; save();
    };
    const flip = (key, msg) => () => {
      m[key] = !m[key]; paint();
      if (remote) { send(msg, { name: n, on: m[key] }); return; }
      store.mix = mix; save(); applyMix(); syncLocal(false);
    };
    bm.onclick = flip('m', 'mute');
    bs.onclick = flip('s', 'solo');
    return row;
  }));
}
$('mix-btn').onclick = () => { paintMixer(); mixer.showModal(); };
$('mixer-close').onclick = () => mixer.close();
mixer.addEventListener('click', (e) => { if (e.target === mixer) mixer.close(); });
$('mix-reset').onclick = () => {
  if (mixRemote()) { for (const s of S.track?.meta.stems || []) { send('volume', { name: s.name, v: 1 }); send('mute', { name: s.name, on: false }); send('solo', { name: s.name, on: false }); } setTimeout(paintMixer, 300); return; }
  for (const k of Object.keys(mix)) delete mix[k]; store.mix = mix; save(); applyMix(); syncLocal(false); paintMixer(); };

// ── save to this phone (Android app only) ──
if (droid?.download) {
  $('save-group').hidden = false;
  const abs = (p) => new URL(withPin(p), location.href).href;
  const need = () => { if (!S.track) { notice('Pick a song first.'); return null; } return S.track; };
  const folder = (t) => t.meta.title || t.id;
  $('save-orig').onclick = () => { const t = need(); if (!t) return; droid.download(abs(`/api/dl/${t.id}/original.m4a`), folder(t)); notice('Saving the original…'); };
  $('save-stems').onclick = () => {
    const t = need();
    if (!t) return;
    for (const s of t.meta.stems) droid.download(abs(`/api/dl/${t.id}/${t.model}/${encodeURIComponent(s.name)}.m4a`), folder(t));
    notice(`Saving ${t.meta.stems.length} stems…`);
  };
}

// What the phone app still needs allowed (microphone, camera, notifications, background playback), asked for one row per button.
// The state comes from the app each time, so what is already allowed never shows; with nothing left the bar and the card are gone.
function paintSetup() {
  let todo = [];
  try { todo = JSON.parse(droid?.permState?.() || '[]').filter((p) => !p.granted); } catch { todo = []; }
  $('setup').hidden = $('setup-bar').hidden = !todo.length;
  $('setup-all').hidden = todo.length < 2;
  $('setup-rows').replaceChildren(...todo.map((p) => {
    const b = el('button', { className: 'btn', type: 'button', textContent: 'Allow' });
    b.onclick = () => droid.permGrant(p.id);
    return el('div', { className: 'setup-row' }, el('b', { textContent: p.label }), el('small', { textContent: p.why }), b);
  }));
}
window.prismixPerms = paintSetup;
$('setup-all').onclick = () => droid.permAll();
$('setup-bar').onclick = () => { openSheet(); $('setup').scrollIntoView({ block: 'start' }); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) paintSetup(); });
paintSetup();

const openSheet = () => { paintSetup(); sheet.showModal(); showHostName(); modeUi(); $('me').textContent = `${store.name || 'You'} · ${ROLES[store.role] || ''}`; };
$('more').onclick = openSheet;
$('where').onclick = openSheet;
createTuner({ opener: $('tuner-open') });
$('tune').onclick = () => { paintMixer(); mixer.showModal(); };
$('sheet-close').onclick = () => sheet.close();
// The Android back button/gesture asks the page first: an open sheet (Songs, Playback, Controls) closes before anything else.
window.__back = () => {
  if (touchLocked()) return true;
  const open = [...document.querySelectorAll('dialog[open]')].filter((d) => d !== songs || !isSplit()).pop();
  if (!open) return false;
  open.close();
  return true;
};
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
$('lat').value = String(S.lat);
$('lat-out').textContent = `${S.lat} ms`;
$('lat').oninput = (e) => { S.lat = +e.target.value; $('lat-out').textContent = `${S.lat} ms`; store.lat = S.lat; save(); syncLocal(true); };
$('resync').onclick = () => { pings(); syncLocal(true); };
const stepFs = (d) => { store.fs = clamp(Math.round(((store.fs || 1) + d * 0.1) * 10) / 10, 0.8, 1.6); save(); applyLook(); fit(); };
$('fs-down').onclick = () => stepFs(-1);
$('fs-up').onclick = () => stepFs(1);
onScaleWheel(stepFs);
$('theme-seg').onclick = (e) => { const v = e.target.dataset?.theme; if (v) { store.theme = v; save(); applyLook(); } };
const paintAccidentals = () => document.querySelectorAll('#acc-seg button').forEach((b) => b.setAttribute('aria-checked', String(getAccidentals() === b.dataset.acc)));
$('acc-seg').onclick = (e) => { const v = e.target.dataset?.acc; if (v) { setAccidentals(v); paintAccidentals(); last.tune = null; relabel(); } };
paintAccidentals();
$('mode-seg').onclick = (e) => { const v = e.target.dataset?.mode; if (v) setMode(v); };
$('change-me').onclick = () => { sheet.close(); showJoin(); };
if (droid?.switchHost) { $('host-row').hidden = false; $('switch-host').onclick = () => droid.switchHost(); }
// The desktop app opens this page for a host it has joined: leaving goes back to its own library.
let joined = false;
if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname) && !OFFLINE) {
  rawFetch('/api/client').then((r) => r.json()).then((c) => {
    if (!c.connected) return;
    joined = true;
    $('host-row').hidden = false;
    $('host-row').querySelector('span').textContent = 'Joined host';
    $('switch-host').textContent = 'Leave';
    $('switch-host').onclick = async () => { await rawFetch('/api/client/disconnect', { method: 'POST' }); location.href = '/'; };
  }).catch(() => { /* a plain browser tab on this computer */ });
}

/** The cloud's own name and logo: the app answers /remote/hello for it, so "TigerKiss cloud" rather than a generic title. */
async function paintBand() {
  try {
    const h = await (await rawFetch('/remote/hello')).json();
    cloudName = h.name;
    $('title').textContent = cloudName;
    setLink('ok', cloudName);
    if (h.logo) { $('logo').src = `/${h.logo}`; $('logo').hidden = false; }
  } catch { /* the generic name stays */ }
}

async function showHostName() {
  $('host-name').textContent = location.hostname;
  try {
    const h = await (await rawFetch('/remote/hello')).json();
    $('host-name').textContent = joined ? h.name : `${h.name} · ${location.hostname}`;
  } catch { /* the address alone will do */ }
}

async function loadLibrary() {
  try {
    library = await getJson('/api/library');
    if (OFFLINE && !library.length) paintEmptyOffline(); else paintLibrary();
  } catch { $('lib').textContent = 'Could not load the library.'; }
}

// ── playlists: the host keeps them; the phone reads them and switches songs inside one ──
let lists = [];
let plView = null; // id of the playlist whose tracks are showing in the Songs sheet
let plTab = 'lists';
const withPin = (u) => (store.pin ? `${u}?k=${encodeURIComponent(store.pin)}` : u);
/** Cover <img>: placeholder, fade-in, one retry, then the YouTube thumbnail (see cover.js). `eager` for what is on the first screen. */
const coverImg = (id, eager = false) => paintCover(el('img', { className: 'cover', alt: '' }), id, { eager, local: withPin(`/media/${id}/thumb.jpg`) });

// With no host (offline or band cloud) the playlists live on the phone itself; same shapes and routes as the host's API.
const PL_KEY = 'prismix.playlists';
const plRaw = () => { try { return JSON.parse(localStorage.getItem(PL_KEY)) || []; } catch { return []; } }; // with deletion markers
const plLocal = () => plRaw().filter((p) => !p.deleted);
const PL_TTL = 90 * 86400; // a deletion is remembered this long so it reaches every device (same rule as playlists.py)
/** Union of two copies: the playlist (or deletion) changed last wins. Mirrors playlists.merge on the host. */
function plMerge(a, b) {
  const best = new Map();
  for (const p of [...a, ...b]) {
    if (!p || !/^[0-9a-f]{10}$/.test(String(p.id))) continue;
    const updated = Number(p.updated) || 0;
    const cur = best.get(p.id);
    if (cur && cur.updated >= updated) continue;
    best.set(p.id, p.deleted ? { id: p.id, updated, deleted: true }
      : { id: p.id, updated, name: String(p.name || 'Playlist').trim().slice(0, 80) || 'Playlist', source: String(p.source || '').slice(0, 400),
        cover: /^(https:\/\/\S{4,500}|data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/.test(p.cover || '') && p.cover.length <= 220000 ? p.cover : '',
        items: [...new Map((p.items || []).filter((i) => i && /^[\w-]{11}$/.test(i.id)).map((i) => [i.id, { id: i.id, title: String(i.title || '').slice(0, 200), channel: String(i.channel || '').slice(0, 120), duration: Number(i.duration) || 0 }])).values()].slice(0, 500) });
  }
  const now = Date.now() / 1000;
  return [...best.values()].filter((p) => !p.deleted || now - p.updated < PL_TTL).sort((x, y) => x.updated - y.updated || (x.id < y.id ? -1 : 1));
}
// The band cloud keeps the playlists too, so every device sees the same ones: pull, merge, push (a concurrent writer is merged on the next round).
const plPuts = new Map();
let plPutSeq = 0;
window.__plPut = (id, status) => { plPuts.get(id)?.(status); plPuts.delete(id); };
const plPut = (list, rev) => new Promise((ok) => {
  const id = ++plPutSeq;
  const t = setTimeout(() => { plPuts.delete(id); ok(0); }, 30000);
  plPuts.set(id, (st) => { clearTimeout(t); ok(st); });
  droid.cloudPutPlaylists(String(id), JSON.stringify({ playlists: list }), rev);
});
let plSyncing = null;
function plSync() {
  if (!CLOUD || !droid?.cloudPutPlaylists) return Promise.resolve(false);
  return plSyncing ||= (async () => {
    try {
      for (let i = 0; i < 3; i++) {
        const r = await fetch('/api/cloud-playlists', { cache: 'no-store' });
        if (!r.ok) return false; // 404: a cloud that does not store playlists yet
        const { rev = '', playlists: remote = [] } = await r.json();
        const merged = plMerge(plRaw(), remote);
        localStorage.setItem(PL_KEY, JSON.stringify(merged));
        if (JSON.stringify(plMerge(remote, [])) === JSON.stringify(merged) || await plPut(merged, rev) === 200) return true;
      }
    } catch { /* offline: the phone's copy is kept and synced next time */ }
    return false;
  })().finally(() => { plSyncing = null; });
}
let plSyncTimer = 0;
const plSyncSoon = () => { clearTimeout(plSyncTimer); plSyncTimer = setTimeout(() => plSync().then((ok) => { if (ok) { lists = plLocal(); if (S.pl) S.pl = lists.find((p) => p.id === S.pl.id) || null; paintPlaylists(); } }), 1200); };
function plLocalApi(method, url, body) {
  const all = plRaw();
  const live = all.filter((p) => !p.deleted);
  const [, pid, sub, vid] = url.match(/^\/api\/playlists(?:\/([0-9a-f]{10}))?(?:\/(items)(?:\/([\w-]{11}))?)?$/) || [];
  const save = (v) => { localStorage.setItem(PL_KEY, JSON.stringify(all)); plSyncSoon(); return v; };
  const clean = (i) => (i && /^[\w-]{11}$/.test(i.id) ? { id: i.id, title: String(i.title || '').slice(0, 200), channel: String(i.channel || '').slice(0, 120), duration: Number(i.duration) || 0 } : null);
  if (!pid) {
    if (method === 'GET') return live;
    const items = [...new Map((body.items || []).map(clean).filter(Boolean).map((i) => [i.id, i])).values()];
    const pl = { id: [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join(''),
      name: String(body.name || 'Playlist').trim().slice(0, 80) || 'Playlist', source: '', items, updated: Date.now() / 1000 };
    all.push(pl);
    return save(pl);
  }
  const pl = live.find((p) => p.id === pid);
  if (!pl) throw new Error('404');
  if (method === 'DELETE' && !sub) { all[all.indexOf(pl)] = { id: pid, deleted: true, updated: Date.now() / 1000 }; return save({ ok: true }); }
  if (method === 'PATCH') {
    if (body.name != null) pl.name = String(body.name).trim().slice(0, 80) || pl.name;
    if (body.order) { const by = new Map(pl.items.map((i) => [i.id, i])); pl.items = [...new Set(body.order)].filter((i) => by.has(i)).map((i) => by.get(i)); }
  } else if (method === 'POST' && sub) {
    for (const raw of body) { const c = clean(raw); if (c && !pl.items.some((i) => i.id === c.id)) pl.items.push(c); }
  } else if (method === 'DELETE' && vid) pl.items = pl.items.filter((i) => i.id !== vid);
  else throw new Error('400');
  pl.updated = Date.now() / 1000;
  return save(pl);
}

async function loadPlaylists() {
  try { lists = OFFLINE ? plLocal() : await getJson('/api/playlists'); } catch { lists = []; }
  if (S.pl) S.pl = lists.find((p) => p.id === S.pl.id) || null;
  paintPlaylists();
  syncPlNav();
  if (CLOUD && await plSync()) { lists = plLocal(); if (S.pl) S.pl = lists.find((p) => p.id === S.pl.id) || null; paintPlaylists(); syncPlNav(); }
}

function setSongTab(tab) {
  plTab = tab;
  document.querySelectorAll('#song-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $('lib').hidden = $('song-tools').hidden = tab !== 'songs';
  $('find').hidden = tab !== 'find' || OFFLINE;
  $('pls').hidden = tab !== 'lists';
  if (tab === 'lists') plView = null;
  paintPlaylists();
}
$('song-tabs').onclick = (e) => { const t = e.target.dataset?.tab; if (t) setSongTab(t); };

// ── find new songs and have the host prepare them in the background ──
// Searching and asking are the host's work, so they need it: not offered offline or from the band cloud. A song that finishes
// is announced with a quiet toast and a refreshed list; it never starts on its own.
const asked = new Map(); // video id -> { title, job }
const askedKey = 'prismix.asked';
let findRun = 0;
async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(r.status === 429 ? 'The host\'s queue is full. Try again in a while.' : r.status === 403 || r.status === 405 ? 'This host does not take song requests. Update Prismix on it.' : `The host said ${r.status}`);
  return r.json();
}
function paintFind(items) {
  $('find-res').replaceChildren(...items.map((it) => {
    const have = library.some((l) => l.id === it.id);
    const a = asked.get(it.id);
    const btn = el('button', { type: 'button', className: 'keep', textContent: have ? 'In library' : a ? 'Preparing…' : 'Add' });
    btn.disabled = have || !!a;
    btn.classList.toggle('on', have || !!a);
    btn.onclick = (e) => { e.stopPropagation(); askHost(it, btn); };
    const meta = el('span', { className: 'meta' }, el('b', { textContent: it.title }), el('small', { textContent: `${it.channel || ''}${it.channel && it.duration ? ' · ' : ''}${it.duration ? fmt(it.duration) : ''}` }));
    return el('li', {}, coverImg(it.id), meta, btn);
  }));
}
let found = [];
$('find').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('find-q').value.trim();
  if (q.length < 2) return;
  const run = ++findRun;
  $('find-note').textContent = 'Searching…';
  try {
    const link = q.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];
    found = link ? [{ id: link, title: 'YouTube video', channel: q }] : await getJson(`/api/search?q=${encodeURIComponent(q)}&limit=12`);
    if (run !== findRun) return;
    paintFind(found);
    $('find-note').textContent = found.length ? 'Tap Add and carry on: the host prepares it in the background.' : 'Nothing found.';
  } catch (err) { if (run === findRun) $('find-note').textContent = `Search failed (${err.message}). Is the host online?`; }
};
async function askHost(it, btn) {
  btn.disabled = true; btn.textContent = 'Asking…';
  try {
    const r = await postJson('/api/request', { url: `https://www.youtube.com/watch?v=${it.id}`, title: it.title, by: store.name || '' });
    if (r.cached) { notice('Already on the host'); await loadLibrary(); } else { asked.set(it.id, { title: it.title, job: r.job.id }); notice('Added: the host is preparing it'); watchAsked(); }
  } catch (err) { notice(err.message); btn.disabled = false; btn.textContent = 'Add'; return; }
  paintFind(found);
}
let askTimer = 0;
function watchAsked() {
  if (askTimer || !asked.size) return;
  askTimer = setInterval(async () => {
    if (!asked.size) { clearInterval(askTimer); askTimer = 0; return; }
    let jobs; try { jobs = await getJson('/api/jobs'); } catch { return; }
    for (const [id, a] of [...asked]) {
      const j = jobs.find((x) => x.id === a.job);
      if (!j || (j.stage !== 'done' && j.stage !== 'error')) continue;
      asked.delete(id);
      if (j.stage === 'done') { notice(`${a.title} is ready`); await loadLibrary(); } else if (j.message !== 'Cancelled') notice(`Could not prepare ${a.title}`);
      paintFind(found);
    }
  }, 4000);
}

function playSong(id, model, plist) {
  if (!root.classList.contains('split')) songs.close();
  if (plist !== undefined) S.pl = plist;
  if (S.mode === 'solo') { S.solo.tempo = 1; S.solo.semitones = 0; S.solo.chord = 0; S.solo.lock = true; loadTrack(id, model); } else send('load', { id, model });
  syncPlNav();
}
// The split with the most stems wins: the host lists models in a fixed order that starts with the 4-stem one.
const MODEL_RANK = ['bs_roformer_sw', 'htdemucs_6s', 'htdemucs_ft', 'mix'];
const bestModel = (models) => (models || []).reduce((a, m) => (!a || (MODEL_RANK.indexOf(m) + 1 || 99) < (MODEL_RANK.indexOf(a) + 1 || 99) ? m : a), null) || undefined;
const modelOf = (id) => bestModel(library.find((i) => i.id === id)?.models);

// Connected to a host, edits go to it (it allows these writes from the LAN); offline and in the cloud they stay on the phone.
async function plApi(method, url, body) {
  try {
    if (OFFLINE) return plLocalApi(method, url, body);
    const r = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.json();
  } catch { notice('Could not change the playlist'); return null; }
}
function plUpdated(pl) {
  if (!pl) return;
  lists = lists.some((p) => p.id === pl.id) ? lists.map((p) => (p.id === pl.id ? pl : p)) : [...lists, pl];
  if (S.pl?.id === pl.id) S.pl = pl;
  paintPlaylists();
  syncPlNav();
}
let plAdding = false;
const plIcon = (label, text, onclick, extra = {}) => {
  const b = el('button', { type: 'button', className: 'pl-act', ariaLabel: label, title: label, textContent: text, ...extra });
  b.onclick = (e) => { e.stopPropagation(); onclick(); };
  return b;
};
async function plCreate(name) {
  const pl = await plApi('POST', '/api/playlists', { name: name || 'Playlist', items: [] });
  if (pl) { plView = pl.id; plAdding = true; plUpdated(pl); }
}

function paintPlaylists() {
  const box = $('pls');
  if (plTab !== 'lists') return;
  const editable = true;
  const pl = lists.find((p) => p.id === plView);
  if (!pl) {
    const name = el('input', { className: 'search', type: 'text', placeholder: 'New playlist', maxLength: 80, autocomplete: 'off', ariaLabel: 'New playlist name' });
    const add = el('button', { type: 'button', className: 'btn-line', textContent: 'Create' });
    add.onclick = () => plCreate(name.value.trim());
    name.onkeydown = (e) => { if (e.key === 'Enter') add.onclick(); };
    box.replaceChildren(...(editable ? [el('div', { className: 'pl-top' }, name, add)] : []),
      ...(lists.length ? [el('ul', { className: 'lib' }, ...lists.map((p) => {
        const img = p.cover ? el('img', { className: 'cover', alt: '', src: p.cover, onerror: (e) => { e.target.removeAttribute('src'); } })
          : p.items[0] ? coverImg(p.items[0].id, true) : el('img', { className: 'cover none', alt: '' });
        const li = el('li', { className: S.pl?.id === p.id ? 'on' : '' }, img,
          el('span', { className: 'meta' }, el('b', { textContent: p.name }), el('small', { textContent: [`${p.items.length} songs`, totalTime(p.items)].filter(Boolean).join(' · ') })));
        li.onclick = () => { plView = p.id; plAdding = false; paintPlaylists(); };
        return li;
      }))] : [el('p', { className: 'note', textContent: 'No playlists yet. Name one above.' })]));
    return;
  }
  const back = el('button', { className: 'btn-line', type: 'button', textContent: '‹', ariaLabel: 'Back to playlists', title: 'Back to playlists' });
  back.onclick = () => { plView = null; paintPlaylists(); };
  const all = el('button', { className: 'btn-line', type: 'button', textContent: 'Save all' });
  all.onclick = () => pl.items.forEach((it) => { const m = modelOf(it.id); if (m && !off.have.has(it.id)) keep(it.id, m); });
  const title = editable
    ? el('input', { className: 'pl-name', type: 'text', value: pl.name, maxLength: 80, ariaLabel: 'Playlist name', onchange: (e) => {
      const v = e.target.value.trim();
      if (v && v !== pl.name) plApi('PATCH', `/api/playlists/${pl.id}`, { name: v }).then(plUpdated);
      else e.target.value = pl.name;
    } })
    : el('b', { textContent: pl.name });
  const addToggle = el('button', { className: 'btn-line', type: 'button', textContent: plAdding ? 'Done' : 'Add songs' });
  addToggle.onclick = () => { plAdding = !plAdding; paintPlaylists(); };
  const have = new Set(pl.items.map((i) => i.id));
  const candidates = plAdding ? sortedLibrary().filter((s) => !have.has(s.id)) : [];
  box.replaceChildren(
    el('div', { className: 'pl-top' }, back, title, ...(droid?.offlineSave && !OFFLINE ? [all] : [])),
    ...(editable ? [el('div', { className: 'pl-top' }, addToggle)] : []),
    ...(plAdding ? [el('ul', { className: 'lib' }, ...(candidates.length ? candidates.map((s) => {
      const li = el('li', {}, coverImg(s.id), el('span', { className: 'meta' }, el('b', { textContent: s.title || s.id }),
        el('small', { textContent: s.channel || '' })), plIcon('Add to playlist', '+', () => {
        plApi('POST', `/api/playlists/${pl.id}/items`, [{ id: s.id, title: s.title, channel: s.channel, duration: s.duration }]).then(plUpdated);
      }));
      return li;
    }) : [el('li', { className: 'note', textContent: library.length ? 'Every song is already in this playlist.' : 'No songs in the library.' })]))] : []),
    el('ul', { className: 'lib' }, ...pl.items.map((it, n) => {
      const model = modelOf(it.id);
      const img = coverImg(it.id, n < 12);
      const li = el('li', { className: `${S.track?.id === it.id ? 'on' : ''}${model ? '' : ' wait'}` }, img,
        el('span', { className: 'meta' }, el('b', { textContent: `${n + 1}. ${it.title || it.id}` }),
          el('small', { textContent: model ? `${it.channel || ''}${it.channel ? ' · ' : ''}${fmt(playTime(it))}` : 'Not ready on the host yet' })));
      if (model) li.onclick = () => playSong(it.id, model, pl);
      li.append(...[keepBtn(it.id, model)].filter(Boolean));
      return li;
    })));
}

function plStep(d) {
  const i = S.pl && S.track ? S.pl.items.findIndex((x) => x.id === S.track.id) : -1;
  for (let j = i + d; i >= 0 && j >= 0 && j < S.pl.items.length; j += d) {
    const m = modelOf(S.pl.items[j].id);
    if (m) { playSong(S.pl.items[j].id, m); return; }
  }
}
function syncPlNav() {
  const i = S.pl && S.track ? S.pl.items.findIndex((x) => x.id === S.track.id) : -1;
  $('pl-prev').hidden = $('pl-next').hidden = i < 0;
  $('pl-prev').disabled = i <= 0;
  $('pl-next').disabled = i < 0 || i >= S.pl.items.length - 1;
}
$('pl-prev').onclick = () => plStep(-1);
$('pl-next').onclick = () => plStep(1);

// ── songs kept on this phone (Android app) ──
const off = { have: new Map(), busy: new Map() }; // id -> {bytes} | id -> 0..1
function refreshOffline() {
  try { off.have = new Map(JSON.parse(droid?.offlineList?.() || '[]').map((i) => [i.id, i])); } catch { off.have = new Map(); }
}
refreshOffline();
let armed = null, armTimer = 0;
function repaintKeep() {
  paintLibrary();
  paintPlaylists();
}
window.__offline = (id, p) => {
  if (p >= 1) { off.busy.delete(id); refreshOffline(); }
  else if (p < 0) off.busy.delete(id);
  else off.busy.set(id, p);
  repaintKeep();
};
function keep(id, model) {
  if (!droid?.offlineSave || off.busy.has(id)) return;
  off.busy.set(id, 0);
  droid.offlineSave(id, model, store.pin || '');
  repaintKeep();
}
function unkeep(id) {
  droid.offlineRemove(id);
  refreshOffline();
  armed = null;
  if (OFFLINE) { library = library.filter((i) => i.id !== id); if (!library.length) paintEmptyOffline(); }
  repaintKeep();
}
$('cache-grp').hidden = !droid?.offlineSave || OFFLINE;
$('autosave').checked = !!store.autosave;
$('autosave').onchange = (e) => {
  store.autosave = e.target.checked;
  save();
  if (store.autosave && S.track && !off.have.has(S.track.id)) keep(S.track.id, S.track.model);
};
function keepBtn(id, model) {
  if (CLOUD || !droid?.offlineSave || (!model && !off.have.has(id))) return null;
  const busy = off.busy.get(id);
  const saved = off.have.has(id);
  const text = busy !== undefined ? `${Math.round(busy * 100)}%` : armed === id ? 'Remove?' : saved ? 'Saved' : 'Save';
  const b = el('button', { type: 'button', className: `keep${saved ? ' on' : ''}${armed === id ? ' arm' : ''}`, textContent: text, disabled: busy !== undefined });
  b.onclick = (e) => {
    e.stopPropagation();
    if (!saved) { if (!OFFLINE) keep(id, model); return; }
    if (armed === id) { clearTimeout(armTimer); unkeep(id); return; } // confirm() does not work in the WebView
    armed = id;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => { armed = null; repaintKeep(); }, 3000);
    repaintKeep();
  };
  return b;
}
function paintEmptyOffline() {
  $('lib').replaceChildren(el('p', { className: 'note', textContent: CLOUD ? 'No songs in the cloud yet. Publish them from Prismix on the computer.' : 'No songs saved yet. Connect to a host and tap Save next to a song.' }));
}

function offlineStart() {
  document.body.classList.add('offline');
  $('boot').hidden = true;
  $('join').hidden = true;
  if (!store.role) { showJoin(); return; }
  $('app').hidden = false;
  layout();
  $('mode-seg').style.display = 'none';
  $('lat-row').style.display = 'none';
  $('title').textContent = CLOUD ? cloudName : 'Offline songs';
  $('sub').textContent = CLOUD ? "Your band's library" : 'Saved on this phone';
  setLink(CLOUD ? 'ok' : 'bad', CLOUD ? cloudName : 'Offline');
  if (CLOUD) paintBand();
  S.mode = 'solo';
  chrome();
  render();
  modeUi();
  loadLibrary();
  if (!S.track) openSongs();
}

function paintLibrary() {
  const q = $('song-q').value.trim().toLowerCase();
  const items = sortedLibrary().filter((it) => !q || `${it.title} ${it.channel || ''}`.toLowerCase().includes(q));
  $('lib').replaceChildren(...items.map((it, n) => {
    const model = bestModel(it.models);
    const img = coverImg(it.id, n < 12);
    const meta = el('span', { className: 'meta' }, el('b', { textContent: it.title }), el('small', { textContent: `${it.channel || ''}${it.channel ? ' · ' : ''}${fmt(it.duration)}` }));
    const li = el('li', { className: S.track?.id === it.id ? 'on' : '' }, img, meta);
    li.onclick = () => playSong(it.id, model, null);
    li.append(...[keepBtn(it.id, model)].filter(Boolean));
    return li;
  }));
}

// ── modes and local audio ──
const MODE_NOTE = {
  follow: 'The screen follows the host. Sound comes from the room.',
  listen: 'Sound plays here too, kept in step with the host.',
  solo: 'Plays only on this phone, on its own tempo and key.',
};
const claimSpeaker = () => { if (S.mode === 'listen' && S.local && S.speaker !== S.id) sendSpeaker(true); };
const sendSpeaker = (on) => !S.locked && net.send({ t: 'speaker', on });
function paintSpeaker() {
  $('spk-row').hidden = S.mode !== 'listen';
  $('spk').disabled = S.locked;
  $('spk').checked = S.speaker != null && S.speaker === S.id;
}
$('spk').onchange = (e) => sendSpeaker(e.target.checked);
function modeUi(extra) {
  paintMetro();
  document.body.classList.toggle('solo', S.mode === 'solo');
  document.querySelectorAll('#mode-seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
  $('lat-row').hidden = S.mode !== 'listen';
  paintSpeaker();
  if (extra !== undefined) $('m-note').textContent = extra;
  else if (!$('m-note').dataset.busy) $('m-note').textContent = MODE_NOTE[S.mode];
}
async function setMode(mode) {
  if (S.locked && S.speaker === S.id && mode !== 'listen') { notice('Stage lock keeps this device on room sound.'); return; }
  const prev = S.mode;
  S.mode = mode;
  if (!OFFLINE) { store.mode = mode; save(); }
  if (mode !== 'listen' && S.speaker === S.id) sendSpeaker(false);
  modeUi();
  if (mode === 'follow') { S.local?.pause(); }
  else {
    if (mode === 'solo') {
      // start solo from what the room is doing now
      S.solo.tempo = S.host?.tempo ?? 1;
      S.solo.semitones = S.host?.semitones ?? 0;
      S.solo.chord = S.host?.chordKey ?? 0; S.solo.lock = S.host?.chordLock ?? true;
    }
    try { await ensureLocal(); } catch (err) {
      S.mode = 'follow'; if (!OFFLINE) { store.mode = 'follow'; save(); }
      delete $('m-note').dataset.busy;
      modeUi(`Could not start sound on this phone: ${err?.message || err}`);
      return;
    }
    if (S.mode !== mode) return; // changed again while the audio loaded
    applySkips();
    if (mode === 'solo' && S.local) {
      S.local.setTempo(S.solo.tempo); S.local.setSemitones(S.solo.semitones);
      S.local.seek(hostPos());
      S.local.setMuteSet(mixMuted());
      applyMix();
      if (prev === 'listen') S.local.pause();
    }
    if (mode === 'listen') { claimSpeaker(); syncLocal(true); }
  }
  last = { semis: tabShift() };
}

async function ensureLocal() {
  const t = S.track;
  const note = $('m-note');
  if (!t) return;
  if (!window.AudioWorklet) {
    S.mode = 'follow';
    sendSpeaker(false);
    modeUi('This browser cannot play the stems here (it needs a secure page). Open the host link over HTTPS or use the app.');
    return;
  }
  const key = `${t.id}/${t.model}`;
  if (S.local && S.localTrack === key) return;
  if (pending?.key === key) return pending.promise; // one download per song, however many callers
  pending?.player?.dispose(); // stop fetching a song that is no longer wanted
  S.local?.dispose(); // before the next one loads: two songs at once do not fit in a phone's memory
  S.local = null;
  S.localTrack = null;
  const job = { key, player: null };
  job.promise = (async () => {
    const { StemPlayer } = await import('./player.js');
    note.dataset.busy = '1';
    loading(0);
    let p;
    try {
      p = await loadStems(StemPlayer, t, job);
    } catch (err) {
      if (S.track !== t) return; // another song was picked while this one downloaded
      throw err;
    } finally {
      if (pending === job) pending = null;
      if (!pending) { delete note.dataset.busy; loading(null); }
    }
    if (S.track !== t) { p.dispose(); return; }
    S.local = p;
    servo.reset();
    blockedUntil = 0;
    metro.attach(p);
    S.localTrack = key;
    applySkips();
    p.setMuteSet(silenced()); // before anything else, or the stems left out would be fetched after all
    p.setMaster(store.master ?? 1);
    applyMix();
    modeUi();
    p.addEventListener('ended', () => { if (S.mode === 'solo') last = {}; });
    p.addEventListener('blocked', () => { blockedUntil = performance.now() + 8000; notice('Sound is blocked. Tap anywhere, then press play.'); });
    syncLocal(true);
  })();
  pending = job;
  return job.promise;
}

/** The nearest copy of the song's stems: kept on this phone, else in its band cloud. AAC, a fraction of the host's FLAC, and no load on the stage Wi-Fi. */
async function nearStems(t) {
  if (OFFLINE || !droid?.phoneStems) return null;
  const base = `/phone/stems/${t.id}/${t.model}`;
  try {
    const r = await rawFetch(`${base}/meta.json`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const near = await r.json();
    // all or nothing: stems from two sources can be offset against each other, and a take recorded on the host is nowhere else
    if (near.stems.length !== t.meta.stems.length || Math.abs(near.duration - t.meta.duration) > 0.25) return null;
    const stems = t.meta.stems.map((s) => near.stems.find((x) => x.name === s.name));
    return stems.every(Boolean) ? { base, meta: { ...t.meta, stems } } : null;
  } catch { return null; }
}

async function loadStems(StemPlayer, t, job) {
  const needed = (n) => !silenced().includes(n);
  const attempt = async (meta, base, stall) => {
    const p = job.player = new StemPlayer();
    let seen = performance.now(), at = -1;
    const watch = stall && setInterval(() => { if (performance.now() - seen > stall) p.dispose(); }, 1000);
    try {
      await p.load(meta, base, (f) => { if (f !== at) { at = f; seen = performance.now(); } loading(f); }, { needed });
      return p;
    } catch (err) { p.dispose(); throw err; } finally { clearInterval(watch); }
  };
  const near = await nearStems(t);
  if (S.track !== t) throw new DOMException('Another song was opened', 'AbortError');
  if (near) {
    try { return await attempt(near.meta, near.base, 10000); } catch (err) {
      if (S.track !== t) throw err;
      console.warn('stems near the phone failed, asking the host', err);
    }
  }
  return attempt(t.meta, `/media/${t.id}/${t.model}`, 0);
}
let pending = null;
/** The song's skipped stretches, when this phone plays by itself. With the room, the host does the jumping. */
function applySkips() {
  const t = S.track;
  if (S.local && t && S.localTrack === `${t.id}/${t.model}`) S.local.setSkips(S.mode === 'solo' ? t.skips ?? [] : []);
}
// Download progress strip above the transport; f = 0..1, null hides it.
function loading(f) {
  const box = $('loading');
  box.hidden = f == null;
  if (f == null) return;
  const pct = Math.round(f * 100);
  box.style.setProperty('--p', `${pct}%`);
  $('load-txt').textContent = f > 0 ? `Loading audio ${pct}%` : 'Loading audio…';
  $('m-note').textContent = $('load-txt').textContent;
}

const servo = createServo();
let blockedUntil = 0;
/** What the host has silenced, by name. */
function hostMuted() {
  const h = S.host;
  return h?.solo?.length ? (S.track?.meta.stems || []).map((s) => s.name).filter((n) => !h.solo.includes(n)) : h?.muted || [];
}
/** Every stem this phone does not sound right now: its own mix, and in "Hear here" also the host's. */
const silenced = () => [...new Set([...mixMuted(), ...(S.mode === 'listen' ? hostMuted() : [])])];
function syncLocal(force = false) {
  const p = S.local, h = S.host;
  if (S.mode === 'solo') p?.fillMissing();
  if (S.mode !== 'listen' || !p || !h) return;
  if (S.localTrack !== `${h.id}/${h.model}`) { if (p.playing) p.pause(); return; } // the host moved on to another song
  if (p.tempo !== h.tempo) p.setTempo(h.tempo);
  if (p.semitones !== h.semitones) p.setSemitones(h.semitones);
  if (p.cents !== h.cents) p.setCents(h.cents);
  const off = silenced();
  if (p.stems.some((s) => s.solo || s.muted !== off.includes(s.name))) p.setMuteSet(off);
  p.fillMissing(); // after the mutes; also retries a stem that failed
  if (h.loop) p.setLoop(h.loop.a, h.loop.b); else if (p.loop) p.setLoop(null, null);
  const nudged = S.lat / 1000; // this phone's own delay, set by ear
  const target = (delay) => hostPos(delay + p.outLatency + nudged); // the position to start `delay` seconds from now so that it is heard with the room
  const now = performance.now();
  if (!h.playing) { if (p.playing) p.pause(); if (force) p.seek(hostPos()); return; }
  const remaining = (h.startIn || 0) - (serverNow() - h.s) / 1000 - p.outLatency - nudged;
  if (h.count && remaining > 0) {
    if (!p.playing) {
      p.seek(0);
      metro.play({ ...h.count, remaining });
      servo.reset(now);
    }
    return;
  }
  if (!p.playing) {
    if (now < blockedUntil && p.ctx.state !== 'running') return; // the next tap wakes it
    p.play({ from: (delay) => (S.local === p && S.mode === 'listen' && S.host?.playing ? target(delay) : null) });
    servo.reset(now);
    return;
  }
  if (p.preparing) { p.seek(target(0.05)); servo.reset(now); return; } // still silent: just keep the place
  const gap = loopGap(p.position - target(0), h.loop);
  const act = servo.step(gap, now, force);
  if (act.seek) p.seek(target(0.05)); // a jump sounds 50 ms after it is asked for
  else p.nudge(act.rate);
}

// ── join ──
const ROLES = { singer: 'Vocals', guitar: 'Guitar', bass: 'Bass', keys: 'Keys', drums: 'Drums', other: 'Other' };
const withChordsRole = new Set(['guitar', 'bass', 'keys']);
let pickedRole = store.role || '';
function paintRoles() {
  document.querySelectorAll('#roles button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.role === pickedRole)));
}
$('roles').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  pickedRole = b.dataset.role;
  paintRoles();
};
async function showJoin(msg = '', needPin = false) {
  $('boot').hidden = true;
  $('app').hidden = true;
  $('join').hidden = false;
  $('j-err').textContent = msg;
  let pin = needPin || !!store.pin;
  if (!pin) { try { pin = (await (await rawFetch('/remote/hello')).json()).pin; } catch { /* the form still works */ } }
  $('j-pin-row').hidden = !pin;
  paintRoles();
}
$('j-name').value = store.name || droid?.deviceName?.() || '';
$('j-pin').value = store.pin || '';
$('join').onsubmit = (e) => {
  e.preventDefault();
  if (!pickedRole) { $('j-err').textContent = 'Pick your part first.'; return; }
  const changed = store.role !== pickedRole;
  store.name = $('j-name').value.trim() || droid?.deviceName?.() || 'Phone';
  store.role = pickedRole;
  store.pin = $('j-pin').value.trim();
  if (changed || store.chords == null) {
    store.chords = withChordsRole.has(pickedRole);
    store.view = pickedRole === 'drums' ? 'tab' : pickedRole === 'other' ? 'chords' : 'lyrics'; // a song without a tab falls back to lyrics in chrome()
  }
  save();
  S.view = store.view || 'lyrics';
  S.withChords = store.chords;
  $('j-err').textContent = '';
  if (OFFLINE) { offlineStart(); return; }
  welcomed = false;
  $('boot').hidden = false;
  $('join').hidden = true;
  net.reconnect();
};
if (OFFLINE) offlineStart();
else {
  if (store.name && store.role) net.reconnect(); else showJoin();
  save(); // hand the settings to the app for the offline page
}
requestAnimationFrame(tick);
window.__remote = S; // debugging and end-to-end tests

// ── system media controls (notification shade, lock screen, Now Playing) ──
const media = createMedia({
  play: () => { if (!playing()) act.toggle(); },
  pause: () => { if (playing()) act.toggle(); },
  seek: (s) => act.seek(s),
  step: (d) => act.seek(pos() + d),
});
function syncMedia() {
  const t = S.track;
  if (!t || !$('join').hidden) { media.clear(); return; }
  media.update({
    ...nameOf(t.id, t.meta),
    art: `/media/${t.id}/thumb.jpg${store.pin ? `?k=${encodeURIComponent(store.pin)}` : ''}`,
    playing: playing(),
    pos: pos(),
    dur: t.meta.duration,
    rate: tempo(),
  });
}
// A hidden WebView throttles page timers to ~1/min; timers inside a worker keep their pace.
(function ticker() {
  let n = 0;
  const run = () => { syncLocal(false); if (++n % 2 === 0) syncMedia(); };
  try {
    const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),500)'], { type: 'text/javascript' }));
    new Worker(url).onmessage = run;
  } catch { setInterval(run, 500); }
})();
document.addEventListener('visibilitychange', () => { if (!document.hidden && !OFFLINE) pings(); syncLocal(true); syncMedia(); });

// A phone only lets a page make sound after a touch: wake the player on the next one if it was started without.
addEventListener('pointerdown', () => { const c = S.local?.ctx; if (c?.state === 'suspended') c.resume().catch(() => {}); }, { capture: true });
