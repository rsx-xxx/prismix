import assert from 'node:assert/strict';
import { createCloud } from '../../prismix/web/cloud.js';

const element = () => ({ addEventListener() {}, replaceChildren() {}, dataset: {}, querySelector: () => ({}) });
globalThis.document = { createTextNode: String };
const songs = ['local', 'outside', 'first', 'broken', 'last'].map(id => ({ id }));
const downloads = [];
const voices = [];
const progress = [];
let refreshed = 0;
const api = async (path, options) => {
  if (path === '/api/cloud') return { signedIn: true };
  if (path === '/api/cloud/index') return { songs };
  if (path === '/api/cloud/voices') {
    voices.push(JSON.parse(options.body));
    return { job: 'voices' };
  }
  if (path.endsWith('/publish/voices')) return { state: 'done', result: { checked: true, downloaded: true } };
  if (path === '/api/cloud/download') {
    const { videoId } = JSON.parse(options.body);
    downloads.push(videoId);
    return { job: videoId };
  }
  if (path.startsWith('/api/cloud/publish/') && !options) {
    return path.endsWith('/broken') ? { state: 'error', error: 'offline' } : { state: 'done' };
  }
  throw new Error('Unexpected request ' + path);
};
const cloud = createCloud({
  $: id => id === 'side-cloud' ? null : element(), el: element, fmt: String, api,
  lookup: id => id === 'local', onDownloaded: () => refreshed++,
});
await cloud.refresh();
const result = await cloud.downloadMany(
  ['local', 'first', 'absent', 'broken', 'first', 'last'].map(id => ({ id })),
  (n, total) => progress.push([n, total]),
);
assert.deepEqual(downloads, ['first', 'broken', 'last']);
assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
assert.deepEqual(result, { done: 2, updated: 0, unavailable: 1, errors: ['broken: offline'] });
assert.equal(refreshed, 1);

songs[0].voiceCheck = 'htdemucs_ft';
await Promise.all([cloud.syncSharedVocals(), cloud.syncSharedVocals()]);
await cloud.syncSharedVocals();
assert.deepEqual(voices, [{ videoId: 'local', model: 'htdemucs_ft' }]);
songs[0].voiceCheck = 'htdemucs_ft';
await cloud.syncSharedVocals(true);
assert.equal(voices.length, 2);
