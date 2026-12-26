// Keeping a phone's own sound in step with the host: the shared clock, and what to do about a gap. No DOM and no audio here.

/**
 * Estimates how far the server's clock is ahead of `performance.now()` (which, unlike the wall clock, never steps).
 * The exchange with the shortest round trip has the least queueing error, so it decides. A fresh exchange that contradicts it by
 * more than both round trips allow means a clock really jumped (the phone slept): the old samples are then worthless.
 */
export function createClock(keep = 24) {
  let samples = [];
  let best = null;
  return {
    get offset() { return best?.off ?? 0; },
    get rtt() { return best?.rtt ?? null; },
    get ready() { return !!best; },
    /** `sent` and `now` on the local clock, `server` = the server's time in between; all ms. */
    add(sent, now, server) {
      const rtt = Math.max(0, now - sent);
      const s = { rtt, off: server + rtt / 2 - now };
      if (best && Math.abs(s.off - best.off) > (s.rtt + best.rtt) / 2 + 20) samples = [];
      samples = [...samples, s].slice(-keep);
      best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      return s;
    },
  };
}

/** A gap in seconds, taken the short way round when both sides go round the same loop. */
export function loopGap(gap, loop) {
  const len = loop ? loop.b - loop.a : 0;
  if (!(len > 0) || Math.abs(gap) <= len / 2 || Math.abs(gap) > len * 1.5) return gap;
  return gap - Math.sign(gap) * len;
}

const JUMP = 0.15; // s: past this a jump is less bad than being out of time for long
const START = 0.018, STOP = 0.006; // s: begin and end of a gentle correction
const MAX_NUDGE = 0.01; // 1%: about a sixth of a semitone, and only while catching up

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/**
 * Turns measured gaps (heard minus wanted, in song seconds) into { seek: true } or { rate }. Measurements jitter by tens of
 * milliseconds on a phone, so it acts on the median of the last few, except right after the host itself jumped (`force`).
 */
export function createServo() {
  let gaps = [];
  let rate = 1;
  let sought = -1e9;
  const reset = (now) => { gaps = []; rate = 1; if (now != null) sought = now; };
  return {
    reset,
    step(gap, now, force = false) {
      if (force && Math.abs(gap) > 0.06 && now - sought > 300) { reset(now); return { seek: true, rate: 1 }; }
      gaps = [...gaps, gap].slice(-5);
      if (gaps.length < 3) return { rate };
      const m = median(gaps);
      if (Math.abs(m) > JUMP && now - sought > 2500) { reset(now); return { seek: true, rate: 1 }; }
      if (Math.abs(m) < STOP || (rate === 1 && Math.abs(m) < START)) rate = 1;
      else rate = 1 - Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, m / 5)); // closes the gap over about five seconds
      return { rate };
    },
  };
}
