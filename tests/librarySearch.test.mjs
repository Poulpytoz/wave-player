import test from 'node:test';
import assert from 'node:assert/strict';
import { matchTrack, searchText } from '../ios/librarySearch.ts';

const track = {
  title: 'Été à Lyon', artist: 'Camille', albumArtist: 'Camille', album: 'Voyage',
  relPath: 'Concerts/2026/morceau.mp3', libraryFolderName: 'Imports', genre: ['Rock'],
};

test('search is insensitive to accents and case', () => {
  assert.equal(searchText('ÉTÉ'), 'ete');
  assert.equal(matchTrack(track, ['ete', 'lyon'], 'title'), true);
  assert.equal(matchTrack(track, ['rock', 'concerts'], 'all'), true);
});

test('search scope and folder matching stay distinct', () => {
  assert.equal(matchTrack(track, ['voyage'], 'title'), false);
  assert.equal(matchTrack(track, ['voyage'], 'album'), true);
  assert.equal(matchTrack(track, ['2026'], 'folder'), true);
  assert.equal(matchTrack(track, ['camille'], 'folder'), false);
});
