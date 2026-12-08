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
  unavailable?: boolean;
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
