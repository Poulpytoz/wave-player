import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeWaveState } from '../ios/bridgeState.ts';

const library = { tracks: [{ id: 'a' }], favorites: ['a'], favoriteDates: {}, playlists: [],
  importedFolderNames: ['Local'], searchHistory: ['été'], disliked: [] };
const initial = { ...library, queue: ['a'], listening: { a: { playCount: 1 } }, position: 4, playing: true };

test('initial full snapshot and differential playback preserve library and queue', () => {
  assert.equal(mergeWaveState(undefined, initial), initial);
  const updated = mergeWaveState(initial, { position: 9, playing: false });
  assert.equal(updated.position, 9);
  assert.equal(updated.playing, false);
  assert.deepEqual(updated.tracks, library.tracks);
  assert.deepEqual(updated.queue, ['a']);
  assert.deepEqual(updated.listening, initial.listening);
});

test('library and queue deltas replace stale values after WebView resync', () => {
  assert.equal(mergeWaveState(undefined, { position: 1 }), undefined);
  const updated = mergeWaveState(initial, { library: { ...library, favorites: [] }, queue: ['b'], position: 0 });
  assert.deepEqual(updated.favorites, []);
  assert.deepEqual(updated.queue, ['b']);
  assert.deepEqual(updated.searchHistory, ['été']);
});
