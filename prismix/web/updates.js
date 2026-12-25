// App updates on the band page. The desktop window lives here while it is joined to a host, away from the main menu and its update
// controls, so a new version is announced with a card. `/api/update` and `/api/version` are always answered by this computer.
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const LIVE = { downloading: 'Downloading', installing: 'Installing', restarting: 'Restarting' };
const EVERY = 2 * 60 * 1000;

/** Is version `a` newer than `b`? */
export function newer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).replace(/^v/, '').split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The newest release on GitHub against the running version, for an app that cannot update itself (iOS). */
export async function newestRelease(current) {
  const r = await fetch('https://api.github.com/repos/rsx-xxx/prismix/releases/latest');
  if (!r.ok) throw new Error(r.statusText);
  const version = String((await r.json()).tag_name || '').replace(/^\D*/, '');
  return { version, newer: newer(version, current) };
}

export function watchUpdates({ fetch, notice, onVersion }) {
  const title = el('b'), text = el('span'), no = el('button', { type: 'button', className: 'btn small', textContent: 'Later' });
  const go = el('a', { className: 'btn small primary' });
  no.dataset.i = 'x';
  go.dataset.i = 'download';
  const card = el('aside', { className: 'upd-card', role: 'status', hidden: true }, title, text, el('div', {}, no, go));
  document.body.append(card);
  let timer = 0, current = null, asked = false;
  const later = (v) => `upd-later-${v}`;
  const json = async (path, opts) => {
    const r = await fetch(path, opts);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.detail || r.statusText), { status: r.status });
    return body;
  };
  json('/api/version').then((v) => onVersion(v.version)).catch(() => { /* the label is optional */ });

  const show = (u) => {
    current = u;
    const live = u.state in LIVE;
    if (!u.available || (!live && !asked && sessionStorage.getItem(later(u.latest)))) { card.hidden = true; return; }
    const ready = u.state === 'ready';
    title.textContent = ready ? `Prismix ${u.latest} is ready` : `Prismix ${u.latest} is available`;
    text.textContent = u.state === 'error' ? 'The update failed. Download it from the release page.'
      : live ? `${LIVE[u.state]} · ${Math.round((u.percent ?? 0) * 100)}%`
        : ready && u.waiting ? `It can be installed after Prismix stops ${u.waiting}.`
          : ready ? 'Install it and Prismix restarts by itself.' : 'A newer version is out.';
    const link = !u.installable || u.state === 'error';
    go.textContent = link ? 'Download' : ready ? 'Install update' : 'Update';
    if (link) { go.href = u.download || u.url; go.target = '_blank'; go.rel = 'noopener'; } else { go.removeAttribute('href'); go.removeAttribute('target'); }
    go.role = link ? null : 'button';
    go.tabIndex = 0;
    go.hidden = live || (ready && !!u.waiting);
    no.hidden = live;
    card.hidden = false;
  };
  const poll = async () => {
    clearTimeout(timer);
    let wait = EVERY;
    try {
      const u = await json('/api/update');
      show(u);
      if (u.state in LIVE) wait = 800; else if (u.available) wait = 10000;
    } catch { if (current?.state in LIVE) wait = 1000; } // the app is restarting itself
    timer = setTimeout(poll, wait);
  };
  const install = async () => {
    try {
      await json(current.state === 'ready' ? '/api/update/restart' : '/api/update/install', { method: 'POST' });
      asked = true;
    } catch (e) { notice(e.message); }
    poll();
  };
  go.addEventListener('click', () => { if (!go.hasAttribute('href')) install(); });
  go.addEventListener('keydown', (e) => { if (!go.hasAttribute('href') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); install(); } });
  no.addEventListener('click', () => { asked = false; sessionStorage.setItem(later(current.latest), '1'); card.hidden = true; });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });
  poll();

  return {
    /** Asked for by the player: look now, and say what was found. */
    async check() {
      notice('Checking for updates…');
      try {
        const u = await json('/api/update/check', { method: 'POST' });
        if (u.failed) throw new Error('offline');
        asked = true;
        show(u);
        notice(u.available ? `Prismix ${u.latest} is available` : `Prismix ${u.current} is the latest version`);
      } catch { notice('Could not reach GitHub to check for updates'); }
    },
  };
}
