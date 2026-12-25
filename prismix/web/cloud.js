// The band cloud on the desktop: sign in with an invite link, publish processed songs, and download the band's songs into the library.
const CLOUD_MARK = { up: 'M12 16v-5m0 0-2 2m2-2 2 2', down: 'M12 10.500v5m0 0-2-2m2 2 2-2', check: 'm9.5 13.500 1.800 1.800 3.400-3.600', off: 'm10 11.500 4 4m0-4-4 4' };
/** The one cloud symbol used wherever cloud state shows: plain, or with an arrow (up, down), a check or a cross (off) in it. */
export const cloudIcon = (mark = '') => `<svg class="cloud-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18a4.500 4.500 0 0 1-.6-8.960A6 6 0 0 1 18 8.500a4.750 4.750 0 0 1-.5 9.500Z"/>${CLOUD_MARK[mark] ? `<path d="${CLOUD_MARK[mark]}"/>` : ''}</svg>`;

/** True when pasted text is a band cloud invite link or 8-character join code, not a local rehearsal host. */
export function isCloudInput(text) {
  const v = (text || '').trim();
  if (!v) return false;
  if (/^[A-Za-z0-9\s-]{8,12}$/.test(v) && !v.includes('/') && !v.includes('.')) return true;
  return /^(?:https?|prismix):\/\//i.test(v) && /[?&]t=[A-Za-z0-9_-]{16,128}(?:&|$)/.test(v);
}

