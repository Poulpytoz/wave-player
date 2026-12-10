import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFolderEntries, immediateFolders } from '../ios/folderNavigation.ts';

test('folder navigation reveals only direct children at each depth', () => {
  const tracks = [
    { relPath: 'Music/Rock/Live/a.mp3', libraryFolderName: 'Music' },
    { relPath: 'Music/Rock/b.mp3', libraryFolderName: 'Music' },
    { relPath: 'Music/Jazz/c.mp3', libraryFolderName: 'Music' },
  ];
  const entries = buildFolderEntries(tracks, ['Empty']);
  assert.deepEqual(immediateFolders(entries, []).map(entry => entry.path), [['Empty'], ['Music']]);
  assert.deepEqual(immediateFolders(entries, ['Music']).map(entry => entry.path),
    [['Music', 'Jazz'], ['Music', 'Rock']]);
  assert.deepEqual(immediateFolders(entries, ['Music', 'Rock']).map(entry => entry.path),
    [['Music', 'Rock', 'Live']]);
  assert.equal(entries.find(entry => entry.path.join('/') === 'Music/Rock')?.count, 2);
});
