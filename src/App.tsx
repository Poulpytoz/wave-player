import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUpDown, Database, FolderCog, Heart, Library as LibraryIcon, ListMusic, Search, MonitorSmartphone, ShieldCheck, Sparkles, Wifi } from 'lucide-react';
import { Library, type LibraryView } from './components/Library';
import { MiniPlayer } from './components/MiniPlayer';
import { PlaybackDiagnostics } from './components/PlaybackDiagnostics';
import { UpNext } from './components/UpNext';
import { WaveformPlayer } from './components/WaveformPlayer';
import {
  addLibraryFolder,
  ApiError,
  clearToken,
  deleteLibraryFolder,
  forgetSession,
  generatePeaks,
  getAccessContext,
  getCurrentTask,
  getLibrary,
  getToken,
  isUnauthorizedError,
  rescanLibrary,
  setFavorite,
  setToken,
  updateLibraryFolder,
  updateTrackMarkers
} from './lib/api';
import { mockLibrary } from './lib/mock';
import { readLocal, writeLocal } from './lib/storage';
import { detectClientLanIp } from './lib/network';
import { useLocalStorage } from './hooks/useLocalStorage';
import { usePlayer } from './hooks/usePlayer';
import type { AccessContext, LibraryFolder, LibraryResponse, TaskStatus, Track } from './types/music';
import './styles.css';

const LibraryFolders = lazy(() => import('./components/LibraryFolders').then((module) => ({ default: module.LibraryFolders })));
const TaskCenter = lazy(() => import('./components/TaskCenter').then((module) => ({ default: module.TaskCenter })));

const ConnectedDevices = lazy(() => import('./components/ConnectedDevices').then(module => ({ default: module.ConnectedDevices })));

type View = LibraryView | 'folders' | 'tasks' | 'devices';
type AccessModeOverride = 'auto' | 'local' | 'remote';

const LIBRARY_CACHE_KEY = 'wave.libraryCache.v1';

function readCachedLibrary() {
  const raw = readLocal(LIBRARY_CACHE_KEY);
  if (!raw) return null;
  try {
    const cached = JSON.parse(raw) as LibraryResponse | null;
    return cached && Array.isArray(cached.tracks) && Array.isArray(cached.favorites) ? cached : null;
  } catch {
    return null;
  }
}

function writeCachedLibrary(library: LibraryResponse) {
  writeLocal(LIBRARY_CACHE_KEY, JSON.stringify(library));
}

function taskSignature(task: TaskStatus | null) {
  if (!task?.startedAt || !task.kind) return '';
  return `${task.kind}:${task.startedAt}`;
}

