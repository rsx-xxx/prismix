// Saved playlists on the home page: a row of playlist cards, a playlist page with its tracks,
// and the "add to playlist" picker used from library cards.

import { cloudIcon } from './cloud.js';
import { coverFromFile, paintCover, paintPlaylistCover } from './cover.js';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const JSON_POST = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** How long a playlist song plays: its length without the skipped stretches (`cut` seconds, counted by the server). */
export const playTime = (it) => Math.max(0, (it.duration || 0) - (it.cut || 0));
/** The songs' times added up, "1:02:45"; "+" when some song's length is unknown, '' when all are. */
export function totalTime(items) {
  const s = Math.round(items.reduce((sum, it) => sum + playTime(it), 0));
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const clock = h ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : fmt(s);
  return clock + (items.some((it) => !it.duration) ? '+' : '');
}
const summary = (items) => [`${items.length} song${items.length === 1 ? '' : 's'}`, totalTime(items)].filter(Boolean).join(' · ');
const SONG = 'application/x-prismix-song';
const itemOf = (s) => ({ id: s.id, title: s.title, channel: s.channel, duration: s.duration });
const art = (img, id, eager = false) => paintCover(img, id, { eager });

export function createPlaylistView({ api, library, open, notice, quality, cloudMark, cloudUp, cloudDown, cloudHas, cloudOn }) {
  let lists = [];
  let timer = null;
  let current = null; // id of the playlist page that is showing
  let sync = ''; // how the cloud sync of playlists went: synced, unsupported, offline, off

  const SYNC = {
    synced: ['In the band cloud', 'Saved in the band cloud: your phone and other devices see this playlist.'],
    unsupported: ['Songs in the cloud', 'All songs are in the band cloud, but the cloud server cannot store playlists yet, so the list itself stays on this computer until the server is updated.'],
    offline: ['Cloud not answering', 'The band cloud did not answer; the playlist will sync when it does.'],
  };
  const busy = new Set(); // playlists whose songs are going up right now
  const missing = (p) => p.items.filter((i) => !cloudHas?.(i.id));
  const uploadable = (p) => missing(p).filter((i) => lib(i.id)).map((i) => i.id);

  async function upload(p) {
    const ids = uploadable(p);
    busy.add(p.id);
    renderCards(); if (current === p.id) paintCloud(p);
    try {
      const sent = await cloudUp(ids);
      await api('/api/cloud/playlists/sync', { method: 'POST' }).catch(() => {});
      await load();
      notice(sent ? `${sent} song${sent > 1 ? 's' : ''} uploaded` : 'Nothing was uploaded', sent ? 'ok' : 'info');
    } finally { busy.delete(p.id); renderCards(); if (current === p.id) paintCloud(p); }
  }

  const chip = (cls, icon, text, props = {}) => {
    const n = el('span', { className: cls, innerHTML: cloudIcon(icon), ...props });
    n.append(text);
    return n;
  };
  /** The cloud chip of one playlist: an upload button while songs are missing from the cloud, else where its list stands. */
  const cloudChip = (p) => {
    if (!cloudOn?.()) return '';
    const up = uploadable(p);
    const gone = missing(p).length;
    if (busy.has(p.id)) return chip('pl-sync busy', 'up', 'Uploading…');
    if (up.length) {
      const b = chip('pl-up', 'up', `Upload ${up.length}`, { role: 'button', tabIndex: 0, title: `Upload the ${up.length} song${up.length > 1 ? 's' : ''} that are not in the band cloud yet` });
      const go = (e) => { e.stopPropagation(); e.preventDefault(); upload(p); };
      b.addEventListener('click', go);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') go(e); });
      return b;
    }
    if (gone) return chip('pl-sync', '', `${gone} not split yet`, { title: 'Split these songs first; then they can go to the band cloud.' });
    return SYNC[sync] ? chip(`pl-sync ${sync}`, sync === 'offline' ? 'off' : 'check', SYNC[sync][0], { title: SYNC[sync][1] }) : '';
  };
  let downloading = null;
  const download = $('pp-download');
  const paintDownload = (p) => {
    download.hidden = !cloudOn?.() || !p.items.length;
    download.disabled = !!downloading;
    const count = p.items.filter((item) => !lib(item.id) && cloudHas(item.id)).length;
    download.textContent = downloading?.id === p.id ? downloading.label : count ? `Sync with cloud (${count})` : 'Sync with cloud';
  };
  download.addEventListener('click', async () => {
    const id = current;
    if (!id || downloading || !find(id)) return;
    downloading = { id, label: 'Checking playlist…' };
    paintDownload(find(id));
    try {
      await api('/api/cloud/playlists/sync', { method: 'POST' });
      await load();
      const p = find(id);
      if (!p) throw new Error('Playlist no longer available.');
      const { done, updated, unavailable, errors } = await cloudDown(p.items, (n, total) => {
        downloading.label = `Syncing ${n}/${total}…`;
        if (current === id) paintDownload(p);
      });
      const result = [updated ? `Synced vocal parts for ${updated} song${updated === 1 ? '' : 's'}` : '', done ? `Added ${done} song${done === 1 ? '' : 's'} from “${p.name}” to your library` : '', unavailable ? `${unavailable} unavailable in the cloud` : '',
        errors.length ? `${errors.length} failed. ${errors[0]}` : ''].filter(Boolean);
      notice(result.join(' · ') || 'All playlist songs are already on this computer.', errors.length ? 'error' : unavailable ? 'info' : 'ok');
    } catch (e) { notice(e.message); }
    finally {
      downloading = null;
      if (current && find(current)) show(current);
    }
  });

  const paintCloud = (p) => {
    paintDownload(p);
    let box = $('pp-cloud');
    if (!box) { box = el('span', { id: 'pp-cloud' }); $('pp-count').after(box); }
    box.replaceChildren(...[cloudChip(p)].filter(Boolean));
    $('pp-share').hidden = !cloudOn?.(); // sharing needs the band cloud
  };

  async function load() {
    try { lists = await api('/api/playlists'); } catch { lists = []; }
    try { sync = (await api('/api/cloud/playlists/status')).state; } catch { sync = ''; }
    renderCards();
    return lists;
  }

  function renderCards() {
    const sec = $('pl-sec');
    sec.hidden = !lists.length;
    $('pl-cards').replaceChildren(...lists.map((p) => {
      const first = p.items[0];
      const card = el('button', { type: 'button', className: 'plcard', title: p.name },
        first || p.cover ? paintPlaylistCover(el('img', { alt: '' }), p, { eager: true }) : el('div', { className: 'pl-ph' }),
        el('b', { textContent: p.name }), el('small', { className: 'muted', textContent: summary(p.items) }), ...[cloudChip(p)].filter(Boolean));
      card.addEventListener('click', () => { location.hash = `#/p/${p.id}`; });
      card.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(SONG)) { e.preventDefault(); card.classList.add('drop'); } });
      card.addEventListener('dragleave', () => card.classList.remove('drop'));
      card.addEventListener('drop', async (e) => {
        e.preventDefault();
        card.classList.remove('drop');
        const song = lib(e.dataTransfer.getData(SONG));
        if (!song) return;
        if (p.items.some((i) => i.id === song.id)) { notice(`Already in "${p.name}"`, 'info'); return; }
        try { await api(`/api/playlists/${p.id}/items`, JSON_POST('POST', [itemOf(song)])); await load(); notice(`Added to "${p.name}"`, 'ok'); } catch (err) { notice(err.message); }
      });
      return card;
    }));
  }

  const find = (id) => lists.find((p) => p.id === id);
  const lib = (id) => library().find((i) => i.id === id);

  async function show(id) {
    stop();
    if (!lists.length) await load();
    const p = find(id);
    if (!p) { location.hash = '#/'; return; }
    current = id;
    $('plpage').hidden = false;
    $('pp-name').textContent = p.name;
    const cv = $('pp-cover');
    cv.hidden = !(p.cover || p.items[0]);
    if (!cv.hidden) paintPlaylistCover(cv, p, { eager: true });
    $('pp-cover-clear').hidden = !p.cover;
    $('pp-count').textContent = summary(p.items);
    paintCloud(p);
    const rows = $('pp-list');
    rows.replaceChildren(...p.items.map((it, n) => {
      const row = el('div', { className: 'pp-row' });
      row.dataset.id = it.id;
      const go = el('button', { type: 'button', className: 'pp-go' },
        el('span', { className: 'pp-n', textContent: String(n + 1) }),
        art(el('img', { alt: '', draggable: false }), it.id, n < 10),
        el('span', { className: 'pl-meta' }, el('b', { textContent: it.title || it.id }),
          el('small', { className: 'muted', title: it.cut ? `${fmt(it.duration)} without the skips` : '', textContent: [it.channel, it.duration ? fmt(playTime(it)) : ''].filter(Boolean).join(' · ') })),
        el('span', { className: 'pl-tag', textContent: '' }));
      go.addEventListener('click', () => open(it.id, id));
      const rm = el('button', { type: 'button', className: 'icon-btn', ariaLabel: 'Remove from playlist', title: 'Remove from playlist', textContent: '×' });
      rm.addEventListener('click', async () => {
        try { await api(`/api/playlists/${id}/items/${it.id}`, { method: 'DELETE' }); await load(); show(id); } catch (e) { notice(e.message); }
      });
      const grip = el('span', { className: 'pp-grip', role: 'button', tabIndex: 0, ariaLabel: 'Drag to reorder', title: 'Drag to reorder, drop on another playlist to add it there too, or on Library to take it out (Alt+↑/↓ from the keyboard)' }, el('i'), el('i'), el('i'));
      grip.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); drag(e, row, p); } });
      grip.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        move(p, n, e.key === 'ArrowUp' ? -1 : 1);
      });
      row.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || !e.target.closest('.pp-go')) return;
        const x = e.clientX, y = e.clientY;
        const probe = (ev) => {
          if (Math.hypot(ev.clientX - x, ev.clientY - y) < 6) return;
          stop();
          addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true });
          drag(ev, row, p);
        };
        const stop = () => { removeEventListener('pointermove', probe); removeEventListener('pointerup', stop); };
        addEventListener('pointermove', probe);
        addEventListener('pointerup', stop);
      });
      row.append(grip, go, ...[cloudMark?.(it.id)].filter(Boolean), rm);
      return row;
    }));
    poll();
  }

  async function move(p, n, d) {
    if (n + d < 0 || n + d >= p.items.length) return;
    const ids = p.items.map((i) => i.id);
    [ids[n], ids[n + d]] = [ids[n + d], ids[n]];
    await saveOrder(p, ids);
  }

  async function saveOrder(p, ids) {
    try { await api(`/api/playlists/${p.id}`, JSON_POST('PATCH', { order: ids })); await load(); } catch (e) { notice(e.message); }
    show(p.id);
  }

  /** A song dropped on another playlist is copied there and stays here; dropped on the library it leaves this playlist. */
  async function dropOn(p, vid, target) {
    const it = p.items.find((i) => i.id === vid);
    try {
      if (target === 'lib') await api(`/api/playlists/${p.id}/items/${vid}`, { method: 'DELETE' });
      else if (find(target)?.items.some((i) => i.id === vid)) { notice(`Already in "${find(target).name}"`, 'info'); show(p.id); return; }
      else await api(`/api/playlists/${target}/items`, JSON_POST('POST', [it]));
      await load();
      notice(target === 'lib' ? 'Taken out of the playlist; it stays in the library' : `Added to "${find(target)?.name}"`, 'ok');
    } catch (e) { notice(e.message); }
    show(p.id);
  }

  /** Drag a song by its row: a copy follows the pointer, the others make room live, the order is saved on release. */
  function drag(e, row, p) {
    const list = $('pp-list');
    const box = row.getBoundingClientRect();
    const dy = e.clientY - box.top;
    const ghost = row.cloneNode(true);
    ghost.classList.add('pp-ghost');
    ghost.querySelectorAll('img').forEach((i) => { i.loading = 'eager'; i.classList.add('ok'); });
    Object.assign(ghost.style, { width: `${box.width}px`, left: `${box.left}px`, top: `${box.top}px` });
    document.body.append(ghost);
    row.classList.add('drag');
    document.body.classList.add('dragging');
    const bar = el('div', { className: 'pp-targets' },
      ...lists.filter((x) => x.id !== p.id).map((x) => el('span', { className: 'pp-target', textContent: x.name })),
      el('span', { className: 'pp-target', textContent: 'Library (take out)' }));
    [...lists.filter((x) => x.id !== p.id).map((x) => x.id), 'lib'].forEach((id, i) => { bar.children[i].dataset.target = id; });
    document.body.append(bar);
    const hit = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.pp-target');
    const renumber = () => list.querySelectorAll('.pp-n').forEach((n, i) => { n.textContent = String(i + 1); });
    let y = e.clientY, scroll = 0, raf = 0;
    const settle = () => {
      for (const other of list.children) {
        if (other === row) continue;
        const r = other.getBoundingClientRect();
        if (y < r.top || y > r.bottom) continue;
        list.insertBefore(row, y > r.top + r.height / 2 ? other.nextSibling : other);
        renumber();
        break;
      }
    };
    const tick = () => {
      if (scroll) { window.scrollBy(0, scroll); settle(); }
      raf = requestAnimationFrame(tick);
    };
    const move = (ev) => {
      y = ev.clientY;
      ghost.style.top = `${y - dy}px`;
      const t = hit(ev);
      bar.querySelectorAll('.pp-target').forEach((c) => c.classList.toggle('on', c === t));
      scroll = y < 90 ? -16 : y > innerHeight - 130 ? 16 : 0;
      if (!t) settle();
    };
    const end = (ev) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      cancelAnimationFrame(raf);
      const t = ev.type === 'pointerup' ? hit(ev) : null;
      ghost.remove(); bar.remove();
      row.classList.remove('drag');
      document.body.classList.remove('dragging');
      if (t) { dropOn(p, row.dataset.id, t.dataset.target); return; }
      const ids = [...list.children].map((r) => r.dataset.id);
      if (ids.every((id, i) => id === p.items[i].id)) renumber(); else saveOrder(p, ids);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    raf = requestAnimationFrame(tick);
    move(e);
  }

  async function poll() {
    if (!current) return;
    let st;
    try { st = await api(`/api/playlists/${current}/status`); } catch { st = null; }
    if (!current) return;
    let busy = false;
    let needsSplit = false;
    if (st) {
      document.querySelectorAll('#pp-list .pp-row').forEach((row) => {
        const id = row.dataset.id;
        const s = st[id];
        const tag = row.querySelector('.pl-tag, .pl-dot');
        if (!s || s.ready) { tag.className = 'pl-dot'; tag.title = 'Ready'; tag.textContent = ''; return; }
        if (!s.job && cloudHas?.(id)) {
          tag.className = 'pl-tag cloud';
          tag.title = 'Already split in the band cloud — click to download and open';
          tag.textContent = 'In cloud';
          return;
        }
        needsSplit = true;
        if (s.job) busy = true;
        tag.className = 'pl-tag'; tag.title = '';
        const queued = s.job?.stage === 'queued';
        tag.classList.add(s.job ? (queued ? 'q' : 'p') : 'n');
        tag.textContent = s.job ? (s.job.stage === 'queued' ? 'Queued' : `${Math.round(s.job.progress * 100)}%`) : 'Not split yet';
      });
      $('pp-process').hidden = !needsSplit;
      $('pp-status').textContent = busy ? 'Processing…' : '';
    }
    if (busy) timer = setTimeout(poll, 2500);
  }

  function stop() {
    current = null;
    clearTimeout(timer);
    $('plpage').hidden = true;
  }

  $('pp-process').addEventListener('click', async () => {
    if (!current) return;
    try {
      const r = await api(`/api/playlists/${current}/process?model=${encodeURIComponent(quality())}`, { method: 'POST' });
      notice(r.queued ? '' : 'Every song is already prepared.', 'info');
      clearTimeout(timer);
      poll();
    } catch (e) { notice(e.message); }
  });
  // Share: a link or a code that opens this playlist only. Songs not in the cloud yet are uploaded first, then the playlist is synced.
  const shareDlg = $('plshare');
  async function share(kind) {
    const p = find(current);
    const msg = $('plshare-msg');
    if (!p) return;
    try {
      const ids = uploadable(p);
      if (ids.length) { msg.textContent = `Uploading ${ids.length} song${ids.length > 1 ? 's' : ''} to the cloud…`; await cloudUp(ids); }
      msg.textContent = kind === 'code' ? 'Making a code…' : 'Making a link…';
      await api('/api/cloud/playlists/sync', { method: 'POST' }).catch(() => {});
      const r = await api('/api/cloud/invite', JSON_POST('POST', { label: p.name.slice(0, 24), kind, playlist: p.id }));
      if (r.code) {
        msg.textContent = 'Code: ';
        msg.append(el('b', { textContent: r.code }), ' works once, for a week. Tell it to them; they type it in the cloud sign-in.');
      } else {
        try { await navigator.clipboard.writeText(r.link); msg.textContent = 'Link copied. Send it to them.'; } catch {
          msg.textContent = 'Copy this link and send it to them:';
          msg.append(el('input', { readOnly: true, value: r.link, onfocus: (e) => e.target.select() }));
        }
      }
      const gone = missing(p).length;
      if (gone) msg.append(el('br'), `${gone} song${gone > 1 ? 's are' : ' is'} not in the cloud yet (split it first), so they will not see ${gone > 1 ? 'them' : 'it'}.`);
    } catch (e) { msg.textContent = e.message; }
  }
  $('pp-share').addEventListener('click', () => { $('plshare-msg').textContent = ''; shareDlg.showModal(); });
  $('plshare-close').addEventListener('click', () => shareDlg.close());
  $('plshare-link').addEventListener('click', () => share('link'));
  $('plshare-code').addEventListener('click', () => share('code'));
  $('pp-harmony').addEventListener('click', async () => {
    const p = find(current);
    if (!p) return;
    try {
      const r = await api('/api/harmony/split', JSON_POST('POST', { ids: p.items.map((i) => i.id) }));
      notice(r.queued ? `Listening for harmony in ${r.queued} song${r.queued > 1 ? 's' : ''}: songs with a second voice get split (see the queue).` : 'Nothing to do: every song is split already or has a single voice.', 'info');
    } catch (e) { notice(e.message); }
  });
  $('pp-rename').addEventListener('click', async () => {
    const p = find(current);
    const name = p && prompt('Playlist name', p.name);
    if (!name) return;
    try { await api(`/api/playlists/${p.id}`, JSON_POST('PATCH', { name })); await load(); show(p.id); } catch (e) { notice(e.message); }
  });
  const setCover = async (cover) => {
    const p = find(current);
    if (!p) return;
    try { await api(`/api/playlists/${p.id}`, JSON_POST('PATCH', { cover })); await load(); show(p.id); } catch (e) { notice(e.message); }
  };
  $('pp-cover-set').addEventListener('click', () => $('pp-cover-file').click());
  $('pp-cover-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { await setCover(await coverFromFile(file)); } catch (err) { notice(err.message); }
  });
  $('pp-cover-clear').addEventListener('click', () => setCover(''));
  $('pp-delete').addEventListener('click', async () => {
    const p = find(current);
    if (!p || !confirm(`Delete the playlist "${p.name}"? The songs stay in your library.`)) return;
    try { await api(`/api/playlists/${p.id}`, { method: 'DELETE' }); await load(); location.hash = '#/'; } catch (e) { notice(e.message); }
  });
  $('pp-back').addEventListener('click', () => { location.hash = '#/'; });

  // add-to-playlist picker
  const dlg = $('addpl');
  function pick(song) {
    const body = $('addpl-body');
    const done = async (fn) => { try { await fn(); await load(); dlg.close(); } catch (e) { dlg.close(); notice(e.message); } };
    const item = itemOf(song);
    const nw = el('form', { className: 'pl-url' });
    const input = el('input', { type: 'text', placeholder: 'New playlist name', 'aria-label': 'New playlist name', maxLength: 80 });
    nw.append(input, el('button', { className: 'btn primary', type: 'submit', textContent: 'Create' }));
    nw.addEventListener('submit', (e) => {
      e.preventDefault();
      done(() => api('/api/playlists', JSON_POST('POST', { name: input.value.trim() || 'Playlist', items: [item] })));
    });
    $('addpl-title').textContent = `Add "${song.title}"`;
    body.replaceChildren(
      ...lists.map((p) => {
        const has = p.items.some((i) => i.id === song.id);
        const pic = p.cover || p.items[0] ? paintPlaylistCover(el('img', { alt: '' }), p, { eager: true }) : el('span', { className: 'pl-ph' });
        const b = el('button', { type: 'button', className: 'pl-row', disabled: has },
          pic,
          el('span', { className: 'pl-meta' }, el('b', { textContent: p.name }), el('small', { className: 'muted', textContent: `${p.items.length} songs` })),
          has ? el('span', { className: 'pl-tag', textContent: 'Added' }) : '');
        b.addEventListener('click', () => done(() => api(`/api/playlists/${p.id}/items`, JSON_POST('POST', [item]))));
        return b;
      }), nw);
    dlg.showModal();
    input.focus();
  }
  $('addpl-close').addEventListener('click', () => dlg.close());

  /** Save songs (e.g. a YouTube playlist) as a playlist and queue every one for processing. */
  async function save(name, items, cover = '') {
    const pl = await api('/api/playlists', JSON_POST('POST', { name, items, cover }));
    await api(`/api/playlists/${pl.id}/process?model=${encodeURIComponent(quality())}`, { method: 'POST' });
    await load();
    location.hash = `#/p/${pl.id}`;
    return pl;
  }

  /** Import a YouTube playlist link in one go. */
  async function importUrl(url) {
    const pl = await api('/api/playlists/import', JSON_POST('POST', { url, model: quality() }));
    await load();
    location.hash = `#/p/${pl.id}`;
    return pl;
  }

  const rerender = () => { renderCards(); if (current && !$('plpage').hidden) show(current); };

  return { rerender, refresh: () => { clearTimeout(timer); poll(); }, load, show, stop, pick, save, importUrl, find, all: () => lists, lib };
}
