import 'dotenv/config';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { installSecurity } from './lib/security.js';
import { nanoid } from 'nanoid';
import { config } from './lib/config.js';
import { allowedMusicFolder, allowedTrackPath } from './lib/music-paths.js';
import { buildAlbums, buildArtists, filterTracks, scanLibrary } from './lib/library.js';
import { generatePeaksForLibrary } from './lib/peaks.js';
import { getCompactWaveform } from './lib/compact-waveform.js';
import { WAVEFORM_BAR_COUNT } from './lib/waveform.js';
import { createMeTubeDetector, importMeTubeFiles } from './lib/metube-import.js';
import { buildSmartPlaylists } from './lib/smartPlaylists.js';
import {
  paths,
  readLibrary,
  readLibraryFolders,
  readListeningHistory,
  readTrackMarkers,
  updateLibrary,
  updateLibraryFolders,
  updateListeningHistory,
  updateTrackMarkers
} from './lib/store.js';
import { stableId } from './lib/ids.js';
import type { LibraryFolder, Playlist, Track } from './types.js';

const app = express();

class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type TaskKind = 'scan' | 'peaks' | 'scan+peaks' | 'metube';
type TaskState = 'idle' | 'running' | 'completed' | 'failed';

interface TaskStatus {
  kind: TaskKind;
  state: TaskState;
  startedAt: string;
  updatedAt: string;
  total: number;
  processed: number;
  generated?: number;
  skipped?: number;
  failed?: number;
  currentLabel?: string;
  message?: string;
  error?: string;
  result?: Record<string, unknown>;
}

let currentTask: TaskStatus | null = null;

function updateTask(patch: Partial<TaskStatus>) {
  if (!currentTask) return;
  currentTask = {
    ...currentTask,
    ...patch,
    updatedAt: new Date().toISOString()
  };
}

function startTask(kind: TaskKind, message: string) {
  if (currentTask?.state === 'running') return null;
  const now = new Date().toISOString();
  currentTask = {
    kind,
    state: 'running',
    startedAt: now,
    updatedAt: now,
    total: 0,
    processed: 0,
    message
  };
  return currentTask;
}

installSecurity(app);

function getForwardedClientIp(req: express.Request) {
  const forwardedFor = req.header('x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first.replace(/^::ffff:/, '');
  }
  const forwarded = req.header('forwarded');
  if (forwarded) {
    const match = forwarded.match(/for=(?:"?\[?)([^;\],"]+)/i);
    if (match?.[1]) return match[1].replace(/^::ffff:/, '');
  }
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function getAccessMode(req: express.Request) {
  const clientIp = getForwardedClientIp(req);
  const isLocal =
    clientIp === '127.0.0.1' ||
    clientIp === '::1' ||
    /^192\.168\.1\.\d{1,3}$/.test(clientIp);
  return {
    mode: isLocal ? 'local' as const : 'remote' as const,
    clientIp
  };
}

function publicTrack(track: Track, markers: Awaited<ReturnType<typeof readTrackMarkers>> = {}) {
  return {
    ...track,
    path: undefined,
    streamUrl: `/media/tracks/${track.id}?v=original-2&mtime=${track.mtimeMs}`,
    coverUrl: track.hasCover ? `/api/tracks/${track.id}/cover?mtime=${track.mtimeMs}` : null,
    peaksUrl: track.hasPeaks ? `/api/tracks/${track.id}/peaks?v=rms-2&mtime=${track.mtimeMs}` : null,
    markers: markers[track.id] ?? null
  };
}

function publicLibraryFolder(folder: LibraryFolder) {
  return {
    ...folder,
    trackCount: 0
  };
}

async function getTrackOr404(id: string, res: express.Response) {
  const library = await readLibrary();
  const track = library.tracks.find((item) => item.id === id);
  if (!track) {
    res.status(404).json({ error: 'Track not found' });
    return null;
  }
  const resolved = path.resolve(track.path);
  const folders = await readLibraryFolders();
  const folder = folders.find((item) => item.id === track.libraryFolderId);
  const libraryRoot = path.resolve(folder?.path ?? config.musicLibraryPath);
  await allowedTrackPath(track.path, libraryRoot);
  const relative = path.relative(libraryRoot, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.status(403).json({ error: 'Invalid track path' });
    return null;
  }
  return track;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'synology-wave-player' });
});

app.get('/api/access-context', (req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.json(getAccessMode(req));
});

app.get('/api/tasks/current', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(currentTask ?? { state: 'idle' });
});

