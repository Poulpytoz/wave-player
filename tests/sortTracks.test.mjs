import test from 'node:test';
import assert from 'node:assert/strict';
import { sortTracks } from '../src/lib/sortTracks.ts';

const tracks = [
  { id: 'later', title: 'B', artist: 'Z', album: 'Album', discNo: 1, trackNo: 2, duration: 30, addedAt: '2026-01-02' },
  { id: 'first', title: 'A', artist: 'A', album: 'Album', discNo: 1, trackNo: 1, duration: 10, addedAt: '2026-01-01' },
];

test('album and play count sort the full list without mutating its source', () => {
  assert.deepEqual(sortTracks(tracks, 'album', {}).map(t => t.id), ['first', 'later']);
  assert.deepEqual(sortTracks(tracks, 'plays', { first: { playCount: 3 } }).map(t => t.id), ['first', 'later']);
  assert.deepEqual(tracks.map(t => t.id), ['later', 'first']);
});

test('library order and recent additions retain their semantics', () => {
  assert.deepEqual(sortTracks(tracks, 'library', {}).map(t => t.id), ['later', 'first']);
  assert.deepEqual(sortTracks(tracks, 'recent', {}).map(t => t.id), ['later', 'first']);
});
