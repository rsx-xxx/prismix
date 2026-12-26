// Multi-stem player with two engines that share one clock. At normal tempo and key the stems play as plain
// AudioBufferSources: no DSP, sample-locked, cheap enough for any phone. Once tempo or key changes, one Signalsmith
// Stretch node per stem (WASM phase-vocoder with formant handling) takes over so the two move independently without
// the "robot" artefacts of naive resampling. Its copy of the audio is only made while it is needed.
import SignalsmithStretch from './vendor/SignalsmithStretch.mjs';
import { normalizeSkips, skipRangeAt, songStart } from './skips.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class StemPlayer extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.stems = []; // {name, node, gain, volume, muted, solo}
    this.duration = 0;
    this.tempo = 1;
    this.semitones = 0;
    this.chordLock = true; // locked: chords and tab follow the audio's key; unlocked: only chordKey moves them
    this.chordKey = 0; // unlocked: the key the chords and tab are read in (semitones from the original); the sound does not move
    this.cents = 0;
    this.formants = false;
    this.loop = null; // {a, b} seconds
    this.skips = []; // [{s, e}] stretches playback jumps over, in song seconds
    this.following = false; // rehearsal follow: the stretch engine stays on so the rate can track a live drummer
    this.playing = false;
    this._anchor = { pos: 0, t: 0 }; // input position `pos` is heard at context time `t`
    this._latency = 0.1;
    this._nudge = 1; // tiny speed correction that keeps a phone in step with the host
    this._rate = 1; // speed of the engine that is actually sounding (tempo only once the stretch engine runs)
    this._engine = null; // 'direct' | 'stretch' while playing
    this._stretchOk = false;
    this._raf = 0;
  }

  /**
   * Fetch + decode every stem. onProgress(fraction 0..1). With `needed(name)` only those stems are loaded and the rest follow when they are
   * first made audible: a decoded stem takes about 85 MB, and a phone that runs out of memory kills the page.
   */
  async load(meta, baseUrl, onProgress = () => {}, { needed = null } = {}) {
    this.dispose();
    this._lazy = !!needed;
    this._base = baseUrl;
    this._abort = new AbortController();
    this.meta = meta;
    this.duration = meta.duration;
    this.ctx = new AudioContext({ sampleRate: meta.sampleRate, latencyHint: 'playback' });
    const ctx = this.ctx;
    // A context the OS suspended mid-song (call, lock screen) is woken as soon as we are visible again.
    this._wakeUp = () => { if (this.playing && ctx.state !== 'running' && !document.hidden) ctx.resume().catch(() => {}); };
    ctx.addEventListener('statechange', this._wakeUp);
    document.addEventListener('visibilitychange', this._wakeUp);
    this.master = this.ctx.createGain(); // user volume
    this.out = this.ctx.createGain(); // silences this device when another one plays the room's sound
    this.out.gain.value = this.held ? 0 : 1;
    this.out.connect(this.ctx.destination);
    if (this.sinkId) ctx.setSinkId?.(this.sinkId).catch(() => { this.sinkId = ''; });
    this.master.connect(this.out);
    this.duck = this.ctx.createGain(); // short fades around seek/pause to avoid clicks
    this.duck.connect(this.master);

    // Per stem: bytes fetched / bytes expected (9/10 of its share), then decoding (the last 1/10). A stem whose size is
    // unknown (chunked or relayed responses carry no Content-Length) is guessed from its siblings, and never reads 100% before it is done.
    const wanted = meta.stems.filter((s) => !needed || needed(s.name));
    const parts = new Map(wanted.map((s) => [s, { loaded: 0, total: 0, done: false, decoded: false }]));
    const report = () => {
      const all = [...parts.values()];
      const known = all.map((x) => x.total).filter((t) => t > 0);
      const guess = known.length ? known.reduce((x, y) => x + y, 0) / known.length : Math.max(1, (meta.duration || 200) * 32000);
      let sum = 0;
      for (const x of all) sum += x.decoded ? 1 : (x.done ? 1 : Math.min(x.loaded / (x.total || guess), 0.97)) * 0.9;
      onProgress(all.length ? sum / all.length : 1);
    };
    report();

    const stems = await Promise.all(meta.stems.map(async (s) => {
      const part = parts.get(s);
      const buf = part ? await this._fetchStem(s, part, report) : null;
      const gain = ctx.createGain();
      gain.connect(this.duck);
      return { name: s.name, file: s.file, buf, node: null, gain, src: null, volume: 1, muted: s.name === 'vocals' || s.name.startsWith('vocals_'), solo: false }; // vocals start silent: the band plays them
    }));
    if (ctx !== this.ctx) throw new DOMException('Another song was opened', 'AbortError');
    this.stems = stems;

    this._latency = 0.1; // settled by the first stretch preparation
    this._anchor = { pos: 0, t: this.ctx.currentTime };
    this._tick();
  }

  async _fetchStem(s, part = {}, report = () => {}) {
    const ctx = this.ctx;
    const res = await fetch(`${this._base}/${s.file}`, { signal: this._abort.signal });
    if (!res.ok) throw new Error(`Could not load ${s.name} (${res.status})`);
    // Content-Length of an encoded response is the compressed size, not what the reader yields: only trust plain bodies.
    part.total = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length')) || 0;
    part.loaded = 0;
    const reader = res.body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      part.loaded += value.length;
      report();
    }
    part.done = true;
    report();
    const decode = async () => ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
    // one at a time on a phone: decoding them all at once peaks at several times the memory
    const buf = this._lazy ? await (this._decoding = (this._decoding || Promise.resolve()).catch(() => {}).then(decode)) : await decode();
    part.decoded = true;
    report();
    return buf;
  }

  /** Load what became audible but was left out by load(); it joins in at the right place. Cheap to call often: a failed load is retried. */
  fillMissing() {
    if (!this._lazy || !this.ctx) return;
    for (const s of this.stems) if (!s.buf && !s.loading && this.isAudible(s) && performance.now() >= (s.retryAt || 0)) this._fill(s);
  }

  async _fill(s) {
    const ctx = this.ctx;
    s.loading = true;
    try {
      const buf = await this._fetchStem(s);
      if (ctx !== this.ctx) return;
      s.buf = buf;
      if (this._stretchOk) {
        await this._feed(s);
        if (ctx !== this.ctx) return;
        s.live = false;
        this._syncStretch();
      } else if (this._engine === 'direct') {
        const t = Math.max(ctx.currentTime + 0.03, this._anchor.t);
        this._startStem(s, t, this._positionAt(t));
      }
    } catch { s.retryAt = performance.now() + 5000; } finally { s.loading = false; }
  }

  /** Seconds between the audio graph and the speakers (large on Bluetooth), as far as the browser reports it. */
  get outLatency() {
    const c = this.ctx;
    return c ? Math.min(0.6, (c.outputLatency || 0) + (c.baseLatency || 0)) : 0;
  }

  get position() {
    if (!this.ctx) return 0;
    return this._positionAt(this.ctx.currentTime);
  }

  _positionAt(t) {
    const { pos, t: t0 } = this._anchor;
    if (!this.playing) return pos;
    let p = pos + Math.max(0, t - t0) * this._rate;
    if (this.loop && p >= this.loop.b) {
      const len = this.loop.b - this.loop.a;
      p = this.loop.a + ((p - this.loop.a) % len);
    }
    return clamp(p, 0, this.duration);
  }

  /** For anything that must sound with the music (a metronome): the song position heard at audio time `t`, and how fast the song moves. */
  heardPosition(t) { return this._positionAt(t); }
  get speed() { return this._rate; }
  /** Where the song is heard: position `pos` sounds at audio time `t`, moving at `rate`; with the loop it wraps in. */
  get clock() { return { pos: this._anchor.pos, t: this._anchor.t, rate: this._rate, playing: this.playing, loop: this.loop }; }

  /** True while the stretch engine is being prepared: the clock runs, but nothing is heard. */
  get preparing() { return this.playing && this._engine === 'prep'; }

  get pitch() { return this.semitones + this.cents / 100; }

  _each(fn) { this.stems.forEach((s) => s.node && fn(s.node, s)); }

  /** Run the stretch node of every stem that can be heard; muted ones stay idle, since each running node costs real DSP. */
  _scheduleStretch(params) {
    this._each((n, s) => {
      s.live = this.isAudible(s);
      if (s.live) n.schedule(params); else n.stop();
    });
  }

  _idleStretch(when) { this._each((n, s) => { n.stop(when); s.live = false; }); }

  /** A stem became audible or silent while the stretch engine is running: start or park its node to match. */
  _syncStretch() {
    if (!this.playing || this._engine !== 'stretch') return;
    const now = this.ctx.currentTime;
    const t = now + this._latency;
    this._each((n, s) => {
      const audible = this.isAudible(s);
      if (audible && !s.live) {
        n.schedule({ ...this._params(), output: t, input: this._positionAt(t), active: true });
        s.live = true;
      } else if (!audible && s.live) {
        n.stop(now + 0.06); // after the gain has faded out
        s.live = false;
      }
    });
  }

  _params() {
    return {
      rate: this.tempo * this._nudge,
      semitones: this.pitch,
      formantCompensation: this.formants,
      loopStart: this.loop ? this.loop.a : 0,
      loopEnd: this.loop ? this.loop.b : 0,
    };
  }

  get _needsStretch() { return this.tempo !== 1 || this.pitch !== 0 || this.following; }

  /** Hand each stem to the stretch engine (copies the audio one stem at a time to keep peak memory low). */
  _prepStretch() {
    if (this._stretchOk) return Promise.resolve();
    this._prep ??= (async () => {
      for (let s; (s = this.stems.find((x) => x.buf && !x.fed));) await this._feed(s);
      this._latency = (await this.stems.find((s) => s.node)?.node.latency()) || 0.1;
      this._stretchOk = true;
    })().finally(() => { this._prep = null; });
    return this._prep;
  }

  async _feed(s) {
    if (!s.node) { // the WASM engine is only instantiated once tempo or key is first changed
      // No live input: an unconnected input is sometimes a block of silence, and the
      // stretcher then drops the pitched buffer so the original key plays instead.
      s.node = await SignalsmithStretch(this.ctx, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      s.node.connect(s.gain);
      s.node.stop(); // idle until scheduled
    }
    const chans = [0, 1].map((c) => {
      const out = new Float32Array(s.buf.length);
      s.buf.copyFromChannel(out, Math.min(c, s.buf.numberOfChannels - 1));
      return out;
    });
    s.fed = true;
    await s.node.addBuffers(chans, chans.map((c) => c.buffer));
  }

  _dropStretch() {
    if (!this._stretchOk) return;
    this._stretchOk = false;
    for (const s of this.stems) { s.fed = false; try { s.node?.dropBuffers(); } catch { /* node gone */ } }
  }

  _startDirect(t, pos) { for (const s of this.stems) if (s.buf) this._startStem(s, t, pos); }

  _startStem(s, t, pos) {
    const lp = this.loop;
    const src = this.ctx.createBufferSource();
    src.buffer = s.buf;
    src.playbackRate.value = this._nudge;
    if (lp) { src.loop = true; src.loopStart = lp.a; src.loopEnd = lp.b; }
    src.connect(s.gain);
    src.start(t, lp && (pos < lp.a || pos >= lp.b) ? lp.a : pos);
    s.src = src;
    s.startedAt = t;
  }

  _stopDirect(when) {
    const now = this.ctx.currentTime;
    for (const s of this.stems) {
      const src = s.src;
      if (!src) continue;
      s.src = null;
      const started = s.startedAt ?? now;
      // A source whose start is still ahead of `when` ignores stop() and then
      // plays the original key under the pitched stems. Disconnect it instead.
      try {
        if (started > now && when <= started) src.disconnect();
        else src.stop(Math.max(when, now));
      } catch { try { src.disconnect(); } catch { /* already gone */ } }
      src.onended = () => { try { src.disconnect(); } catch { /* already gone */ } };
    }
  }

  /** Make the sounding engine match tempo/key/loop, without a gap: the old one ends exactly where the new one begins. */
  _retune() {
    if (!this.ctx) return;
    const stretch = this._needsStretch;
    if (stretch && !this._stretchOk) {
      this._prepStretch().then(() => this._retune(), () => this._stretchFailed());
      if (this.playing) {
        // The new key is not ready yet. A key change must never be heard as the original key for a few seconds and then
        // jump, so the stems go quiet instead; the clock keeps running and the stretch engine joins at the right place.
        if (this._engine === 'direct') {
          const t = this.ctx.currentTime + 0.02;
          this._anchor = { pos: this._positionAt(t), t };
          this._stopDirect(t);
          this._engine = 'prep';
          this._rate = 1;
        }
        return;
      }
    }
    if (!this.playing) { this._rate = stretch && this._stretchOk ? this.tempo : 1; return; }
    const t = this.ctx.currentTime + 0.02;
    const pos = this._positionAt(t);
    this._anchor = { pos, t };
    this._nudge = 1;
    if (stretch) {
      this._stopDirect(t);
      this._rate = this.tempo;
      this._engine = 'stretch';
      const params = { ...this._params(), output: t, input: pos, active: true };
      this._scheduleStretch(params);
    } else {
      this._idleStretch(t);
      this._stopDirect(t);
      this._rate = 1;
      this._engine = 'direct';
      this._startDirect(t, pos);
      this._dropStretch();
    }
  }

  /** The stretch engine could not be prepared (out of memory on a phone): fall back to the original sound and say so, never keep a key that is not heard. */
  _stretchFailed() {
    this.tempo = 1; this.semitones = 0; this.cents = 0; this.following = false;
    this._retune();
    this._emit('tune');
  }

  /** Resume a suspended context (autoplay policy, phone call, background); false if it stays blocked. */
  async _wake() {
    const ctx = this.ctx;
    if (ctx.state === 'running') return true;
    await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    return ctx.state === 'running';
  }

  /**
   * Start playing. `at` is the audio-graph time (as heardAt() gives it) at which the current position must sound: it lines
   * the music up with an outside beat such as the end of a count-in. If that moment is already too close, the start moves on to match.
   * `from(delay)` is asked at the last moment for the position to sound `delay` seconds later (null: do not start after all): waking the
   * audio or preparing the stretch engine can take seconds, and something else has kept playing meanwhile.
   */
  async play(opts = {}) {
    if (!this.ctx || this.playing || (opts.from && this._starting)) return;
    if (opts.from) this._starting = true;
    try { await this._play(opts); } finally { if (opts.from) this._starting = false; }
  }

  async _play({ at = null, from = null }) {
    const ctx = this.ctx;
    if (this._needsStretch) await this._prepStretch().catch(() => this._stretchFailed());
    if (!(await this._wake()) || ctx !== this.ctx || this.playing) return this._emit('blocked'); // never claim to play while silent
    if (this._anchor.pos >= this.duration - 0.05) this._anchor.pos = this.loop?.a ?? 0;
    if (at == null && !this.loop) this._anchor.pos = skipRangeAt(this.skips, this._anchor.pos)?.e ?? this._anchor.pos; // not a blip of the skipped part first
    if (this._anchor.pos >= this.duration - 0.05) this._anchor.pos = songStart(this.skips); // it was cued in a skipped ending
    const stretch = this._needsStretch && this._stretchOk;
    let t = ctx.currentTime + (stretch ? this._latency : 0.05);
    let pos = this._anchor.pos;
    if (at != null) {
      if (at >= t) t = at;
      else pos = clamp(pos + (t - at) * (stretch ? this.tempo : 1), 0, this.duration);
    }
    if (from) {
      const p = from(t - ctx.currentTime);
      if (p == null) return;
      pos = clamp(p, 0, this.duration);
    }
    this._nudge = 1;
    this.duck.gain.cancelScheduledValues(ctx.currentTime);
    this.duck.gain.setValueAtTime(0, ctx.currentTime);
    this.duck.gain.setTargetAtTime(1, t - 0.01, 0.01);
    this._anchor = { pos, t };
    this.playing = true;
    this._engine = stretch ? 'stretch' : 'direct';
    this._rate = stretch ? this.tempo : 1;
    if (stretch) {
      const params = { ...this._params(), output: t, input: pos, active: true };
      this._scheduleStretch(params);
    } else this._startDirect(t, pos);
    this._emit('state');
  }

  pause() {
    if (!this.ctx || !this.playing) return;
    const pos = this.position;
    const now = this.ctx.currentTime;
    this.duck.gain.setTargetAtTime(0, now, 0.012);
    this._stopDirect(now + 0.06);
    this._idleStretch(now + 0.06);
    this.playing = false;
    this._engine = null;
    this._anchor = { pos, t: now };
    this._emit('state');
  }

  toggle() { return this.playing ? this.pause() : this.play(); }

  seek(seconds) {
    if (!this.ctx) return;
    const pos = clamp(seconds, 0, this.duration);
    if (!this.playing) {
      this._anchor = { pos, t: this.ctx.currentTime };
      this._emit('seek');
      return;
    }
    // brief duck so the jump does not click
    const now = this.ctx.currentTime;
    const t = now + 0.05;
    this.duck.gain.cancelScheduledValues(now);
    this.duck.gain.setTargetAtTime(0, now, 0.008);
    this.duck.gain.setTargetAtTime(1, t, 0.012);
    this._anchor = { pos, t };
    this._nudge = 1;
    this._rate = this._engine === 'stretch' ? this.tempo : 1;
    if (this._engine === 'stretch') {
      const params = { ...this._params(), output: t, input: pos, active: true };
      this._scheduleStretch(params);
    } else if (this._engine === 'prep') {
      // silent until the stretch engine is ready; it starts from the anchor
    } else {
      this._stopDirect(t);
      this._startDirect(t, pos);
    }
    this._emit('seek');
  }

  /**
   * Play a touch faster or slower (1 = normal) to close a small gap to another device without a jump. Song tempo and key stay as set;
   * at normal tempo the pitch moves along by the same fraction, which nobody hears at 1% and below.
   */
  nudge(f) {
    if (!this.ctx || !this.playing || (this._engine !== 'direct' && this._engine !== 'stretch')) return;
    f = clamp(f, 0.98, 1.02);
    if (f === this._nudge || (f !== 1 && Math.abs(f - this._nudge) < 0.0005) || this._anchor.t > this.ctx.currentTime) return;
    const t = this.ctx.currentTime + 0.02;
    const pos = this._positionAt(t);
    this._anchor = { pos, t };
    this._nudge = f;
    this._rate = (this._engine === 'stretch' ? this.tempo : 1) * f;
    if (this._engine === 'stretch') this._scheduleStretch({ ...this._params(), output: t, input: pos, active: true });
    else for (const s of this.stems) s.src?.playbackRate.setValueAtTime(f, t);
    this._emit('rate');
  }

  /**
   * Rehearsal follow: let the rate be driven live (by a drummer's hits) instead of by the tempo buttons. Resolves once the
   * stretch engine is ready, so the caller can then arm a count-in knowing playback can start sample-accurately.
   */
  async setFollowing(on) {
    this.following = !!on;
    this._retune();
    if (this.following && this.ctx) await this._prepStretch().catch(() => { this.following = false; });
    this._emit('follow');
  }

  /** Change the speed while playing, glitch-free: only the stretch engine's rate moves, pitch and position carry on. */
  follow(rate) {
    if (!this.ctx) return;
    rate = clamp(rate, 0.5, 1.5);
    if (Math.abs(rate - this.tempo) < 0.0004) return;
    this.tempo = rate;
    if (this.playing && this._engine === 'stretch') {
      const t = this.ctx.currentTime + 0.02;
      const pos = this._positionAt(t);
      this._anchor = { pos, t };
      this._rate = rate;
      this._scheduleStretch({ ...this._params(), output: t, input: pos, active: true });
    } else if (!this.playing) this._rate = this._stretchOk ? rate : 1;
    this._emit('rate'); // not 'tune': that one saves the song's setup, and this changes several times a second
  }

  /** Audio-graph time that is being heard at the performance.now() instant `ms` (a MIDI or microphone event's timestamp). */
  heardAt(ms) {
    const c = this.ctx;
    const ts = c.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0) return ts.contextTime + (ms - ts.performanceTime) / 1000;
    return c.currentTime + (ms - performance.now()) / 1000 - this.outLatency; // Safari: no output timestamp
  }

  /** Song position heard at the performance.now() instant `ms`. */
  positionHeardAt(ms) { return this._positionAt(this.heardAt(ms)); }

  setTempo(rate) { this.tempo = clamp(rate, 0.5, 1.5); this._retune(); this._emit('tune'); }
  get chordShift() { return this.chordLock ? this.semitones : this.chordKey; }
  /** Locking snaps the chords back to the audio's key; unlocking keeps them where they are now. */
  setChordLock(on) {
    on = !!on;
    if (on === this.chordLock) return;
    if (!on) this.chordKey = this.semitones;
    this.chordLock = on;
    this._emit('tune');
  }
  setChordKey(n) { this.chordKey = clamp(Math.round(n), -12, 12); this._emit('tune'); }
  setSemitones(n) { this.semitones = clamp(Math.round(n), -12, 12); this._retune(); this._emit('tune'); }
  setCents(c) { this.cents = clamp(Math.round(c), -50, 50); this._retune(); this._emit('tune'); }
  setFormants(on) { this.formants = !!on; this._retune(); this._emit('tune'); }

  setLoop(a, b) {
    const next = a != null && b != null && b - a > 0.2 ? { a, b } : null;
    // A phone repeats the host's loop with every state update; restarting the engines each time made the sound stutter.
    if (next ? this.loop && Math.abs(this.loop.a - a) < 1e-3 && Math.abs(this.loop.b - b) < 1e-3 : !this.loop) return;
    this.loop = next;
    this._retune();
    this._emit('loop');
  }

  /** Replace the stretches playback jumps over; ranges are cleaned against the song's length. */
  setSkips(ranges) {
    const next = normalizeSkips(ranges, this.duration);
    if (JSON.stringify(next) === JSON.stringify(this.skips)) return;
    this.skips = next;
    this._emit('skips');
  }

  // ── mixing ──
  _gainOf(v) { return v > 0 ? v ** 1.6 : 0; } // perceptual taper: smooth in the quiet range, exact unity at 100%, wider boost above it

  _applyGains() {
    if (!this.ctx) return;
    const anySolo = this.stems.some((s) => s.solo);
    const t = this.ctx.currentTime;
    for (const s of this.stems) {
      const audible = anySolo ? s.solo : !s.muted;
      s.gain.gain.cancelScheduledValues(t);
      s.gain.gain.setTargetAtTime(audible ? this._gainOf(s.volume) : 0, t, 0.005);
    }
    this._syncStretch();
    this.fillMissing();
    this._emit('mix');
  }

  isAudible(s) { return this.stems.some((x) => x.solo) ? s.solo : !s.muted; }

  setMuted(name, on) { this._stem(name).muted = on; this._applyGains(); }
  setSolo(name, on) { this._stem(name).solo = on; this._applyGains(); }
  setVolume(name, v) {
    const s = this._stem(name);
    s.volume = clamp(v, 0, 2);
    if (this.ctx) {
      const t = this.ctx.currentTime;
      s.gain.gain.cancelScheduledValues(t);
      s.gain.gain.setTargetAtTime(this.isAudible(s) ? this._gainOf(s.volume) : 0, t, 0.005);
    }
    this._emit('mix');
  }
  /** Route this computer's sound to another output ('' = system default). Resolves false where the engine cannot. */
  async setSink(id) {
    this.sinkId = id || '';
    if (!this.ctx) return true;
    if (!this.ctx.setSinkId) return !id;
    try { await this.ctx.setSinkId(this.sinkId); return true; } catch { this.sinkId = ''; return false; }
  }
  setHeld(on) { this.held = !!on; if (this.out) this.out.gain.setTargetAtTime(on ? 0 : 1, this.ctx.currentTime, 0.015); }
  setMaster(v) {
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(this._gainOf(clamp(v, 0, 1)), t, 0.005);
    this.masterLevel = v;
  }

  clearSolo() { for (const s of this.stems) s.solo = false; this._applyGains(); }
  unmuteAll() { for (const s of this.stems) s.muted = false; this._applyGains(); }

  mixState() { return this.stems.map((s) => ({ name: s.name, muted: s.muted, solo: s.solo })); }
  setMixState(state) {
    for (const s of this.stems) {
      const m = state.find((x) => x.name === s.name);
      if (m) { s.muted = m.muted; s.solo = m.solo; }
    }
    this._applyGains();
  }
  muteAll() {
    for (const s of this.stems) { s.solo = false; s.muted = true; }
    this._applyGains();
  }

  /** Mute exactly the named stems (empty = everything audible); clears solos. */
  setMuteSet(names) {
    for (const s of this.stems) { s.solo = false; s.muted = names.includes(s.name); }
    this._applyGains();
  }

  _stem(name) { return this.stems.find((s) => s.name === name); }

  _tick = () => {
    this._raf = requestAnimationFrame(this._tick);
    if (this.playing) {
      const pos = this.position;
      const hit = this.skips.length ? skipRangeAt(this.skips, pos) : null;
      const lp = this.loop;
      if (hit && !(lp && hit.s <= lp.a && hit.e >= lp.b)) { // a loop set on a skipped part plays it: that is what was asked for
        this.seek(lp && pos >= lp.a && hit.e >= lp.b ? lp.a : hit.e); // jump over the marked stretch; the duck keeps it click-free
      } else if (!this.loop && pos >= this.duration - 0.03) {
        this.pause();
        this._anchor = { pos: 0, t: this.ctx.currentTime };
        this._emit('ended');
      }
    }
    this._emit('frame');
  };

  _emit(type) { this.dispatchEvent(new Event(type)); }

  dispose() {
    this._abort?.abort(); // a song that is no longer wanted must not keep the Wi-Fi busy
    this._decoding = null;
    this._nudge = 1;
    cancelAnimationFrame(this._raf);
    for (const s of this.stems) { try { s.src?.stop(); s.node?.stop(); s.node?.disconnect(); } catch { /* closing */ } }
    this._stretchOk = false;
    this._engine = null;
    this.stems = [];
    this.playing = false;
    this.loop = null;
    this.skips = [];
    if (this._wakeUp) { document.removeEventListener('visibilitychange', this._wakeUp); this._wakeUp = null; }
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}
