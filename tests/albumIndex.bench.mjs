import { performance } from 'node:perf_hooks';
import { albumIdentity, filterAlbums, indexAlbums } from '../src/lib/albumIndex.ts';

const albums = Array.from({ length: 1_000 }, (_, index) => ({ id: String(index), artist: `Artist ${index % 100}`, title: `Album ${index}` }));
const tracks = Array.from({ length: 10_000 }, (_, index) => ({ albumArtist: albums[index % albums.length].artist, album: albums[index % albums.length].title }));

const measure = (work) => {
  const start = performance.now();
  const result = work();
  return { ms: Math.round((performance.now() - start) * 10) / 10, result };
};
const before = measure(() => {
  const ids = tracks.map(track => albums.find(album => album.title === track.album && album.artist === track.albumArtist)?.id);
  const visible = albums.filter(album => tracks.some(track => track.album === album.title && track.albumArtist === album.artist));
  return { ids, visible };
});
const after = measure(() => {
  const index = indexAlbums(albums);
  const ids = tracks.map(track => index.get(albumIdentity(track.albumArtist, track.album))?.id);
  return { ids, visible: filterAlbums(albums, tracks) };
});
if (JSON.stringify(before.result) !== JSON.stringify(after.result)) throw new Error('Album results differ');
process.stdout.write(JSON.stringify({ albums: albums.length, tracks: tracks.length, beforeMs: before.ms, afterMs: after.ms }) + '\n');
