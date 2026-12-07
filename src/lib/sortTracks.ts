import type { ListeningTrackStats, Track } from '../types/music';

export type SortKey = 'library' | 'title' | 'artist' | 'album' | 'recent' | 'duration' | 'plays';

export function sortTracks(tracks: Track[], sortKey: SortKey, listeningStats: Record<string, ListeningTrackStats>) {
  const sorted = [...tracks];
  switch (sortKey) {
    case 'title':
      return sorted.sort((a, b) => a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist));
    case 'artist':
      return sorted.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || a.title.localeCompare(b.title));
    case 'album':
      return sorted.sort((a, b) => a.album.localeCompare(b.album) ||
        ((a.discNo ?? 0) - (b.discNo ?? 0)) || ((a.trackNo ?? 0) - (b.trackNo ?? 0)) || a.title.localeCompare(b.title));
    case 'recent':
      return sorted.sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime());
    case 'duration':
      return sorted.sort((a, b) => b.duration - a.duration || a.title.localeCompare(b.title));
    case 'plays':
      return sorted.sort((a, b) => (listeningStats[b.id]?.playCount ?? 0) - (listeningStats[a.id]?.playCount ?? 0) || a.title.localeCompare(b.title));
    case 'library':
    default:
      return sorted;
  }
}
