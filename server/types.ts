export type RepeatMode = 'off' | 'one' | 'all';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  genre: string[];
  year?: number;
  trackNo?: number;
  discNo?: number;
  duration: number;
  path: string;
  relPath: string;
  libraryFolderId: string;
  libraryFolderName: string;
  size: number;
  mtimeMs: number;
  mime: string;
  hasCover: boolean;
  hasPeaks: boolean;
  addedAt: string;
}

export interface Album {
  id: string;
  title: string;
  artist: string;
  year?: number;
  trackCount: number;
  duration: number;
  coverTrackId?: string;
}

export interface Artist {
  id: string;
  name: string;
  albumCount: number;
  trackCount: number;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface LibraryFolder {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
  createdAt: string;
}

export interface ListeningTrackStats {
  trackId: string;
  playCount: number;
  lastPlayedAt: string;
  totalSeconds: number;
}

export interface ListeningEvent {
  trackId: string;
  playedAt: string;
  seconds: number;
}

export interface ListeningHistory {
  events: ListeningEvent[];
  stats: Record<string, ListeningTrackStats>;
}

export interface TrackMarkers {
  start?: number;
  end?: number;
  updatedAt: string;
}

export interface SmartPlaylist {
  id: string;
  name: string;
  description: string;
  trackIds: string[];
}

export interface LibraryIndex {
  generatedAt: string;
  libraryPath: string;
  libraryFolders: LibraryFolder[];
  tracks: Track[];
  playlists: Playlist[];
  favorites: string[];
}