app.post('/api/scan', async (req, res, next) => {
  try {
    const shouldGeneratePeaks = req.query.peaks === 'true' || req.body?.generatePeaks === true;
    const task = startTask(shouldGeneratePeaks ? 'scan+peaks' : 'scan', 'Scan de la bibliotheque');
    if (!task) return res.status(409).json({ error: 'Another task is already running', task: currentTask });

    const forcePeaks = req.body?.forcePeaks === true;
    void (async () => {
      try {
        const library = await scanLibrary({
          onProgress(progress) {
            updateTask({
              total: progress.total,
              processed: progress.processed,
              currentLabel: progress.currentPath,
              message: progress.phase === 'discover' ? 'Decouverte des fichiers' : 'Lecture des metadonnees'
            });
          }
        });
        if (shouldGeneratePeaks) {
          updateTask({
            total: library.tracks.length,
            processed: 0,
            currentLabel: undefined,
            message: 'Generation des waveforms'
          });
          const peaks = await generatePeaksForLibrary({
            library,
            force: forcePeaks,
            onProgress(progress) {
              updateTask({
                total: progress.total,
                processed: progress.processed,
                generated: progress.generated,
                skipped: progress.skipped,
                failed: progress.failed,
                currentLabel: progress.currentTitle,
                message: 'Generation des waveforms'
              });
            }
          });
          updateTask({
            state: 'completed',
            total: peaks.library.tracks.length,
            processed: peaks.library.tracks.length,
            generated: peaks.generated,
            skipped: peaks.skipped,
            failed: peaks.failed.length,
            message: 'Scan et generation termines',
            result: {
              generatedAt: peaks.library.generatedAt,
              count: peaks.library.tracks.length,
              errors: peaks.failed.slice(0, 12).map((item) => ({ title: item.title, error: item.error }))
            }
          });
          return;
        }

        updateTask({
          state: 'completed',
          total: library.tracks.length,
          processed: library.tracks.length,
          message: 'Scan termine',
          result: {
            generatedAt: library.generatedAt,
            count: library.tracks.length
          }
        });
      } catch (error) {
        updateTask({
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
          message: 'La tache a echoue'
        });
      }
    })();

    res.status(202).json({ accepted: true, task });
  } catch (error) {
    next(error);
  }
});

app.post('/api/peaks', async (req, res, next) => {
  try {
    const task = startTask('peaks', 'Generation des waveforms');
    if (!task) return res.status(409).json({ error: 'Another task is already running', task: currentTask });

    void (async () => {
      try {
        const peaks = await generatePeaksForLibrary({
          force: req.body?.force === true,
          onProgress(progress) {
            updateTask({
              total: progress.total,
              processed: progress.processed,
              generated: progress.generated,
              skipped: progress.skipped,
              failed: progress.failed,
              currentLabel: progress.currentTitle,
              message: 'Generation des waveforms'
            });
          }
        });
        updateTask({
          state: 'completed',
          total: peaks.library.tracks.length,
          processed: peaks.library.tracks.length,
          generated: peaks.generated,
          skipped: peaks.skipped,
          failed: peaks.failed.length,
          message: 'Generation terminee',
          result: {
            generatedAt: peaks.library.generatedAt,
            count: peaks.library.tracks.length,
            errors: peaks.failed.slice(0, 12).map((item) => ({ title: item.title, error: item.error }))
          }
        });
      } catch (error) {
        updateTask({
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
          message: 'La tache a echoue'
        });
      }
    })();

    res.status(202).json({ accepted: true, task });
  } catch (error) {
    next(error);
  }
});

app.get('/api/library', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'private, no-cache');
    const library = await readLibrary();
    const history = await readListeningHistory();
    const markers = await readTrackMarkers();
    const tracks = filterTracks(library.tracks, String(req.query.q ?? ''));
    const folderCounts = new Map<string, number>();
    for (const track of library.tracks) {
      folderCounts.set(track.libraryFolderId, (folderCounts.get(track.libraryFolderId) ?? 0) + 1);
    }
    res.json({
      generatedAt: library.generatedAt,
      allowedMusicRoots: config.allowedMusicRoots,
      tracks: tracks.map((track) => publicTrack(track, markers)),
      artists: buildArtists(library.tracks),
      albums: buildAlbums(library.tracks),
      playlists: library.playlists,
      smartPlaylists: buildSmartPlaylists(library, history),
      favorites: library.favorites,
      listeningStats: history.stats,
      libraryFolders: library.libraryFolders.map((folder) => ({
        ...publicLibraryFolder(folder),
        trackCount: folderCounts.get(folder.id) ?? 0
      }))
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/library-folders', async (_req, res, next) => {
  try {
    const folders = await readLibraryFolders();
    const library = await readLibrary();
    const folderCounts = new Map<string, number>();
    for (const track of library.tracks) {
      folderCounts.set(track.libraryFolderId, (folderCounts.get(track.libraryFolderId) ?? 0) + 1);
    }
    res.json(folders.map((folder) => ({ ...folder, trackCount: folderCounts.get(folder.id) ?? 0 })));
  } catch (error) {
    next(error);
  }
});

