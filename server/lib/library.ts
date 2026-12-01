import fs from 'node:fs/promises';
import path from 'node:path';
import mime from 'mime-types';
import { parseFile } from 'music-metadata';
import type { Album, Artist, LibraryFolder, LibraryIndex, Track } from '../types.js';
import { config } from './config.js';
import { paths, readLibrary, readLibraryFolders, updateLibrary } from './store.js';
import { slugId, stableId } from './ids.js';
import { allowedMusicFolder, inside } from './music-paths.js';

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.opus']);
export const fileKey = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;

export function isTemporaryDownload(file: string, root: string) {
  const base = path.basename(file, path.extname(file));
  const directories = path.relative(root, path.dirname(file)).split(path.sep);
  return base.startsWith('.') || directories.some(name => name.startsWith('.'))
    || /\.(?:part|partial|temp|tmp|ytdl|f\d+)$/i.test(base);
}

export async function findAudioFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findAudioFiles(full);
    if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) return [full];
    return [];
  }));
  return files.flat();
}

export async function readAudioTrack(file: string, folder: LibraryFolder, previous?: Track, requirePlayable = false): Promise<Track> {
  const stat = await fs.stat(file);
  const relPath = path.relative(folder.path, file).replaceAll(path.sep, '/');
  const id = previous?.id ?? stableId(`${folder.id}|${relPath}`);
  let title = previous?.title ?? path.basename(file, path.extname(file));
  let artist = previous?.artist ?? 'Artiste inconnu';
  let album = previous?.album ?? 'Album inconnu';
  let albumArtist = previous?.albumArtist ?? artist;
  let genre: string[] = previous?.genre ?? [];
  let year: number | undefined = previous?.year;
  let trackNo: number | undefined = previous?.trackNo;
  let discNo: number | undefined = previous?.discNo;
  const sameFile = previous?.size === stat.size && previous.mtimeMs === stat.mtimeMs;
  const unchanged = sameFile && previous.duration > 0;
  let duration = unchanged ? previous.duration : 0;
  const coverPath = path.join(paths.coversDir, `${id}.jpg`);
  let hasCover = await fs.access(coverPath).then(() => true).catch(() => false);

  if (!unchanged || previous?.hasCover && !hasCover) try {
    const metadata = await parseFile(file, { duration: true, skipCovers: false });
    if (requirePlayable && !metadata.format.codec) throw new Error("Audio format is unavailable");
    title = metadata.common.title || title;
    artist = metadata.common.artist || metadata.common.artists?.join(', ') || artist;
    album = metadata.common.album || album;
    albumArtist = metadata.common.albumartist || albumArtist;
    genre = metadata.common.genre ?? genre;
    year = metadata.common.year ?? year;
    trackNo = metadata.common.track.no ?? trackNo;
    discNo = metadata.common.disk.no ?? discNo;
    duration = metadata.format.duration ?? duration;
    const picture = metadata.common.picture?.[0];
    if (picture) {
      await fs.mkdir(paths.coversDir, { recursive: true });
      if (!hasCover || !unchanged) await fs.writeFile(coverPath, picture.data);
      hasCover = true;
    }
  } catch (error) {
    if (requirePlayable) throw error;
    // Retain any usable metadata already known for this file.
  }

  const peaksPath = path.join(paths.peaksDir, `${id}.json`);
  const hasPeaks = (!previous || sameFile) && await fs.access(peaksPath).then(() => true).catch(() => false);

  return {
    id,
    title,
    artist,
    album,
    albumArtist,
    genre,
    year,
    trackNo,
    discNo,
    duration,
    path: file,
    relPath,
    libraryFolderId: folder.id,
    libraryFolderName: folder.name,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    mime: mime.lookup(file) || 'application/octet-stream',
    hasCover,
    hasPeaks,
    addedAt: previous?.addedAt ?? new Date(stat.birthtimeMs || stat.ctimeMs).toISOString()
  };
}

export const compareTracks = (a: Track, b: Track) =>
  a.artist.localeCompare(b.artist) ||
  a.album.localeCompare(b.album) ||
  (a.discNo ?? 0) - (b.discNo ?? 0) ||
  (a.trackNo ?? 0) - (b.trackNo ?? 0) ||
  a.title.localeCompare(b.title);

interface ScanProgress {
  phase: 'discover' | 'metadata' | 'done';
  total: number;
  processed: number;
  currentPath?: string;
}