/** True when pasted text looks like a local rehearsal host/link rather than a cloud invite or code. */
function looksLocal(text) {
  const v = (text || '').trim();
  if (!v || isCloudInput(v)) return false;
  if (/\/join(?:[?#]|$)/i.test(v) || /[?&]t=/i.test(v)) return false;
  return v.includes('://') || v.includes('.') || v.includes(':');
}

export function createCloud({ $, el, api, notice, fmt, onChange, onDownloaded, onVocals, onSignedIn, onListen, onLocalJoin, lookup }) {
  const state = { signedIn: false, host: '', defaultHost: '', band: { name: 'Band cloud', logo: '' }, songs: [], playing: null, local: new Set(), syncing: false };
  const audio = $('cloud-audio');

  const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const fileUrl = (id, rel) => `/api/cloud/files/${id}/${rel}`;

  async function refresh() {
    try { Object.assign(state, await api('/api/cloud')); } catch { state.signedIn = false; }
    state.songs = [];
    if (state.signedIn) {
      try { state.songs = (await api('/api/cloud/index')).songs; } catch (e) {
        if (/refused/i.test(e.message)) { state.signedIn = false; }
        notice(e.message);
      }
    }
    render();
  }

  const logoUrl = () => (state.band.logo ? `/${state.band.logo}` : '');
  const inCloud = new Set();

  // Older uploads may lack cover.jpg: fall back to the YouTube thumbnail instead of a blank box.
  function cover(s) {
    const img = el('img', { className: 'cloud-cover', alt: '', loading: 'lazy', src: fileUrl(s.id, 'cover.jpg') });
    img.addEventListener('error', () => { img.onerror = null; img.src = `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg`; }, { once: true });
    return img;
  }

  function render() {
    inCloud.clear();
    state.songs.forEach((s) => inCloud.add(s.id));
    const btn = $('cloud-btn');
    if (btn.dataset) btn.dataset.i = state.signedIn && state.band.logo ? '' : 'cloud';
    btn.replaceChildren(...(state.signedIn && state.band.logo ? [el('img', { className: 'band-logo', alt: '', src: logoUrl() })] : []),
      document.createTextNode(state.signedIn ? state.band.name : 'Band cloud sign-in'));
    const side = $('side-cloud');
    if (side) {
      side.dataset.icon ||= side.querySelector('svg').outerHTML;
      const label = side.querySelector('span');
      side.querySelector('svg, img').replaceWith(...(state.signedIn && state.band.logo ? [el('img', { className: 'side-avatar', alt: '', src: logoUrl() })] : [new DOMParser().parseFromString(side.dataset.icon, 'text/html').body.firstChild]));
      label.textContent = state.signedIn ? state.band.name : 'Band cloud';
    }
    $('cloud-title').textContent = state.band.logo ? `${state.band.name} cloud` : state.band.name;
    $('cloud-logo').hidden = !state.band.logo;
    $('cloud-logo').src = logoUrl();
    const sec = $('cloud-section');
    const only = state.songs.filter((s) => !state.local.has(s.id));
    sec.hidden = !state.signedIn || only.length === 0;
    if (!state.signedIn) stop();
    $('cloud-count').textContent = only.length ? `${only.length} song${only.length > 1 ? 's' : ''}` : '';
    $('cloud-list').replaceChildren(...only.map((s) => {
      const play = el('button', { className: 'btn small ghost', type: 'button', textContent: state.playing === s.id ? 'Pause' : 'Listen' });
      play.addEventListener('click', () => toggle(s));
      const get = el('button', { className: 'btn small', type: 'button', innerHTML: cloudIcon('down'), title: 'Download into your library', ariaLabel: 'Download into your library' });
      get.addEventListener('click', () => download(s, get));
      const del = el('button', { className: 'btn small ghost danger', type: 'button', textContent: '✕', title: 'Delete from the cloud', ariaLabel: 'Delete from the cloud' });
      del.addEventListener('click', () => remove(s));
      return el('li', { className: 'cloud-row' },
        cover(s),
        el('div', { className: 'cloud-text' },
          el('b', { textContent: s.title || s.id }),
          el('span', { className: 'muted', textContent: `${s.artist || ''} · ${fmt(s.duration)} · ${(s.bytes / 1048576).toFixed(1)} MB` })),
        play, get, del);
    }));
    const { up, down, voices } = plan();
    const sb = $('cloud-sync');
    sb.hidden = !state.signedIn;
    if (!state.syncing) sb.querySelector('span').textContent = up.length || down.length || voices.length ? `Sync${up.length ? ` ↑${up.length}` : ''}${down.length ? ` ↓${down.length}` : ''}${voices.length ? ` · Vocals ${voices.length}` : ''}` : 'In sync';
    onChange?.();
  }

  // Which library songs the cloud has, and the cloud button each library card shows.
  function setLocal(ids) {
    const next = new Set(ids);
    const same = next.size === state.local.size && [...next].every((i) => state.local.has(i));
    state.local = next;
    if (!same) render();
  }
  // The cloud button of one song, by where it lives: on this computer only → Upload (always visible);
  // on both → a green checked cloud (shown on hover); in the cloud only (a playlist entry) → Download.
  function mark(id) {
    if (!state.signedIn) return null;
    const local = lookup?.(id);
    const has = inCloud.has(id);
    if (!local && !has) return null;
    const song = state.songs.find((x) => x.id === id);
    const kind = !local ? 'get' : has ? 'on' : 'up';
    const b = el('button', { className: `pub ${kind}`, type: 'button', innerHTML: cloudIcon(kind === 'up' ? 'up' : kind === 'get' ? 'down' : 'check') });
    const qn = local?.item?.quality?.[local.model];
    const qs = qn === 'max' ? ' (Max quality stems)' : qn ? ` (stems at ${qn} quality, not Max)` : '';
    b.title = b.ariaLabel = kind === 'on' ? `In ${state.band.name}, click to delete it from there` : kind === 'up' ? `Upload to ${state.band.name}${qs}` : 'Download into your library';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (kind === 'up') publish(local.item, local.model, b);
      else if (kind === 'get' && song) download(song, b);
      else if (kind === 'on' && song) remove(song);
    });
    return b;
  }
  const badge = (item) => mark(item.id);

  function toggle(s) {
    if (state.playing === s.id) { stop(); render(); return; }
    audio.src = fileUrl(s.id, 'mix.m4a');
    audio.play().catch((e) => notice(`Cannot play: ${e.message}`));
    state.playing = s.id;
    $('cloud-now').textContent = s.title || s.id;
    $('cloud-player').hidden = false;
    render();
  }

  function stop() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    state.playing = null;
    $('cloud-player').hidden = true;
  }
  audio.addEventListener('ended', () => { state.playing = null; render(); });
  // Two things never sound at once: starting a cloud song (even from the audio bar's own button) pauses the library player.
  audio.addEventListener('play', () => onListen?.());

  // ── publishing and downloading: both are background jobs on the computer, polled until they settle ──
  async function runJob(path, body, onStep, every, cancelBtn) {
    const { job } = await post(path, body);
    if (cancelBtn) cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); cancelBtn.disabled = true; post(`/api/cloud/publish/${job}/cancel`).catch(() => {}); });
    for (;;) {
      const j = await api(`/api/cloud/publish/${job}`);
      onStep(j.state === 'running' && j.total ? `${j.done}/${j.total}` : '…');
      if (j.state === 'done') return j.result;
      if (j.state === 'error') throw new Error(j.error);
      await new Promise((r) => setTimeout(r, every));
    }
  }

  async function publish(item, model, button) {
    if (!state.signedIn) { openLogin(); return; }
    button.disabled = true;
    const cancel = el('button', { className: 'pub stop', type: 'button', textContent: '✕', title: 'Cancel the upload', ariaLabel: 'Cancel the upload' });
    button.after(cancel);
    try {
      await runJob('/api/cloud/publish', { videoId: item.id, model }, (t) => { button.textContent = t; }, 700, cancel);
      await refresh();
    } catch (e) { if (e.message !== 'Cancelled') notice(e.message); } finally { cancel.remove(); onChange?.(); }
  }

  /** Remove a song from the cloud for everyone, after a confirmation. */
  async function remove(s) {
    if (!confirm(`Delete "${s.title || s.id}" from ${state.band.name}? It disappears for the whole band.`)) return;
    try {
      await api(`/api/cloud/songs/${s.id}`, { method: 'DELETE' });
      if (state.playing === s.id) stop();
      await refresh();
    } catch (e) { notice(e.message); }
  }

  async function download(s, button) {
    button.disabled = true;
    try {
      await runJob('/api/cloud/download', { videoId: s.id }, (t) => { button.textContent = t; }, 500);
      await onDownloaded?.();
    } catch (e) { notice(e.message); button.disabled = false; render(); }
  }

  // ── sync everything: upload what the cloud lacks, download what this computer lacks (never a song already in the library) ──
  const syncVoices = (s) => runJob('/api/cloud/voices', { videoId: s.id, model: s.voiceCheck }, () => {}, 250);
  function plan() {
    const up = [...state.local].filter((id) => !inCloud.has(id));
    const down = state.songs.filter((s) => !state.local.has(s.id));
    const voices = state.songs.filter((s) => s.voiceCheck && state.local.has(s.id));
    return { up, down, voices };
  }

  // Only reconcile songs already on both sides. Never publish a new song here.
  let checkingVocals = false;
  async function syncSharedVocals(recheck = false) {
    if (checkingVocals || state.syncing || !state.signedIn) return;
    checkingVocals = true;
    const host = state.host;
    const active = () => state.signedIn && state.host === host && !state.syncing;
    try {
      const songs = recheck ? (await api('/api/cloud/index')).songs : state.songs;
      for (const song of songs) {
        if (!active()) return;
        if (!song.voiceCheck) continue; // the server checked local metadata and the cloud revision
        try {
          const result = await syncVoices(song);
          if (result?.downloaded) onVocals?.(song.id);
          if (result?.checked) delete song.voiceCheck;
        } catch (e) {
          console.warn('Vocal sync will retry', song.id, e.message);
        }
      }
      if (active()) { state.songs = songs; render(); }
    } catch (e) {
      console.warn('Cloud index unavailable, will retry', e.message);
    } finally {
      checkingVocals = false;
    }
  }

  async function syncAll() {
    if (state.syncing || !state.signedIn) return;
    try { state.songs = (await api('/api/cloud/index')).songs; }
    catch (e) { notice(e.message); return; }
    if (state.syncing || !state.signedIn) return;
    render();
    const { up, down, voices } = plan();
    const total = up.length + down.length + voices.length;
    if (!total) { notice(`Everything is in sync with ${state.band.name}`, 'ok'); return; }
    state.syncing = true;
    const btn = $('cloud-sync');
    btn.disabled = true;
    let n = 0, failed = 0;
    const step = () => { btn.querySelector('span').textContent = `Syncing ${Math.min(++n, total)}/${total}…`; };
    try {
      for (const id of up) {
        step();
        const l = lookup?.(id);
        if (!l) continue;
        try { await runJob('/api/cloud/publish', { videoId: id, model: l.model }, () => {}, 700); } catch (e) { failed++; if (e.message !== 'Cancelled') notice(`${l.item.title}: ${e.message}`); }
      }
      for (const song of voices) {
        step();
        try { await syncVoices(song); } catch (e) { failed++; notice(`${song.title || song.id}: ${e.message}`); }
      }
      for (const s of down) {
        step();
        if (state.local.has(s.id)) continue;
        try { await runJob('/api/cloud/download', { videoId: s.id }, () => {}, 500); } catch (e) { failed++; notice(`${s.title || s.id}: ${e.message}`); }
      }
    } finally {
      state.syncing = false;
      btn.disabled = false;
      await onDownloaded?.();
      notice(failed ? `Synced with ${failed} problem${failed > 1 ? 's' : ''}` : `Synced with ${state.band.name}`, failed ? 'error' : 'ok');
    }
  }
  $('cloud-sync').addEventListener('click', syncAll);

  // ── sign-in ──
  function openLogin() {
    $('cloud-err').textContent = '';
    $('cloud-invite-msg').textContent = '';
    $('cloud-invite-label').value = '';
    $('cloud-link').value = '';
    $('cloud-host').value = state.defaultHost || '';
    $('cloud-host-row').hidden = true;
    $('cloud-signed').hidden = !state.signedIn;
    $('cloud-form').hidden = state.signedIn;
    $('cloud-who').textContent = `${state.band.name} (${state.host})`;
    $('cloud-dialog').showModal();
  }
  $('cloud-btn').addEventListener('click', openLogin);
  $('cloud-close').addEventListener('click', () => $('cloud-dialog').close());
  // A typed code needs to know which cloud it is for; a link already carries the address.
  const isCode = (v) => /^[A-Za-z0-9\s-]{8,12}$/.test(v.trim()) && !v.includes('/') && !v.includes('.');
  $('cloud-link').addEventListener('input', (e) => { $('cloud-host-row').hidden = !isCode(e.target.value); });
  async function signIn(link, host = '') {
    await post('/api/cloud/login', { link, host: isCode(link) ? host : '' });
    await refresh();
    await onSignedIn?.(); // the band's playlists came with the sign-in
  }
  $('cloud-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('cloud-err');
    const raw = $('cloud-link').value.trim();
    if (onLocalJoin && looksLocal(raw)) {
      err.textContent = 'Connecting to local rehearsal…';
      try {
        await onLocalJoin(raw);
        $('cloud-link').value = '';
        $('cloud-dialog').close();
      } catch (x) { err.textContent = x.message; }
      return;
    }
    err.textContent = 'Checking…';
    try {
      await signIn(raw, $('cloud-host').value);
      $('cloud-link').value = '';
      $('cloud-dialog').close();
    } catch (x) { err.textContent = x.message; }
  });
  $('cloud-invite').addEventListener('click', async () => {
    const msg = $('cloud-invite-msg');
    msg.textContent = 'Making a link…';
    try {
      const { link } = await post('/api/cloud/invite', { label: $('cloud-invite-label').value.trim() });
      try { await navigator.clipboard.writeText(link); msg.textContent = 'Link copied. Send it to them: it lets them play and publish.'; } catch {
        msg.textContent = 'Copy this link and send it to them:';
        msg.append(el('input', { readOnly: true, value: link, onfocus: (e) => e.target.select() }));
      }
    } catch (x) { msg.textContent = x.message; }
  });
  $('cloud-code').addEventListener('click', async () => {
    const msg = $('cloud-invite-msg');
    msg.textContent = 'Making a code…';
    try {
      const { code } = await post('/api/cloud/invite', { label: $('cloud-invite-label').value.trim(), kind: 'code' });
      msg.textContent = `Code for ${state.host}: `;
      msg.append(el('b', { textContent: code }), ' works once, for a week. Tell it to them; they type it in the sign-in.');
    } catch (x) { msg.textContent = x.message; }
  });
  $('cloud-out').addEventListener('click', async () => {
    if (!confirm(`Sign out of ${state.band?.name || 'the band cloud'}? Songs already downloaded stay on this computer.`)) return;
    await post('/api/cloud/logout');
    $('cloud-dialog').close();
    await refresh();
  });

  /** Pulls one song from the band cloud into the library; false when it is not signed in or the song is not there. */
  async function fetchSong(id) {
    if (!state.signedIn) await refresh();
    if (!state.signedIn || !state.songs.some((s) => s.id === id)) return false;
    await runJob('/api/cloud/download', { videoId: id }, () => {}, 500);
    await onDownloaded?.();
    return true;
  }

  /** Download only missing members of the selected playlist, in playlist order. */
  async function downloadMany(items, progress) {
    if (state.syncing) throw new Error('A cloud sync is already running.');
    if (!state.signedIn) throw new Error('Sign in to the band cloud first.');
    state.syncing = true;
    $('cloud-sync').disabled = true;
    try {
      const { songs } = await api('/api/cloud/index');
      const available = new Set(songs.map((song) => song.id));
      const selected = new Set(items.map((item) => item.id));
      const checks = songs.filter((s) => selected.has(s.id) && s.voiceCheck && lookup(s.id));
      const missing = [...selected].filter((id) => !lookup(id));
      const ids = missing.filter((id) => available.has(id));
      const errors = [];
      let done = 0;
      for (const [i, id] of ids.entries()) {
        progress(i + 1, ids.length + checks.length);
        try {
          await runJob('/api/cloud/download', { videoId: id }, () => {}, 500);
          done++;
        } catch (e) {
          errors.push((items.find((item) => item.id === id)?.title || id) + ': ' + e.message);
        }
      }
      let updated = 0;
      for (const [i, song] of checks.entries()) {
        progress(ids.length + i + 1, ids.length + checks.length);
        try { if ((await syncVoices(song))?.changed) updated++; }
        catch (e) { errors.push((song.title || song.id) + ': ' + e.message); }
      }
      return { done, updated, unavailable: missing.length - ids.length, errors };
    } finally {
      state.syncing = false;
      $('cloud-sync').disabled = false;
      await onDownloaded?.();
    }
  }

  /** Uploads these library songs that the cloud lacks, one after another; resolves with how many went up. */
  async function publishMany(ids) {
    let sent = 0;
    for (const id of ids) {
      const l = lookup?.(id);
      if (!l || inCloud.has(id)) continue;
      try { await runJob('/api/cloud/publish', { videoId: id, model: l.model }, () => {}, 700); sent++; } catch (e) { if (e.message !== 'Cancelled') notice(`${l.item.title}: ${e.message}`); }
    }
    await refresh();
    return sent;
  }

  return { refresh, signIn, syncSharedVocals, stop: () => { if (state.playing) { stop(); render(); } }, publish, publishMany, downloadMany, badge, mark, setLocal, fetchSong, has: (id) => inCloud.has(id), get signedIn() { return state.signedIn; }, get listening() { return !!state.playing && !audio.paused; } };
}
