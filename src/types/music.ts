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
  relPath: string;
  libraryFolderId: string;
  libraryFolderName: string;
  size: number;
  mime: string;
  hasCover: boolean;
  hasPeaks: boolean;
  addedAt: string;
  streamUrl: string;
  coverUrl: string | null;
  peaksUrl: string | null;
  markers: TrackMarkers | null;
}

export interface TrackMarkers {
  start?: number;
  end?: number;
  updatedAt: string;
}

export interface Artist {
  id: string;
  name: string;
  albumCount: number;
  trackCount: number;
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
  trackCount: number;
}

export interface ListeningTrackStats {
  trackId: string;
  playCount: number;
  lastPlayedAt: string;
  totalSeconds: number;
}

export interface SmartPlaylist {
  id: string;
  name: string;
  description: string;
  trackIds: string[];
}

export interface LibraryResponse {
  allowedMusicRoots?: string[];
  generatedAt: string;
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
  playlists: Playlist[];
  smartPlaylists: SmartPlaylist[];
  favorites: string[];
  listeningStats: Record<string, ListeningTrackStats>;
  libraryFolders: LibraryFolder[];
}

export interface AccessContext {
  mode: 'local' | 'remote';
  clientIp: string;
}

export type TaskKind = 'scan' | 'peaks' | 'scan+peaks' | 'metube';
export type TaskState = 'idle' | 'running' | 'completed' | 'failed';

export interface TaskStatus {
  kind?: TaskKind;
  state: TaskState;
  startedAt?: string;
  updatedAt?: string;
  total?: number;
  processed?: number;
  generated?: number;
  skipped?: number;
  failed?: number;
  currentLabel?: string;
  message?: string;
  error?: string;
  result?: {
    generatedAt?: string;
    imported?: number;
    count?: number;
    errors?: Array<{ title: string; error: string }>;
  };
}

export type RepeatMode = 'off' | 'one' | 'all';
export type ShuffleMode = 'off' | 'tracks' | 'folder' | 'genre';
