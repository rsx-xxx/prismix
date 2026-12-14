const SR = 44100; let Proc = null;
globalThis.sampleRate = SR; globalThis.currentTime = 0;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {}, onmessage: null }; } };
globalThis.registerProcessor = (_n, c) => { Proc = c; };
await import(process.argv[2]);
const scenario = process.argv[3] || 'pause';
// Drives the vendored Signalsmith worklet in Node and prints how many 20 ms windows are NOT at the shifted pitch.
const p = new Proc({ numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
await new Promise((r) => setTimeout(r, 1500));
const send = (m, ...a) => p.port.onmessage({ data: [0, m, ...a] });
const N = SR * 20; const L = new Float32Array(N);
let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
// chord-ish signal: 330+440 Hz continuous plus pulses
for (let i = 0; i < N; i++) { const t = i / SR; L[i] = 0.2 * Math.sin(2 * Math.PI * 440 * t); }
send('addBuffers', [L, Float32Array.from(L)]);
const semis = 3, expect = 440 * 2 ** (semis / 12);
const P = { rate: 1, semitones: semis, formantCompensation: true };
let events = [];
if (scenario === 'pause') events = [[0.05, { output: 0.05, input: 0, active: true, ...P }], [1.0, { output: 1.0, active: false }], [1.6, { output: 1.6, input: 1.0, active: true, ...P }]];
if (scenario === 'seek') events = [[0.05, { output: 0.05, input: 0, active: true, ...P }], [1.0, { output: 1.0, input: 8.0, active: true, ...P }], [1.5, { output: 1.5, input: 2.0, active: true, ...P }]];
if (scenario === 'rate') events = [[0.05, { output: 0.05, input: 0, active: true, ...P }], [1.0, { output: 1.0, rate: 0.8 }], [2.0, { output: 2.0, rate: 1.1 }]];
if (scenario === 'loop') events = [[0.05, { output: 0.05, input: 0, active: true, loopStart: 0.5, loopEnd: 1.5, ...P }]];
if (scenario === 'ahead') events = [[0, { output: 0.3, input: 0, active: true, ...P }]]; // started in the future (play latency)
const out = []; let ev = 0;
const blocks = Math.floor(SR * 4 / 128);
for (let b = 0; b < blocks; b++) {
  globalThis.currentTime = b * 128 / SR;
  while (ev < events.length && events[ev][0] <= globalThis.currentTime) { send('schedule', events[ev][1]); ev++; }
  const o = [[new Float32Array(128), new Float32Array(128)]];
  p.process([[]], o, {}); out.push(o[0][0]);
}
const y = new Float32Array(out.length * 128); out.forEach((a, i) => y.set(a, i * 128));
const W = Math.round(0.02 * SR); let bad = 0, line = '';
for (let s = 0; s + W <= y.length; s += W) {
  let e = 0, zc = 0;
  for (let i = s; i < s + W; i++) { e += y[i] * y[i]; if (i > s && (y[i - 1] < 0) !== (y[i] < 0)) zc++; }
  if (Math.sqrt(e / W) > 0.02) { const f = zc / 2 / 0.02; const nearStop = events.some(([, e]) => e.active === false && Math.abs(s / SR - e.output) < 0.08);
    if (!nearStop && Math.abs(f - expect) > 70) { bad++; line += `${(s / SR).toFixed(2)}s ${f.toFixed(0)}Hz  `; } }
}
console.log(JSON.stringify({ scenario, bad, line: line.slice(0, 300) }));
