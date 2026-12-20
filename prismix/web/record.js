// Record a part: play a MIDI keyboard or MIDI guitar along with the song and keep the take as a part of the Tabs view and as a stem,
// or sing or play into the microphone and keep the take as a stem. Takes are the user's own: they can be deleted, the song's own stems cannot.
// The app server reads the MIDI port (the window has no Web MIDI) and stamps every note with its own clock; the page turns
// that stamp into the heard song position the same way rehearsal follow does, so the notes land on the bars they were played in.
// The microphone is read inside the player's own audio context, so its samples and the song share one clock.

const $ = (id) => document.getElementById(id);
const STEM = { guitar: 'guitar', keys: 'piano' }; // the stem that is silenced while its instrument is played live
const MIC = new Set(['voice', 'mic']); // takes from the microphone; the others come from a MIDI instrument
const TRIM = 'rec:delay'; // ms the microphone take is moved earlier (an interface's own delay is not reported by every browser)
const isVoice = (n) => n === 'vocals' || n.startsWith('vocals_');

/** 16-bit mono WAV of float samples. */
export function wavOf(chunks, rate) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true);
  out.setUint16(22, 1, true); out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  str(36, 'data'); out.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) out.setInt16(o, Math.round(Math.max(-1, Math.min(1, c[i])) * 32767), true);
  return new Blob([out], { type: 'audio/wav' });
}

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

export function createRecorder({ player, api, notice, onTab, onStems, current }) {
  let ws = null;
  let samples = [];
  let sync = 0;
  let take = null; // { kind, events, started }
  let ports = [];
  let open = '';
  let wantPort = '';
  let mic = null; // the microphone while a take is running: { stream, node, src, chunks, start, rate, latency }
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
    const m = MIC.has($('rec-kind-pick').value);
    $('rec-go').disabled = !m && !open;
    $('rec-mic-note').hidden = !m;
    $('rec-trim-row').hidden = !m;
    $('rec-stem-row').hidden = m;
    if (m) el.textContent = 'Microphone. Use headphones, or the song leaks into the take';
  }

  const bar = () => $('rec-bar');
  function paintBar() { $('rec-count').textContent = take && MIC.has(take.kind) ? `${take.count} s` : `${take?.count || 0} note${take?.count === 1 ? '' : 's'}`; }

  async function openMic() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    try {
      const ctx = player.ctx;
      await ctx.audioWorklet.addModule(new URL('./rec-worklet.js', import.meta.url));
      const node = new AudioWorkletNode(ctx, 'rec-tap', { numberOfOutputs: 0 });
      const src = ctx.createMediaStreamSource(stream);
      const m = { stream, node, src, chunks: [], start: null, rate: ctx.sampleRate, latency: (stream.getAudioTracks()[0]?.getSettings?.().latency || 0) + (ctx.baseLatency || 0) };
      node.port.onmessage = (e) => {
        if (!m.start) {
          const ts = ctx.getOutputTimestamp?.();
          const perf = ts && ts.performanceTime > 0 ? ts.performanceTime + (e.data.t - ts.contextTime) * 1000 : performance.now() + (e.data.t - ctx.currentTime) * 1000;
          m.start = player.positionHeardAt(perf); // the song second the first sample was sung at
        }
        m.chunks.push(e.data.data);
        if (take) { take.count = Math.round((m.chunks.length * 4096) / m.rate); paintBar(); }
      };
      src.connect(node);
      return m;
    } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; }
  }

  function closeMic(m) {
    try { m.src.disconnect(); m.node.disconnect(); } catch { /* the context is gone */ }
    m.stream.getTracks().forEach((t) => t.stop());
  }

  async function start(kind) {
    const c = current();
    if (!c?.id || !player.ctx) { notice('Open a song first'); return; }
    take = { kind, events: [], count: 0, id: c.id, model: c.model, muted: null, name: $('rec-name').value.trim() };
    if (MIC.has(kind)) {
      if (!navigator.mediaDevices?.getUserMedia) { take = null; notice('This window cannot use the microphone'); return; }
      try { mic = await openMic(); } catch (e) { take = null; notice(e?.name === 'NotAllowedError' ? 'The microphone is not allowed: allow it for Prismix in the system settings' : `Could not open the microphone: ${e.message}`); return; }
      if (kind === 'voice') take.silenced = player.stems.filter((s) => isVoice(s.name)).map((s) => { const was = s.muted; player.setMuted(s.name, true); return [s.name, was]; }); // you are the singer now
    } else {
      const stem = STEM[kind] && player.stems.find((s) => s.name === STEM[kind]);
      if (stem) { take.muted = stem.muted; player.setMuted(stem.name, true); } // you are the guitarist, or the pianist, now
    }
    $('rec-kind').textContent = kind === 'keys' ? 'keys' : kind === 'voice' ? 'voice' : kind === 'mic' ? 'microphone' : kind;
    paintBar();
    bar().hidden = false;
    $('sources').close();
    if (!player.playing) await player.play();
  }

  async function saveMic(t, m) {
    const chunks = m.chunks;
    if (!chunks.length || m.start == null) { notice('Nothing was recorded', 'info'); return; }
    const trim = (Number(localStorage.getItem(TRIM)) || 0) / 1000;
    const offset = m.start - m.latency - trim;
    const q = new URLSearchParams({ kind: t.kind, label: t.name, offset: offset.toFixed(3) });
    try {
      await api(`/api/recordings/${t.id}/${t.model}?${q}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wavOf(chunks, m.rate) });
      notice('Your recording is a stem of the song now. Delete it from its row in the mixer if you do not want it.', 'ok');
      onStems(t.id, t.model);
    } catch (e) { notice(e.message); }
  }

  async function finish() {
    const t = take;
    take = null;
    bar().hidden = true;
    if (!t) return;
    if (MIC.has(t.kind)) {
      const m = mic;
      mic = null;
      for (const [n, was] of t.silenced || []) if (!was) player.setMuted(n, false);
      if (m) { closeMic(m); await saveMic(t, m); }
      return;
    }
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
    } catch (e) { notice(e.message); return; }
    if ($('rec-stem').checked) {
      try {
        await api(`/api/recordings/${t.id}/${t.model}/midi`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: t.kind, label: t.name, notes: notes.map((n) => [n.pitch, +n.a.toFixed(3), +n.b.toFixed(3)]) }),
        });
        onStems(t.id, t.model);
      } catch (e) { notice(`The part was kept, but not as a stem: ${e.message}`); }
    }
  }

  $('rec-go').addEventListener('click', () => start($('rec-kind-pick').value));
  $('rec-kind-pick').addEventListener('change', paint);
  $('rec-trim').value = localStorage.getItem(TRIM) || '0';
  $('rec-trim').addEventListener('change', () => { const v = Math.max(-500, Math.min(500, Number($('rec-trim').value) || 0)); $('rec-trim').value = String(v); try { localStorage.setItem(TRIM, String(v)); } catch { /* private mode */ } });
  $('rec-stop').addEventListener('click', () => { player.pause(); finish(); });
  $('rec-port').addEventListener('change', (e) => { wantPort = e.target.value; ws?.send(JSON.stringify({ type: 'use', port: wantPort })); });
  player.addEventListener('state', () => { if (take && !player.playing) finish(); }); // the song ended or was paused: the take is over
  $('sources').addEventListener('close', () => { if (!take) disconnect(); });
  return { listen: () => { connect(); paint(); } };
}
