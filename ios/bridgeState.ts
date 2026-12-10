import type { Snapshot, PlaybackUpdate } from './main';

export function mergeWaveState(previous: Snapshot | undefined, next: Snapshot | PlaybackUpdate): Snapshot | undefined {
  if ('tracks' in next) return next;
  const { library, queue, ...playback } = next;
  const data = library ?? previous;
  if (!data) return previous;
  return {
    ...playback, queue: queue ?? previous?.queue ?? [], tracks: data.tracks,
    favorites: data.favorites, favoriteDates: data.favoriteDates, playlists: data.playlists,
    importedFolderNames: data.importedFolderNames, listening: next.listening ?? previous?.listening ?? {},
    searchHistory: data.searchHistory, disliked: data.disliked,
  };
}