export async function scanLibrary(options: { onProgress?: (progress: ScanProgress) => void } = {}): Promise<LibraryIndex> {
  const libraryFolders = await readLibraryFolders();
  const activeFolders = libraryFolders.filter((folder) => folder.enabled);
  for (const folder of activeFolders) {
    await allowedMusicFolder(folder.path);
  }
  const existing = await readLibrary();
  const previousByPath = new Map(existing.tracks.map(track => [fileKey(track.path), track]));
  const discovered = (await Promise.all(activeFolders.map(async (folder) => {
    const files = await findAudioFiles(folder.path);
    const musicFiles = inside(config.metubeImportPath, path.resolve(folder.path))
      ? files.filter(file => !isTemporaryDownload(file, config.metubeImportPath))
      : files;
    return musicFiles.map((file) => ({ file, folder }));
  }))).flat();
  const unique = new Map<string, (typeof discovered)[number]>();
  for (const entry of discovered) {
    const key = fileKey(entry.file);
    if (!unique.has(key) || previousByPath.get(key)?.libraryFolderId === entry.folder.id) unique.set(key, entry);
  }
  const fileEntries = [...unique.values()];
  options.onProgress?.({ phase: 'discover', total: fileEntries.length, processed: 0 });

  const tracks: Track[] = [];

  for (const [index, { file, folder }] of fileEntries.entries()) {
    const track = await readAudioTrack(file, folder, previousByPath.get(fileKey(file)));
    tracks.push(track);
    options.onProgress?.({
      phase: 'metadata',
      total: fileEntries.length,
      processed: index + 1,
      currentPath: track.relPath
    });
  }

  tracks.sort(compareTracks);

  const validIds = new Set(tracks.map((track) => track.id));
  const idsByPath = new Map(tracks.map(track => [fileKey(track.path), track.id]));
  const library = await updateLibrary(current => {
    // Keep recent edits and migrate legacy duplicate IDs to the surviving track.
    const replacements = new Map(current.tracks.map(track => [track.id, idsByPath.get(fileKey(track.path))]));
    const survivingIds = (ids: string[]) => [...new Set(ids
      .map(id => validIds.has(id) ? id : replacements.get(id))
      .filter((id): id is string => id !== undefined))];
    return {
      ...current,
      generatedAt: new Date().toISOString(),
      libraryPath: activeFolders.map(folder => folder.path).join(';'),
      libraryFolders,
      tracks,
      playlists: current.playlists.map(playlist => ({ ...playlist, trackIds: survivingIds(playlist.trackIds) })),
      favorites: survivingIds(current.favorites)
    };
  });
  options.onProgress?.({ phase: 'done', total: fileEntries.length, processed: fileEntries.length });
  return library;
}

export function buildArtists(tracks: Track[]): Artist[] {
  const map = new Map<string, Artist & { albums: Set<string> }>();
  for (const track of tracks) {
    const key = slugId(track.artist);
    const current = map.get(key) ?? { id: key, name: track.artist, albumCount: 0, trackCount: 0, albums: new Set<string>() };
    current.trackCount += 1;
    current.albums.add(`${track.artist}|${track.album}`);
    current.albumCount = current.albums.size;
    map.set(key, current);
  }
  return [...map.values()].map(({ albums: _albums, ...artist }) => artist).sort((a, b) => a.name.localeCompare(b.name));
}

export function buildAlbums(tracks: Track[]): Album[] {
  const map = new Map<string, Album>();
  for (const track of tracks) {
    const key = slugId(`${track.albumArtist}|${track.album}`);
    const current = map.get(key) ?? {
      id: key,
      title: track.album,
      artist: track.albumArtist,
      year: track.year,
      trackCount: 0,
      duration: 0,
      coverTrackId: track.hasCover ? track.id : undefined
    };
    current.trackCount += 1;
    current.duration += track.duration || 0;
    current.coverTrackId ||= track.hasCover ? track.id : undefined;
    map.set(key, current);
  }
  return [...map.values()].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
}

export function filterTracks(tracks: Track[], query = '') {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return tracks;
  return tracks.filter((track) =>
    [track.title, track.artist, track.album, track.albumArtist, track.genre.join(' '), track.relPath]
      .join(' ')
      .toLocaleLowerCase()
      .includes(q)
  );
}
