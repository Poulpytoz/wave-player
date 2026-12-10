import type { Track } from '../src/types/music';

export type SearchScope = 'all' | 'title' | 'artist' | 'albumArtist' | 'album' | 'folder';

export function searchText(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');
}

export function matchTrack(track: Track, terms: string[], scope: SearchScope) {
  const parents = track.relPath.split('/').slice(0, -1);
  const fields = {
    title: track.title, artist: track.artist, albumArtist: track.albumArtist,
    album: track.album, folder: (parents.length ? parents : [track.libraryFolderName || 'Imports']).join(' '),
  };
  const text = searchText(scope === 'all'
    ? `${Object.values(fields).join(' ')} ${track.relPath} ${track.genre.join(' ')}`
    : fields[scope]);
  return terms.every(term => text.includes(term));
}
