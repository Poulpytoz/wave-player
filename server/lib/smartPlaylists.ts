import type { LibraryIndex, ListeningHistory, SmartPlaylist } from '../types.js';

function shuffle<T>(items: T[]) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

export function buildSmartPlaylists(library: LibraryIndex, history: ListeningHistory): SmartPlaylist[] {
  const trackIds = new Set(library.tracks.map((track) => track.id));
  const favorites = library.favorites.filter((id) => trackIds.has(id));
  const stats = Object.values(history.stats).filter((stat) => trackIds.has(stat.trackId));

  const recentIds = stats
    .sort((a, b) => new Date(b.lastPlayedAt).getTime() - new Date(a.lastPlayedAt).getTime())
    .map((stat) => stat.trackId)
    .slice(0, 50);

  const mostPlayedIds = stats
    .sort((a, b) => b.playCount - a.playCount || new Date(b.lastPlayedAt).getTime() - new Date(a.lastPlayedAt).getTime())
    .map((stat) => stat.trackId)
    .slice(0, 50);

  const recentlyAddedIds = [...library.tracks]
    .sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime())
    .map((track) => track.id)
    .slice(0, 50);

  const randomIds = shuffle(library.tracks.map((track) => track.id)).slice(0, 50);

  return [
    {
      id: 'recently-played',
      name: 'Dernieres ecoutes',
      description: 'Les titres lances recemment.',
      trackIds: recentIds
    },
    {
      id: 'most-played',
      name: 'Les plus ecoutes',
      description: 'Classement selon ton nombre de lectures.',
      trackIds: mostPlayedIds
    },
    {
      id: 'favorites',
      name: 'Favoris',
      description: 'Tous tes titres marques comme favoris.',
      trackIds: favorites
    },
    {
      id: 'recently-added',
      name: 'Ajouts recents',
      description: 'Les derniers fichiers ajoutes a la bibliotheque.',
      trackIds: recentlyAddedIds
    },
    {
      id: 'random',
      name: 'Random',
      description: 'Une selection aleatoire pour relancer la decouverte.',
      trackIds: randomIds
    }
  ];
}
