// Record a part: play a MIDI keyboard or MIDI guitar along with the song and keep the take as a part of the Tabs view.
// The app server reads the MIDI port (the window has no Web MIDI) and stamps every note with its own clock; the page turns
// that stamp into the heard song position the same way rehearsal follow does, so the notes land on the bars they were played in.

const $ = (id) => document.getElementById(id);
const STEM = { guitar: 'guitar', keys: 'piano' }; // the stem that is silenced while its instrument is played live

/** Pair note-ons with their note-offs: [{pitch, a, b}] in song seconds. A note still held when the take ends stops there. */
export function pairNotes(events, end) {
  const held = new Map();
  const out = [];
  for (const e of events) {
    const k = `${e.ch}:${e.n}`;
    if (e.on) {
      if (held.has(k)) out.push({ pitch: e.n, a: held.get(k), b: e.pos });
      held.set(k, e.pos);
    } else if (held.has(k)) {
      out.push({ pitch: e.n, a: held.get(k), b: e.pos });
      held.delete(k);
    }
  }
  for (const [k, a] of held) out.push({ pitch: Number(k.split(':')[1]), a, b: Math.max(end, a + 0.1) });
  return out.filter((n) => n.b > n.a).sort((x, y) => x.a - y.a);
}

export function createRecorder({ player, api, notice, onTab, current }) {
  let ws = null;
  let samples = [];
  let sync = 0;
  let take = null; // { kind, events, started }
  let ports = [];
  let open = '';
  let wantPort = '';
  const offset = () => (samples.length ? samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset : null);

  function connect() {
    if (ws) return;
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/midi`);
    ws.onopen = () => {
      samples = [];
      let n = 0;
      const ping = () => ws?.readyState === 1 && ws.send(JSON.stringify({ type: 'ping', c: performance.now() }));
      clearInterval(sync);
      sync = setInterval(() => { ping(); if (++n === 12) { clearInterval(sync); sync = setInterval(ping, 15000); } }, 60);
      ws.send(JSON.stringify({ type: 'raw', on: true }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'pong') {
        const now = performance.now();
        samples.push({ rtt: now - m.c, offset: m.s - (m.c + (now - m.c) / 2) });
        if (samples.length > 16) samples.shift();
      } else if (m.type === 'ports') {
        ports = m.ports;
        open = m.open;
        if (!open && ports.length) { const pick = ports.includes(wantPort) ? wantPort : ports[0]; ws.send(JSON.stringify({ type: 'use', port: pick })); }
        paint();
      } else if (m.type === 'note' && take) {
        const o = offset();
        if (o == null) return;
        const pos = player.positionHeardAt(m.s - o);
        take.events.push({ on: m.on, n: m.n, ch: m.ch, pos });
        if (m.on) { take.count += 1; paintBar(); }
      }
    };
    ws.onclose = () => { clearInterval(sync); ws = null; ports = []; open = ''; paint(); if (take) finish(); };
  }

  function disconnect() { try { ws?.close(); } catch { /* gone */ } }

  function paint() {
    const el = $('rec-status');
    if (!el) return;
    el.textContent = !ws ? 'Not listening' : open ? `Listening to ${open}` : ports.length ? 'Choose the instrument’s MIDI port' : 'No MIDI instrument found. Plug it in and switch it on.';
    const sel = $('rec-port');
    sel.replaceChildren(...ports.map((p) => Object.assign(document.createElement('option'), { value: p, textContent: p, selected: p === open })));
    sel.hidden = ports.length < 2;
    $('rec-go').disabled = !open;
  }

  const bar = () => $('rec-bar');
  function paintBar() { $('rec-count').textContent = `${take?.count || 0} note${take?.count === 1 ? '' : 's'}`; }

  async function start(kind) {
    const c = current();
    if (!c?.id || !player.ctx) { notice('Open a song first'); return; }
    take = { kind, events: [], count: 0, id: c.id, muted: null };
    const stem = STEM[kind] && player.stems.find((s) => s.name === STEM[kind]);
    if (stem) { take.muted = stem.muted; player.setMuted(stem.name, true); } // you are the guitarist, or the pianist, now
    $('rec-kind').textContent = kind === 'keys' ? 'keys' : kind;
    paintBar();
    bar().hidden = false;
    $('sources').close();
    if (!player.playing) await player.play();
  }

  async function finish() {
    const t = take;
    take = null;
    bar().hidden = true;
    if (!t) return;
    const stem = STEM[t.kind] && player.stems.find((s) => s.name === STEM[t.kind]);
    if (stem && t.muted === false) player.setMuted(stem.name, false);
    const notes = pairNotes(t.events, player.position).filter((n) => n.a >= 0);
    if (!notes.length) { notice('Nothing was played, so no part was added', 'info'); return; }
    try {
      const tab = await api(`/api/tabdata/${t.id}/record`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: t.kind, name: $('rec-name').value.trim(), notes: notes.map((n) => [n.pitch, +n.a.toFixed(3), +n.b.toFixed(3)]) }),
      });
      const key = Object.keys(tab.tracks).filter((k) => tab.tracks[k].source === 'recorded').pop();
      notice(`Recorded ${notes.length} notes as a ${t.kind} part. Open it in the Tabs view; Edit changes anything you want.`, 'ok');
      onTab(t.id, key);
    } catch (e) { notice(e.message); }
  }

  $('rec-go').addEventListener('click', () => start($('rec-kind-pick').value));
  $('rec-stop').addEventListener('click', () => { player.pause(); finish(); });
  $('rec-port').addEventListener('change', (e) => { wantPort = e.target.value; ws?.send(JSON.stringify({ type: 'use', port: wantPort })); });
  player.addEventListener('state', () => { if (take && !player.playing) finish(); }); // the song ended or was paused: the take is over
  $('sources').addEventListener('close', () => { if (!take) disconnect(); });
  return { listen: () => { connect(); paint(); } };
}