app.post('/api/library-folders', async (req, res, next) => {
  try {
    const rawPath = String(req.body.path ?? '').trim();
    if (!rawPath) return res.status(400).json({ error: 'Folder path is required' });
    const folderPath = await allowedMusicFolder(rawPath);
    const stat = await fsp.stat(folderPath).catch(() => null);
    if (!stat?.isDirectory()) return res.status(400).json({ error: 'Folder does not exist or is not a directory' });
    const folder: LibraryFolder = {
      id: stableId(folderPath),
      name: String(req.body.name ?? (path.basename(folderPath) || 'Bibliotheque')).slice(0, 80),
      path: folderPath,
      enabled: req.body.enabled !== false,
      createdAt: new Date().toISOString()
    };
    await updateLibraryFolders(folders => {
      if (folders.some(item => path.resolve(item.path).toLocaleLowerCase() === folderPath.toLocaleLowerCase())) {
        throw new RequestError(409, 'Folder already exists');
      }
      return [...folders, folder];
    });
    res.status(201).json(folder);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library-folders/:id', async (req, res, next) => {
  try {
    const nextFolders = await updateLibraryFolders(async folders => {
      const existingFolder = folders.find(folder => folder.id === req.params.id);
      if (!existingFolder) throw new RequestError(404, 'Folder not found');
      if (req.body.enabled === true) await allowedMusicFolder(existingFolder.path);
      return folders.map(folder => folder.id === req.params.id ? {
        ...folder,
        name: typeof req.body.name === 'string' ? req.body.name.slice(0, 80) : folder.name,
        enabled: typeof req.body.enabled === 'boolean' ? req.body.enabled : folder.enabled
      } : folder);
    });
    res.json(nextFolders.find((folder) => folder.id === req.params.id));
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library-folders/:id', async (req, res, next) => {
  try {
    await updateLibraryFolders(folders => {
      const nextFolders = folders.filter(folder => folder.id !== req.params.id);
      if (!nextFolders.length) throw new RequestError(400, 'At least one library folder is required');
      return nextFolders;
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/tracks', async (req, res, next) => {
  try {
    const library = await readLibrary();
    const markers = await readTrackMarkers();
    res.json(filterTracks(library.tracks, String(req.query.q ?? '')).map((track) => publicTrack(track, markers)));
  } catch (error) {
    next(error);
  }
});

app.get('/api/artists', async (_req, res, next) => {
  try {
    res.json(buildArtists((await readLibrary()).tracks));
  } catch (error) {
    next(error);
  }
});

app.get('/api/albums', async (_req, res, next) => {
  try {
    res.json(buildAlbums((await readLibrary()).tracks));
  } catch (error) {
    next(error);
  }
});

app.get('/api/playlists', async (_req, res, next) => {
  try {
    res.json((await readLibrary()).playlists);
  } catch (error) {
    next(error);
  }
});

app.post('/api/playlists', async (req, res, next) => {
  try {
    const id = nanoid(12);
    const updated = await updateLibrary(library => {
      const validIds = new Set(library.tracks.map(track => track.id));
      const playlist: Playlist = {
        id,
        name: String(req.body.name ?? 'Nouvelle playlist').slice(0, 80),
        trackIds: Array.isArray(req.body.trackIds) ? req.body.trackIds.filter((trackId: string) => validIds.has(trackId)) : [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      return { ...library, playlists: [...library.playlists, playlist] };
    });
    res.status(201).json(updated.playlists.find(item => item.id === id));
  } catch (error) {
    next(error);
  }
});

app.put('/api/playlists/:id', async (req, res, next) => {
  try {
    const updated = await updateLibrary(library => {
      if (!library.playlists.some(playlist => playlist.id === req.params.id)) throw new RequestError(404, 'Playlist not found');
      const validIds = new Set(library.tracks.map(track => track.id));
      const playlists = library.playlists.map(playlist => playlist.id === req.params.id ? {
        ...playlist,
        name: typeof req.body.name === 'string' ? req.body.name.slice(0, 80) : playlist.name,
        trackIds: Array.isArray(req.body.trackIds) ? req.body.trackIds.filter((id: string) => validIds.has(id)) : playlist.trackIds,
        updatedAt: new Date().toISOString()
      } : playlist);
      return { ...library, playlists };
    });
    res.json(updated.playlists.find(playlist => playlist.id === req.params.id));
  } catch (error) {
    next(error);
  }
});

app.get('/api/favorites', async (_req, res, next) => {
  try {
    res.json((await readLibrary()).favorites);
  } catch (error) {
    next(error);
  }
});

app.get('/api/smart-playlists', async (_req, res, next) => {
  try {
    const library = await readLibrary();
    const history = await readListeningHistory();
    res.json(buildSmartPlaylists(library, history));
  } catch (error) {
    next(error);
  }
});

app.get('/api/listening', async (_req, res, next) => {
  try {
    res.json(await readListeningHistory());
  } catch (error) {
    next(error);
  }
});

app.post('/api/listening', async (req, res, next) => {
  try {
    const library = await readLibrary();
    const trackId = String(req.body?.trackId ?? '');
    if (!library.tracks.some((track) => track.id === trackId)) return res.status(404).json({ error: 'Track not found' });
    const duration = Number(req.body?.seconds ?? 0);
    if (!Number.isFinite(duration)) return res.status(400).json({ error: 'Invalid listening duration' });
    const seconds = Math.max(0, Math.min(duration, 86400));
    const playedAt = new Date().toISOString();
    const history = await updateListeningHistory(current => {
      const previous = current.stats[trackId];
      const stats = {
        trackId,
        playCount: (previous?.playCount ?? 0) + 1,
        lastPlayedAt: playedAt,
        totalSeconds: (previous?.totalSeconds ?? 0) + seconds
      };
      return {
        events: [{ trackId, playedAt, seconds }, ...current.events].slice(0, 1000),
        stats: { ...current.stats, [trackId]: stats }
      };
    });
    res.status(201).json(history.stats[trackId]);
  } catch (error) {
    next(error);
  }
});

app.put('/api/favorites/:id', async (req, res, next) => {
  try {
    const updated = await updateLibrary(library => {
      const ids = new Set(library.favorites);
      if (req.body?.favorite === false) ids.delete(req.params.id);
      else if (library.tracks.some(track => track.id === req.params.id)) ids.add(req.params.id);
      return { ...library, favorites: [...ids] };
    });
    res.json(updated.favorites);
  } catch (error) {
    next(error);
  }
});

app.get('/api/tracks/:id/cover', async (req, res, next) => {
  try {
    const track = await getTrackOr404(req.params.id, res);
    if (!track) return;
    if (!track.hasCover) return res.status(404).json({ error: 'Cover not found' });
    const cover = path.join(paths.coversDir, `${track.id}.jpg`);
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.type('jpg').sendFile(cover);
  } catch (error) {
    next(error);
  }
});

app.put('/api/tracks/:id/markers', async (req, res, next) => {
  try {
    const library = await readLibrary();
    const track = library.tracks.find((item) => item.id === req.params.id);
    if (!track) return res.status(404).json({ error: 'Track not found' });

    const start = req.body.start == null ? undefined : Number(req.body.start);
    const end = req.body.end == null ? undefined : Number(req.body.end);
    const duration = track.duration || Number.POSITIVE_INFINITY;

    if (start != null && (!Number.isFinite(start) || start < 0 || start >= duration)) {
      return res.status(400).json({ error: 'Invalid start marker' });
    }
    if (end != null && (!Number.isFinite(end) || end <= 0 || end > duration + 0.5)) {
      return res.status(400).json({ error: 'Invalid end marker' });
    }
    if (start != null && end != null && start >= end) {
      return res.status(400).json({ error: 'Start marker must be before end marker' });
    }

    const marker = start == null && end == null ? null : {
      ...(start != null ? { start } : {}),
      ...(end != null ? { end } : {}),
      updatedAt: new Date().toISOString()
    };
    await updateTrackMarkers(current => {
      const updated = { ...current };
      if (marker) updated[track.id] = marker;
      else delete updated[track.id];
      return updated;
    });
    res.json(marker);
  } catch (error) {
    next(error);
  }
});

app.get('/api/tracks/:id/peaks', async (req, res, next) => {
  try {
    const track = await getTrackOr404(req.params.id, res);
    if (!track) return;
    if (req.query.bars === String(WAVEFORM_BAR_COUNT)) {
      const compact = await getCompactWaveform(track);
      if (!compact) return res.status(404).json({ error: 'No precomputed peaks for this track' });
      res.setHeader('Cache-Control', 'private, no-cache');
      return res.json(compact);
    }
    const peaksPath = path.join(paths.peaksDir, `${track.id}.json`);
    const json = await fsp.readFile(peaksPath, 'utf8').catch(() => null);
    if (!json) return res.status(404).json({ error: 'No precomputed peaks for this track' });
    res.setHeader('Cache-Control', 'private, no-cache');
    res.type('json').send(json);
  } catch (error) {
    next(error);
  }
});

app.get('/media/tracks/:id', async (req, res, next) => {
  try {
    const track = await getTrackOr404(req.params.id, res);
    if (!track) return;
    res.type(track.mime || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.resolve(track.path), { cacheControl: false, dotfiles: 'allow' });
  } catch (error) {
    next(error);
  }
});

app.use(['/api', '/media'], (_req, res) => res.status(404).json({ error: 'Route not found' }));

app.use(express.static(path.join(process.cwd(), 'dist/client'), {
  fallthrough: true,
  setHeaders(res, filePath) {
    res.setHeader('Cache-Control', filePath.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache');
  }
}));

app.get('/{*path}', (_req, res) => {
  const index = path.join(process.cwd(), 'dist/client/index.html');
  if (fs.existsSync(index)) res.setHeader('Cache-Control', 'no-cache').sendFile(index);
  else res.status(404).json({ error: 'Frontend not built. Run npm run dev or npm run build.' });
});

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  const status = (error as { status?: number })?.status;
  const clientStatus = status && [400, 403, 404, 409, 413, 415, 416, 503].includes(status) ? status : 500;
  if (clientStatus === 416) {
    const range = (error as { headers?: Record<string, string> }).headers?.['Content-Range'];
    if (range) res.setHeader('Content-Range', range);
  }
  res.setHeader('Cache-Control', 'no-store');
  console.error('Request failed', { method: _req.method, path: _req.path, status: clientStatus });
  res.status(clientStatus).type('json').json({ error: error instanceof RequestError ? error.message : clientStatus === 500 ? 'Internal server error' : clientStatus === 403
    ? 'Dossier ou requête non autorisé' : 'Invalid request' });
});

const server = app.listen(config.port, () => {
  console.log(`Wave Player API listening on http://0.0.0.0:${config.port}`);
  console.log(`Library: ${config.musicLibraryPath}`);
});

if (config.metubeAutoImport) {
  const detector = createMeTubeDetector(config.metubeImportPath);
  let polling = false;
  const importDownloads = async () => {
    if (polling || currentTask?.state === 'running') return;
    polling = true;
    let started = false;
    try {
      const files = await detector.ready();
      if (!files.length || !startTask('metube', 'Import des nouveaux titres MeTube')) return;
      started = true;
      detector.attempted(files);
      updateTask({ total: files.length });
      const { library, imported, failed } = await importMeTubeFiles(files);
      const peaks = imported.length ? await generatePeaksForLibrary({
        library: { ...library, tracks: imported },
        onProgress(progress) {
          updateTask({
            total: progress.total,
            processed: progress.processed,
            generated: progress.generated,
            skipped: progress.skipped,
            failed: failed + progress.failed,
            currentLabel: progress.currentTitle,
            message: 'Formes d’onde des titres MeTube'
          });
        }
      }) : null;
      updateTask({
        state: 'completed',
        total: files.length,
        processed: files.length,
        currentLabel: undefined,
        failed: failed + (peaks?.failed.length ?? 0),
        message: imported.length ? `MeTube · ${imported.length} titre(s) importé(s)` : 'Aucun nouveau titre MeTube importé',
        result: {
          generatedAt: (peaks?.library ?? library).generatedAt,
          imported: imported.length
        }
      });
    } catch {
      if (started) updateTask({ state: 'failed', message: 'L’import MeTube a échoué', error: 'Vérifie le montage MeTube et le stockage de Wave.' });
    } finally {
      polling = false;
    }
  };
  const timer = setInterval(() => void importDownloads(), 10_000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  void importDownloads();
}

