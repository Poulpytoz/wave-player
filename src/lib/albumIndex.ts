import type { Album, Track } from '../types/music';

export const albumIdentity = (artist: string, title: string) => JSON.stringify([artist, title]);

export function indexAlbums(albums: Album[]) {
  const index = new Map<string, Album>();
  for (const album of albums) {
    const key = albumIdentity(album.artist, album.title);
    if (!index.has(key)) index.set(key, album);
  }
  return index;
}

export function filterAlbums(albums: Album[], tracks: Track[]) {
  const visible = new Set(tracks.map(track => albumIdentity(track.albumArtist, track.album)));
  return albums.filter(album => visible.has(albumIdentity(album.artist, album.title)));
}
