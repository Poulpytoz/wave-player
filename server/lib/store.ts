import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LibraryFolder, LibraryIndex, ListeningHistory, TrackMarkers } from '../types.js';
import { config } from './config.js';
import { stableId } from './ids.js';

function defaultFolder(): LibraryFolder {
  return {
    id: stableId(config.musicLibraryPath),
    name: path.basename(config.musicLibraryPath) || 'Bibliotheque',
    path: config.musicLibraryPath,
    enabled: true,
    createdAt: new Date().toISOString()
  };
}

export const paths = {
  library: path.join(config.dataDir, 'library.json'),
  settings: path.join(config.dataDir, 'settings.json'),
  listening: path.join(config.dataDir, 'listening.json'),
  markers: path.join(config.dataDir, 'markers.json'),
  state: path.join(config.dataDir, 'state.json'),
  peaksDir: path.join(config.dataDir, 'peaks'),
  coversDir: path.join(config.dataDir, 'covers')
};

export async function ensureDataDirs() {
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(paths.peaksDir, { recursive: true });
  await fs.mkdir(paths.coversDir, { recursive: true });
}

type Update<T> = (current: T) => T | Promise<T>;

function jsonStore<T>(file: string, initial: () => T | Promise<T>, normalize: Update<T> = data => data) {
  let cached: Promise<T> | undefined;
  let pendingWrite = Promise.resolve();

  const read = () => cached ??= (async () => {
    await ensureDataDirs();
    try {
      return await normalize(JSON.parse(await fs.readFile(file, 'utf8')) as T);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial();
      throw error;
    }
  })().catch(error => {
    cached = undefined;
    throw error;
  });

  const update = (change: Update<T>) => {
    const saved = pendingWrite.then(async () => {
      const current = await read();
      const next = await change(current);
      if (next === current) return current;
      const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify(next, null, 2), 'utf8');
        await fs.rename(temporary, file);
        cached = Promise.resolve(next);
        return next;
      } finally {
        await fs.rm(temporary, { force: true });
      }
    });
    // A failed write must not block subsequent requests.
    pendingWrite = saved.then(() => undefined, () => undefined);
    return saved;
  };

  return { read, update };
}

const settings = jsonStore<{ libraryFolders: LibraryFolder[] }>(
  paths.settings,
  () => ({ libraryFolders: [defaultFolder()] }),
  saved => ({ ...saved, libraryFolders: saved.libraryFolders?.length ? saved.libraryFolders : [defaultFolder()] })
);

export async function readLibraryFolders() {
  return (await settings.read()).libraryFolders;
}

export async function updateLibraryFolders(change: Update<LibraryFolder[]>) {
  const updated = await settings.update(async current => ({
    ...current,
    libraryFolders: await change(current.libraryFolders)
  }));
  return updated.libraryFolders;
}

const library = jsonStore<LibraryIndex>(paths.library, async () => ({
  generatedAt: new Date(0).toISOString(),
  libraryPath: config.musicLibraryPath,
  libraryFolders: await readLibraryFolders(),
  tracks: [],
  playlists: [],
  favorites: []
}), async saved => ({
  ...saved,
  libraryFolders: saved.libraryFolders ?? await readLibraryFolders(),
  playlists: saved.playlists ?? [],
  favorites: saved.favorites ?? []
}));

const listening = jsonStore<ListeningHistory>(paths.listening, () => ({ events: [], stats: {} }));
const markers = jsonStore<Record<string, TrackMarkers>>(paths.markers, () => ({}));

export const { read: readLibrary, update: updateLibrary } = library;
export const { read: readListeningHistory, update: updateListeningHistory } = listening;
export const { read: readTrackMarkers, update: updateTrackMarkers } = markers;
