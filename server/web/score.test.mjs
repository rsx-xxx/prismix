import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from './score.js';

test('chordName spells by key side', () => {
  assert.equal(S.chordName({ r: 3, q: 'min' }, true), 'E♭m');
  assert.equal(S.chordName({ r: 3, q: 'min' }, false), 'D♯m');
  assert.equal(S.chordName({ r: 0, q: 'maj7' }), 'Cmaj7');
});

test('useFlats follows the key signature', () => {
  assert.equal(S.useFlats({ tonic: 5, mode: 'major' }), true); // F
  assert.equal(S.useFlats({ tonic: 2, mode: 'minor' }), true); // Dm = relative F
  assert.equal(S.useFlats({ tonic: 7, mode: 'major' }), false); // G
  assert.equal(S.useFlats(null), false);
});

test('beatSecOf interpolates and extrapolates', () => {
  const f = S.beatSecOf([1, 2, 4]);
  assert.equal(f(0.5), 1.5);
  assert.equal(f(1.5), 3);
  assert.equal(f(-1), 0);
  assert.equal(f(3), 6);
});

test('tidyChords folds repeats and blips', () => {
  const st = { bars: [0, 4, 8], chords: [{ b: 0, d: 2, r: 0, q: 'maj' }, { b: 2, d: 2, r: 0, q: 'maj' }, { b: 4, d: 1, r: 7, q: 'maj' }, { b: 4.5, d: 3.5, r: 0, q: 'maj' }] };
  const out = S.tidyChords(st);
  assert.equal(out.length, 1);
  assert.equal(out[0].d, 8);
});

test('floorIndex', () => {
  assert.equal(S.floorIndex([1, 3, 5], 0), -1);
  assert.equal(S.floorIndex([1, 3, 5], 3), 1);
  assert.equal(S.floorIndex([1, 3, 5], 9), 2);
});

test('prepare drops a tab without structure and tolerates missing files', () => {
  const tab = { found: true, map: [0], tracks: { guitar: { name: 'g', tuning: [1], bars: [{ n: [] }] } } };
  assert.equal(S.prepare({ structure: null, lyrics: null, tab }).tab, null);
  const d = S.prepare({ structure: { bars: [0, 4], beats: [0, 1, 2, 3, 4], chords: [], key: { tonic: 0, mode: 'major' } }, lyrics: { lines: [{ text: 'x' }] }, tab });
  assert.ok(d.tab && d.lyrics && d.structure);
  assert.deepEqual(S.partsOf(d.tab), ['guitar']);
});

test('tabSpan covers the mapped bars with one spare each side', () => {
  const part = { bars: [{}, {}, {}] };
  const r = S.tabSpan({ map: [null, 3, 4, 5] }, part, 20);
  assert.equal(r.from, 2);
  assert.equal(r.to, 5);
  assert.equal(r.of.get(3), 1);
});
