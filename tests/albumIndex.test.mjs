import test from 'node:test';
import assert from 'node:assert/strict';
import { albumIdentity, filterAlbums, indexAlbums } from '../src/lib/albumIndex.ts';

const albums = [
  { id: 'a', artist: 'A', title: 'Live' },
  { id: 'b', artist: 'B', title: 'Live' },
  { id: 'c', artist: 'A', title: 'Studio' },
];

test('same album title by different artists stays distinct', () => {
  const index = indexAlbums(albums);
  assert.equal(index.get(albumIdentity('A', 'Live')).id, 'a');
  assert.equal(index.get(albumIdentity('B', 'Live')).id, 'b');
  assert.deepEqual(filterAlbums(albums, [{ albumArtist: 'B', album: 'Live' }]).map(album => album.id), ['b']);
});

test('filtered albums keep their original order and first matching ID', () => {
  const duplicate = { id: 'other', artist: 'A', title: 'Live' };
  assert.equal(indexAlbums([...albums, duplicate]).get(albumIdentity('A', 'Live')).id, 'a');
  assert.deepEqual(filterAlbums(albums, [
    { albumArtist: 'A', album: 'Studio' }, { albumArtist: 'A', album: 'Live' },
  ]).map(album => album.id), ['a', 'c']);
});