export default function App() {
  const [library, setLibrary] = useState<LibraryResponse>(() => readCachedLibrary() ?? mockLibrary);
  const [authToken, setAuthToken] = useState(() => getToken());
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<View>('tracks');
  const [showDiagnostics, setShowDiagnostics] = useState(() => new URLSearchParams(window.location.search).has('diagnostic'));
  const [swapPanels, setSwapPanels] = useLocalStorage('wave.swapPanels', false);
  const isLibraryView = view !== 'folders' && view !== 'tasks' && view !== 'devices';
  const [isMock, setIsMock] = useState(() => library === mockLibrary);
  const [status, setStatus] = useState(() =>
    library !== mockLibrary
      ? `${library.tracks.length} titres en cache local.`
      : "Mode interface : donnees mock tant que la bibliotheque n'est pas scannee."
  );
  const [accessContext, setAccessContext] = useState<AccessContext | null>(null);
  const [accessModeOverride, setAccessModeOverride] = useLocalStorage<AccessModeOverride>('wave.accessModeOverride', 'auto');
  const [task, setTask] = useState<TaskStatus | null>(null);
  const refreshedTaskSignatureRef = useRef('');
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);

  const tracks = useMemo(() => library.tracks, [library.tracks]);
  const player = usePlayer(tracks, {
    enabled: !isMock,
    onRecorded: stats => setLibrary(current => ({ ...current, listeningStats: { ...current.listeningStats, [stats.trackId]: stats } }))
  });
  const effectiveAccessContext = useMemo(() => {
    if (!accessContext) return null;
    if (accessModeOverride === 'local') return { ...accessContext, mode: 'local' as const };
    if (accessModeOverride === 'remote') return { ...accessContext, mode: 'remote' as const };
    return accessContext;
  }, [accessContext, accessModeOverride]);

  const refreshLibrary = async (isCurrent: () => boolean) => {
    const next = await getLibrary('');
    if (!isCurrent()) return;
    setLibrary(next);
    setIsMock(false);
    writeCachedLibrary(next);
    setStatus(`${next.tracks.length} titres indexes • ${new Date(next.generatedAt).toLocaleString('fr-FR')}`);
    return next;
  };

  useEffect(() => {
    if (!authToken) return;
    const cached = readCachedLibrary();
    if (cached) {
      setLibrary(cached);
      setIsMock(false);
      setStatus(`${cached.tracks.length} titres en cache • ${new Date(cached.generatedAt).toLocaleString('fr-FR')}`);
    }

    let cancelled = false;
    const handle = window.setTimeout(() => {
      // Library already filters locally. Keep the full collection for the player
      // so searching cannot remove the playing track or its upcoming queue.
      const request = getLibrary('');
      request
        .then((data) => {
          if (cancelled) return;
          setLibrary(data);
          setIsMock(false);
          writeCachedLibrary(data);
          setStatus(`${data.tracks.length} titres indexes • ${new Date(data.generatedAt).toLocaleString('fr-FR')}`);
        })
        .catch((error) => {
          if (cancelled) return;
          if (isUnauthorizedError(error)) {
            forgetSession();
            setAuthToken('');
            setAuthError('Session expirée. Reconnecte-toi.');
            setStatus('Authentification requise pour charger la bibliotheque.');
            return;
          }
          setStatus("API non joignable : l'interface reste utilisable avec le dernier cache.");
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [authToken]);

  useEffect(() => {
    if (!authToken) {
      setAccessContext(null);
      return;
    }
    Promise.all([getAccessContext().catch(() => null), detectClientLanIp().catch(() => null)])
      .then(([serverContext, clientLanIp]) => {
        if (clientLanIp) {
          setAccessContext({ mode: 'local', clientIp: clientLanIp });
          return;
        }
        if (serverContext) setAccessContext(serverContext);
      })
      .catch(() => undefined);
  }, [authToken]);

  useEffect(() => {
    if (!authToken) {
      setTask(null);
      return;
    }
    let cancelled = false;
    let polling = false;
    const run = async () => {
      if (polling || document.visibilityState === 'hidden') return;
      polling = true;
      try {
        const nextTask = await getCurrentTask();
        if (cancelled) return;
        setTask(nextTask);
        const signature = taskSignature(nextTask);
        if (signature && nextTask.state === 'completed' && refreshedTaskSignatureRef.current !== signature) {
          if (nextTask.kind !== 'metube' || Number(nextTask.result?.imported) > 0) await refreshLibrary(() => !cancelled);
          if (!cancelled) refreshedTaskSignatureRef.current = signature;
        }
      } catch {
        if (!cancelled) setTask(null);
      } finally {
        polling = false;
      }
    };

    void run();
    const interval = window.setInterval(run, task?.state === 'running' ? 1500 : view === 'tasks' ? 6000 : 15000);
    document.addEventListener('visibilitychange', run);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', run);
    };
  }, [authToken, task?.state, view]);

  const startLibraryTask = async (request: () => Promise<{ task: TaskStatus }>, message: string) => {
    try {
      const response = await request();
      setTask(response.task);
      setStatus(message);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setStatus('Une tâche est déjà en cours. Réessaie après sa fin.');
        const current = await getCurrentTask().catch(() => null);
        if (current) setTask(current);
      } else {
        setStatus('Impossible de lancer la tâche. Vérifie la connexion.');
      }
    }
  };

  const handleRescan = (withPeaks = false) => startLibraryTask(
    () => rescanLibrary({ generatePeaks: withPeaks }),
    withPeaks ? 'Scan et génération des formes d’onde lancés.' : 'Scan de la bibliothèque lancé.'
  );

  const handleGeneratePeaks = () => startLibraryTask(generatePeaks, 'Génération des formes d’onde lancée.');


  const handleFavorite = useCallback(async (track: Track, favorite: boolean) => {
    const selected = isMock ? favorite : (await setFavorite(track.id, favorite)).includes(track.id);
    setLibrary(current => {
      const ids = new Set(current.favorites);
      if (selected) ids.add(track.id);
      else ids.delete(track.id);
      return { ...current, favorites: [...ids] };
    });
  }, [isMock]);

  const handleCurrentFavorite = () => {
    const track = player.currentTrack;
    if (!track) return;
    handleFavorite(track, !library.favorites.includes(track.id)).catch(() => undefined);
  };

  const handleAddFolder = async (path: string, name?: string) => {
    await addLibraryFolder(path, name);
    await handleRescan();
  };

  const handleToggleFolder = async (folder: LibraryFolder, enabled: boolean) => {
    await updateLibraryFolder(folder.id, { enabled });
    await handleRescan();
  };

  const handleDeleteFolder = async (folder: LibraryFolder) => {
    await deleteLibraryFolder(folder.id);
    await handleRescan();
  };

  const handleMarkersChange = async (start?: number, end?: number) => {
    const track = player.currentTrack;
    if (!track) return;
    const markers = isMock
      ? (start == null && end == null ? null : { start, end, updatedAt: new Date().toISOString() })
      : await updateTrackMarkers(track.id, start, end);
    setLibrary((current) => ({
      ...current,
      tracks: current.tracks.map((item) => (item.id === track.id ? { ...item, markers } : item))
    }));
  };

  const handleAuthSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextToken = tokenInput.trim();
    if (!nextToken) {
      setAuthError("Entre un token d'acces.");
      return;
    }

    try {
      await setToken(nextToken);
      const data = await getLibrary('');
      setAuthToken('session');
      setTokenInput('');
      setAuthError('');
      setLibrary(data);
      setIsMock(false);
      writeCachedLibrary(data);
      setStatus(`${data.tracks.length} titres indexes • ${new Date(data.generatedAt).toLocaleString('fr-FR')}`);
      const access = await getAccessContext().catch(() => null);
      setAccessContext(access);
    } catch (error) {
      forgetSession();
      setAuthError(isUnauthorizedError(error) ? 'Token invalide.' : 'Connexion impossible.');
    }
  };

  const handleLogout = async () => {
    try { await clearToken(); } catch { setStatus('Déconnexion impossible : vérifie la connexion puis réessaie.'); return; }
    player.pause();
    player.audioRef.current?.removeAttribute('src');
    player.audioRef.current?.load();
    setAuthToken('');
    setTokenInput('');
    setAuthError('');
    setAccessContext(null);
    setTask(null);
    const cached = readCachedLibrary();
    setLibrary(cached ?? mockLibrary);
    setIsMock(!cached);
    setStatus('Authentification requise.');
  };

  const focusMobileSearch = () => {
    setView('tracks');
    window.setTimeout(() => {
      mobileSearchInputRef.current?.focus();
      mobileSearchInputRef.current?.select();
    }, 60);
  };

  const playAndShowPlayer = useCallback((track: Track, queue?: string[]) => {
    player.playTrack(track, queue);
    const panel = document.getElementById('lecteur');
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: 'start' });
  }, [player.playTrack]);

  const playFromQueue = useCallback((track: Track) => playAndShowPlayer(track, player.queue), [playAndShowPlayer, player.queue]);

  return (
    <div className="app-shell">
      <audio key={player.audioVersion} ref={player.audioRef} preload="metadata" crossOrigin="use-credentials" playsInline />
      {showDiagnostics && (
        <PlaybackDiagnostics
          audio={player.audioRef.current}
          title={player.currentTrack?.title}
          error={player.playbackError}
          equalizer={player.equalizer.status}
          onClose={() => setShowDiagnostics(false)}
        />
      )}
      {player.playbackError && (
        <div className="playback-notice" role="alert">
          <span>{player.playbackError}</span>
          <button onClick={player.toggle}>Reprendre</button>
        </div>
      )}

      <nav className="side-nav" aria-label="Navigation principale">
        <div className="brand"><span>W</span></div>
        <button className={view === 'tracks' ? 'active' : ''} onClick={() => setView('tracks')} title="Bibliotheque"><LibraryIcon size={21} /></button>
        <button className={view === 'favorites' ? 'active' : ''} onClick={() => setView('favorites')} title="Favoris"><Heart size={21} /></button>
        <button className={view === 'playlists' ? 'active' : ''} onClick={() => setView('playlists')} title="Playlists"><ListMusic size={21} /></button>
        <button className={view === 'smart' ? 'active' : ''} onClick={() => setView('smart')} title="Mix automatiques"><Sparkles size={21} /></button>
        <button className={view === 'folders' ? 'active' : ''} onClick={() => setView('folders')} title="Dossiers"><FolderCog size={21} /></button>
        <button onClick={focusMobileSearch} title="Recherche"><Search size={20} /></button>
        <button className={view === 'tasks' ? 'active' : ''} onClick={() => setView('tasks')} title="Taches et peaks"><Activity size={20} /></button>
        <button className={view === 'devices' ? 'active' : ''} onClick={() => setView('devices')} title="Appareils connectés"><MonitorSmartphone size={21} /></button>
      </nav>

      <main className="content">
        {!authToken && (
          <section className="auth-panel">
            <div className="auth-copy">
              <h2>Connexion</h2>
              <p>Entre ton token d'acces pour charger la bibliotheque et le streaming securise.</p>
            </div>
            <form className="auth-form" onSubmit={handleAuthSubmit}>
              <input
                type="password"
                value={tokenInput}
                onChange={(event) => setTokenInput(event.target.value)}
                placeholder="Token d'acces"
                autoComplete="off"
              />
              <button type="submit">Se connecter</button>
            </form>
            {authError && <p className="form-error">{authError}</p>}
          </section>
        )}

        {authToken && (
          <>
            <header className="topbar">
              <div>
                <h2>Wave Player</h2>
                <p>{status}</p>
              </div>
              <div className="health">
                <span><Wifi size={16} /> Synology ready</span>
                <span><ShieldCheck size={16} /> HTTPS conseille</span>
                <span><Database size={16} /> {isMock ? 'Cache local' : 'Bibliotheque live'}</span>
                {effectiveAccessContext && (
                  <span>
                    <Wifi size={16} /> {effectiveAccessContext.mode === 'local' ? `Acces local • ${effectiveAccessContext.clientIp}` : `Acces distant • ${effectiveAccessContext.clientIp}`}
                  </span>
                )}
                <div className="access-mode-toggle" role="group" aria-label="Mode d'acces">
                  <button className={accessModeOverride === 'auto' ? 'active' : ''} onClick={() => setAccessModeOverride('auto')}>Auto</button>
                  <button className={accessModeOverride === 'local' ? 'active' : ''} onClick={() => setAccessModeOverride('local')}>Local</button>
                  <button className={accessModeOverride === 'remote' ? 'active' : ''} onClick={() => setAccessModeOverride('remote')}>Distant</button>
                </div>
                <button className="health-action" onClick={() => setShowDiagnostics(value => !value)} aria-pressed={showDiagnostics}>Diagnostic</button>
                <button className="health-action" onClick={handleLogout}>Deconnexion</button>
              </div>
            </header>

            {isLibraryView && (
              <button
                type="button"
                className="health-action panel-order-toggle"
                aria-pressed={swapPanels}
                onClick={() => setSwapPanels(swapped => !swapped)}
              >
                <ArrowUpDown size={16} aria-hidden="true" />
                Inverser Titres et À suivre
              </button>
            )}

            <div className={isLibraryView && swapPanels ? 'main-grid panels-swapped' : 'main-grid'}>
              {view === 'devices' ? (
                <Suspense fallback={<section>Chargement des appareils…</section>}>
                  <ConnectedDevices onCurrentRevoked={handleLogout} />
                </Suspense>
              ) : view === 'folders' ? (
                <Suspense fallback={<section className="panel-skeleton">Chargement des dossiers...</section>}>
                  <LibraryFolders
                    folders={library.libraryFolders}
                    allowedRoots={library.allowedMusicRoots}
                    onAdd={handleAddFolder}
                    onToggle={handleToggleFolder}
                    onDelete={handleDeleteFolder}
                    onScan={() => handleRescan(false)}
                  />
                </Suspense>
              ) : view === 'tasks' ? (
                <Suspense fallback={<section className="panel-skeleton">Chargement des taches...</section>}>
                  <TaskCenter
                    task={task}
                    onScan={() => void handleRescan(false)}
                    onScanWithPeaks={() => void handleRescan(true)}
                    onGeneratePeaks={() => void handleGeneratePeaks()}
                  />
                </Suspense>
              ) : (
                <Library
                  tracks={tracks}
                  artists={library.artists}
                  albums={library.albums}
                  playlists={library.playlists}
                  smartPlaylists={library.smartPlaylists}
                  favorites={library.favorites}
                  listeningStats={library.listeningStats}
                  active={view}
                  query={query}
                  currentTrackId={player.currentId}
                  onQuery={setQuery}
                  onActive={setView}
                  onPlay={playAndShowPlayer}
                  onFavorite={handleFavorite}
                  onPlayNext={player.playNextNow}
                  onAddToQueue={player.appendToQueue}
                />
              )}

              <div className="player-column">
                <WaveformPlayer
                  audioRef={player.audioRef}
                  equalizer={player.equalizer}
                  track={player.currentTrack}
                  isPlaying={player.isPlaying}
                  currentTime={player.currentTime}
                  duration={player.duration}
                  shuffle={player.shuffle}
                  shuffleMode={player.shuffleMode}
                  repeat={player.repeat}
                  isFavorite={Boolean(player.currentTrack && library.favorites.includes(player.currentTrack.id))}
                  onToggle={player.toggle}
                  onSeek={player.seek}
                  onNext={player.next}
                  canAdvance={player.canAdvance}
                  onPrevious={player.previous}
                  onShuffleMode={player.setShuffleMode}
                  onRepeat={player.setRepeat}
                  onFavorite={handleCurrentFavorite}
                  onMarkersChange={handleMarkersChange}
                />
                <UpNext
                  tracks={player.upcomingTracks}
                  onPlay={playFromQueue}
                  onMove={player.moveQueueTrack}
                  onMoveTo={player.moveQueueTrackTo}
                  onClear={player.clearQueue}
                  onRemove={player.removeFromQueue}
                />
              </div>
            </div>

            {isLibraryView && (
              <div className="mobile-search-dock">
                <Search size={18} />
                <input
                  ref={mobileSearchInputRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Rechercher titre, artiste, album..."
                />
              </div>
            )}
          </>
        )}
      </main>

      <MiniPlayer
        track={player.currentTrack}
        currentTime={player.currentTime}
        duration={player.duration}
        isPlaying={player.isPlaying}
        onToggle={player.toggle}
        onNext={player.next}
        canAdvance={player.canAdvance}
      />
    </div>
  );
}
