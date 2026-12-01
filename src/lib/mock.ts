import type { LibraryResponse } from '../types/music';

const now = new Date().toISOString();

export const mockLibrary: LibraryResponse = {
  generatedAt: now,
  favorites: ['aurora-night-drive'],
  playlists: [
    { id: 'late-session', name: 'Late session', trackIds: ['aurora-night-drive', 'neon-salt'], createdAt: now, updatedAt: now }
  ],
  smartPlaylists: [
    { id: 'recently-played', name: 'Dernieres ecoutes', description: 'Les titres lances recemment.', trackIds: ['aurora-night-drive'] },
    { id: 'most-played', name: 'Les plus ecoutes', description: 'Classement selon ton nombre de lectures.', trackIds: ['aurora-night-drive', 'neon-salt'] },
    { id: 'favorites', name: 'Favoris', description: 'Tous tes titres marques comme favoris.', trackIds: ['aurora-night-drive'] },
    { id: 'random', name: 'Random', description: 'Une selection aleatoire.', trackIds: ['neon-salt', 'aurora-night-drive'] }
  ],
  listeningStats: {
    'aurora-night-drive': { trackId: 'aurora-night-drive', playCount: 7, lastPlayedAt: now, totalSeconds: 1200 }
  },
  libraryFolders: [
    { id: 'mock', name: 'Mock', path: './mock-music', enabled: true, createdAt: now, trackCount: 2 }
  ],
  artists: [
    { id: 'a1', name: 'Mira Vale', albumCount: 2, trackCount: 8 },
    { id: 'a2', name: 'North Signal', albumCount: 1, trackCount: 11 },
    { id: 'a3', name: 'Lumen Port', albumCount: 1, trackCount: 6 }
  ],
  albums: [
    { id: 'al1', title: 'Low Tide Signals', artist: 'Mira Vale', year: 2025, trackCount: 8, duration: 2360, coverTrackId: 'aurora-night-drive' },
    { id: 'al2', title: 'Metro Bloom', artist: 'North Signal', year: 2024, trackCount: 11, duration: 3180, coverTrackId: 'neon-salt' }
  ],
  tracks: [
    {
      id: 'aurora-night-drive',
      title: 'Aurora Night Drive',
      artist: 'Mira Vale',
      album: 'Low Tide Signals',
      albumArtist: 'Mira Vale',
      genre: ['Electronic'],
      year: 2025,
      trackNo: 1,
      discNo: 1,
      duration: 294,
      relPath: 'Mira Vale/Low Tide Signals/01 Aurora Night Drive.mp3',
      libraryFolderId: 'mock',
      libraryFolderName: 'Mock',
      size: 8500000,
      mime: 'audio/mpeg',
      hasCover: false,
      hasPeaks: false,
      addedAt: now,
      streamUrl: '',
      coverUrl: null,
      peaksUrl: null,
      markers: null
    },
    {
      id: 'neon-salt',
      title: 'Neon Salt',
      artist: 'North Signal',
      album: 'Metro Bloom',
      albumArtist: 'North Signal',
      genre: ['Alt Pop'],
      year: 2024,
      trackNo: 4,
      discNo: 1,
      duration: 251,
      relPath: 'North Signal/Metro Bloom/04 Neon Salt.flac',
      libraryFolderId: 'mock',
      libraryFolderName: 'Mock',
      size: 33500000,
      mime: 'audio/flac',
      hasCover: false,
      hasPeaks: false,
      addedAt: now,
      streamUrl: '',
      coverUrl: null,
      peaksUrl: null,
      markers: null
    }
  ]
};
