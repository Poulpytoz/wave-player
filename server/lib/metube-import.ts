import fs from 'node:fs/promises';
import path from 'node:path';
import type { LibraryFolder, Track } from '../types.js';
import { compareTracks, fileKey, findAudioFiles, isTemporaryDownload, readAudioTrack } from './library.js';
import { allowedMusicFolder, allowedTrackPath, inside } from './music-paths.js';
import { readLibrary, readLibraryFolders, updateLibrary } from './store.js';

interface Download {
  file: string;
  folder: LibraryFolder;
  size: number;
  mtimeMs: number;
}

interface Observation extends Download {
  stableSince: number;
  retryAt: number;
}

const BATCH_SIZE = 8;
const RETRY_MS = 60_000;
const sameFile = (a: Pick<Download, 'size' | 'mtimeMs'> | undefined, b: Pick<Download, 'size' | 'mtimeMs'>) =>
  a?.size === b.size && a.mtimeMs === b.mtimeMs;

export function createMeTubeDetector(root: string, stableMs = 15_000) {
  const pending = new Map<string, Observation>();

  async function ready(now = Date.now()) {
    const folders = (await readLibraryFolders()).filter(folder => folder.enabled && inside(root, path.resolve(folder.path)));
    if (!folders.length) {
      pending.clear();
      return [];
    }
    const current = new Map((await readLibrary()).tracks.map(track => [fileKey(track.path), track]));
    const seen = new Set<string>();
    const eligible: Download[] = [];
    for (const folder of folders) {
      const files = await allowedMusicFolder(folder.path).then(findAudioFiles).catch(() => []);
      for (const file of files) {
        const key = fileKey(file);
        if (seen.has(key) || isTemporaryDownload(file, root)) continue;
        seen.add(key);
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile() || !stat.size || sameFile(current.get(key), stat)) {
          pending.delete(key);
          continue;
        }
        const previous = pending.get(key);
        if (!sameFile(previous, stat) || previous?.folder.id !== folder.id) {
          pending.set(key, { file, folder, size: stat.size, mtimeMs: stat.mtimeMs, stableSince: now, retryAt: now });
          continue;
        }
        if (now >= previous.retryAt && now - previous.stableSince >= stableMs && eligible.length < BATCH_SIZE) {
          eligible.push(previous);
        }
      }
    }
    for (const key of pending.keys()) if (!seen.has(key)) pending.delete(key);
    return eligible;
  }

  function attempted(files: Download[]) {
    const retryAt = Date.now() + RETRY_MS;
    for (const file of files) {
      const observation = pending.get(fileKey(file.file));
      if (observation) observation.retryAt = retryAt;
    }
  }

  return { ready, attempted };
}

export async function importMeTubeFiles(files: Download[]) {
  const indexed = new Map((await readLibrary()).tracks.map(track => [fileKey(track.path), track]));
  const inspected: Track[] = [];
  let failed = 0;

  for (const { file, folder, size, mtimeMs } of files) {
    try {
      await allowedTrackPath(file, folder.path);
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size !== size || stat.mtimeMs !== mtimeMs) continue;
      const track = await readAudioTrack(file, folder, indexed.get(fileKey(file)), true);
      const after = await fs.stat(file);
      if (sameFile(track, after)) inspected.push(track);
    } catch {
      failed++;
    }
  }

  const imported: Track[] = [];
  const library = await updateLibrary(async current => {
    const folders = await readLibraryFolders();
    const enabled = new Map(folders.filter(folder => folder.enabled).map(folder => [folder.id, folder]));
    const tracks = new Map(current.tracks.map(track => [fileKey(track.path), track]));
    for (const track of inspected) {
      const key = fileKey(track.path);
      const folder = enabled.get(track.libraryFolderId);
      if (!folder || !inside(path.resolve(folder.path), track.path) || sameFile(tracks.get(key), track)) continue;
      const updated = { ...track, libraryFolderName: folder.name };
      tracks.set(key, updated);
      imported.push(updated);
    }
    if (!imported.length) return current;
    return {
      ...current,
      generatedAt: new Date().toISOString(),
      libraryFolders: folders,
      tracks: [...tracks.values()].sort(compareTracks)
    };
  });
  return { library, imported, failed };
}
