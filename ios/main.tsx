import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, AudioLines, ChevronUp, Compass, Download, Folder, GripVertical, Heart, History, ListMusic, Pause, Play, Plus, RotateCcw, Search, Settings, Shuffle, SkipBack, SkipForward, ThumbsDown, X } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, ListeningTrackStats, Playlist, SmartPlaylist, Track } from '../src/types/music';
import { EqualizerPanel, type EqualizerSettings } from './EqualizerPanel';
import { ListeningStatistics, type DailyListening } from './ListeningStatistics';
import '../src/styles.css';
import './mobile.css';

type Snapshot = {
  rescanning?: boolean;
  waveformBatch?: { total: number; completed: number; failed: number };
  openPlayer?: boolean;
  tracks: Track[];
  favorites: string[];
  favoriteDates?: Record<string, string>;
  bookmarks?: { id: string; seconds: number }[];
  segmentLoop?: { start: number; end: number };
  playlists: Playlist[];
  queue: string[];
  index: number;
  position: number;
  playing: boolean;
  repeatMode: string;
  shuffle: boolean;
  canAdvance: boolean;
  listening: Record<string, ListeningTrackStats>;
  searchHistory: string[];
  disliked: string[];
  preferences: Record<PreferenceKey, boolean> & { countedAfterPercent?: number; crossfadeSeconds?: number; replayGainMode?: string };
  equalizer: EqualizerSettings;
  importing: boolean;
  message: string;
};

declare global {
  interface Window {
    waveState: (state: Snapshot) => void;
    waveProgress: (seconds: number) => void;
    waveSeekComplete: (request: number, seconds: number) => void;
    waveStatistics: (daily: DailyListening) => void;
    wavePeaks: (result: { id: string; peaks?: number[] }) => void;
    webkit?: { messageHandlers: { wave: { postMessage: (message: object) => void } } };
  }
}

const views = ['tracks', 'artists', 'albums', 'playlists'] as const;
const collectionCards = [
  { id: 'favorites', label: 'Favoris', icon: Heart },
  { id: 'most-played', label: 'Les plus écoutés', icon: AudioLines },
  { id: 'recently-played', label: 'Écoutés récemment', icon: History },
  { id: 'recently-added', label: 'Ajouts récents', icon: Plus },
  { id: 'unplayed', label: 'Jamais écoutés', icon: Compass, description: 'Les titres que tu n’as pas encore lancés.' },
  { id: 'rediscover', label: 'À redécouvrir', icon: RotateCcw, description: 'Les titres dont la dernière écoute comptée remonte à au moins 30 jours.' },
] as const;
type CollectionId = (typeof collectionCards)[number]['id'];
const searchScopes = [
  ['all', 'Tout'], ['title', 'Titres'], ['artist', 'Artistes'], ['albumArtist', 'Artistes de l’album'], ['album', 'Albums'], ['folder', 'Dossiers'],
] as const;
type SearchScope = (typeof searchScopes)[number][0];
const preferenceFields = [
  ['resumeHeadphones', 'Reprendre à la reconnexion du casque'],
  ['keepScreenOn', 'Laisser l’écran allumé'],
  ['lockScreenArtwork', 'Afficher la pochette sur l’écran verrouillé'],
  ['coverBackdrop', 'Estomper la pochette en arrière-plan'],
  ['gapless', 'Enchaîner sans pause (lecture standard)'],
  ['manualCrossfade', 'Fondu sur Précédent et Suivant (lecture standard)'],
  ['hideShortTracks', 'Masquer les titres de moins de 30 secondes'],
] as const;
type PreferenceKey = (typeof preferenceFields)[number][0];
const trackFields = [
  ['title', 'Titre'], ['artist', 'Artiste'], ['album', 'Album'], ['albumArtist', 'Artiste de l’album'], ['genre', 'Genres séparés par des virgules'],
] as const;
const coverSource = (url: string) => url;
const send = (action: string, data = {}) => window.webkit?.messageHandlers.wave.postMessage({ action, ...data });
const emptyViews: readonly LibraryView[] = [];
const emptySmartPlaylists: SmartPlaylist[] = [];
const favoriteTrack = (track: Track, favorite: boolean) => send('favorite', { id: track.id, favorite });
const queueNext = (track: Track) => send('enqueue', { id: track.id, next: true });
const queueTrack = (track: Track) => send('enqueue', { id: track.id });
const queueSelection = (ids: string[]) => send('enqueueSelection', { ids });
const deleteSelection = (ids: string[]) => send('deleteTracks', { ids });

function PlaylistAddForm({ playlists, onAdd, onCancel }: {
  playlists: Playlist[];
  onAdd: (playlistId: string, name: string) => void;
  onCancel?: () => void;
}) {
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const playlistId = playlists.some(playlist => playlist.id === target) ? target : '';
  return <form className="offline-playlist" onSubmit={event => {
    event.preventDefault();
    const title = name.trim();
    if (!playlistId && !title) return;
    onAdd(playlistId, title);
    setName('');
  }}>
    <select aria-label="Playlist" value={playlistId} onChange={event => setTarget(event.target.value)}>
      <option value="">Nouvelle playlist</option>
      {playlists.map(playlist => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
    </select>
    {!playlistId && <input aria-label="Nom de la nouvelle playlist" placeholder="Nom"
      maxLength={100} value={name} onChange={event => setName(event.target.value)} />}
    <button type="submit" disabled={!playlistId && !name.trim()}>Ajouter</button>
    {onCancel && <button type="button" onClick={onCancel}>Annuler</button>}
  </form>;
}

function trackFolder(track: Track) {
  const parents = track.relPath.split('/').slice(0, -1);
  return parents.length ? parents : [track.libraryFolderName || 'Imports'];
}

function shuffled<T>(items: T[]) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function albumKey(track: Track) {
  return JSON.stringify([track.albumArtist, track.album]);
}

function waveformPath(peaks: number[]) {
  const step = 480 / peaks.length;
  return peaks.map((peak, index) => {
    const height = Math.max(1, Math.min(1, peak) * 92);
    const width = step * 0.66;
    return `M${index * step},${(96 - height) / 2}h${width}v${height}h-${width}Z`;
  }).join('');
}

function pointerPosition(event: PointerEvent<HTMLDivElement>, duration: number) {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  return width ? duration * Math.min(1, Math.max(0, (event.clientX - left) / width)) : 0;
}

function searchText(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');
}

function groupTracks(tracks: Track[]) {
  const albums = new Map<string, Album>();
  const artists = new Map<string, Artist & { albumIds: Set<string> }>();
  for (const track of tracks) {
    const id = JSON.stringify([track.albumArtist, track.album]);
    const album = albums.get(id) ?? { id, title: track.album, artist: track.albumArtist, trackCount: 0, duration: 0 };
    album.trackCount++;
    album.duration += track.duration;
    albums.set(id, album);
    const artist = artists.get(track.artist) ?? { id: track.artist, name: track.artist, trackCount: 0, albumCount: 0, albumIds: new Set<string>() };
    artist.trackCount++;
    artist.albumIds.add(id);
    artist.albumCount = artist.albumIds.size;
    artists.set(track.artist, artist);
  }
  return { albums: [...albums.values()], artists: [...artists.values()] };
}

function Wave() {
  const [state, setState] = useState<Snapshot>();
  const [position, setPosition] = useState(0);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [folder, setFolder] = useState<string[] | null>(null);
  const [trackCategory, setTrackCategory] = useState<{ field: 'artist' | 'album' | 'albumArtist' | 'genre'; value: string; label: string }>();
  const [waveforms, setWaveforms] = useState<Map<string, { id: string; peaks?: number[] }>>(() => new Map());
  const [seekPreview, setSeekPreview] = useState<{ id: string; seconds: number }>();
  const seekPointer = useRef<number | null>(null);
  const seekSequence = useRef(0);
  const pendingSeek = useRef<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [shuffleOpen, setShuffleOpen] = useState(false);
  const [statisticsOpen, setStatisticsOpen] = useState(false);
  const [dailyListening, setDailyListening] = useState<DailyListening>();
  const [loopStart, setLoopStart] = useState<{ trackId: string; seconds: number }>();
  const searchInput = useRef<HTMLInputElement>(null);
  const playerPanel = useRef<HTMLElement>(null);
  const closingAnimation = useRef<Animation | null>(null);
  const gestureReturn = useRef<Animation | null>(null);
  const trackDirection = useRef<'next' | 'previous'>('next');
  const gesture = useRef<{
    id: number; x: number; y: number; scrollTop: number; scroll: HTMLElement | null;
    direction?: 'horizontal' | 'dismiss' | 'scroll';
  } | null>(null);
  const [view, setView] = useState<LibraryView>('tracks');
  const [collection, setCollection] = useState<CollectionId | null>(null);
  const [playlistName, setPlaylistName] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [revealTrack, setRevealTrack] = useState(0);
  const [revealQueue, setRevealQueue] = useState(0);
  const queuePanel = useRef<HTMLDetailsElement>(null);
  const queueDrag = useRef<{ pointer: number; index: number; id: string } | null>(null);
  const [queueDrop, setQueueDrop] = useState<number>();
  const [playlistSelection, setPlaylistSelection] = useState<string[]>();
  const playlistSelectionPanel = useRef<HTMLElement>(null);
  const [managedPlaylistId, setManagedPlaylistId] = useState('');
  const [renamePlaylist, setRenamePlaylist] = useState('');
  const [confirmPlaylistDelete, setConfirmPlaylistDelete] = useState(false);
  const currentId = state?.queue[state.index];
  const tracksById = useMemo(() => new Map(state?.tracks.map(track => [track.id, track])), [state?.tracks]);
  const currentTrack = currentId ? tracksById.get(currentId) : undefined;
  const [outgoingTrack, setOutgoingTrack] = useState<Track>();
  const previousTrack = useRef<Track | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousTrack.current;
    previousTrack.current = expanded ? currentTrack : undefined;
    setOutgoingTrack(previous && expanded && previous.id !== currentId ? previous : undefined);
  }, [expanded, currentId]);
  useEffect(() => {
    if (!outgoingTrack) return;
    const timer = window.setTimeout(() => setOutgoingTrack(undefined), 350);
    return () => window.clearTimeout(timer);
  }, [outgoingTrack, currentId]);
  const latestTrack = useRef(currentTrack);
  latestTrack.current = currentTrack;
  const allFolders = useMemo(() => {
    const entries = new Map<string, { path: string[]; count: number }>();
    for (const track of state?.tracks ?? []) {
      const path = trackFolder(track);
      for (let depth = 1; depth <= path.length; depth++) {
        const parts = path.slice(0, depth);
        const key = JSON.stringify(parts);
        const entry = entries.get(key);
        if (entry) entry.count++;
        else entries.set(key, { path: parts, count: 1 });
      }
    }
    return [...entries.values()].sort((a, b) => a.path.join(' / ').localeCompare(b.path.join(' / '), 'fr', { numeric: true }));
  }, [state?.tracks]);
  const audioSize = useMemo(() => (state?.tracks ?? []).reduce((total, track) => total + track.size, 0), [state?.tracks]);
  const waveform = currentId ? waveforms.get(currentId) : undefined;
  const peaks = waveform?.peaks;
  const wavePath = useMemo(() => peaks?.length ? waveformPath(peaks) : '', [peaks]);
  const searching = query.trim().length > 0;
  const searchTerms = useMemo(() => searchText(query).trim().split(/\s+/).filter(Boolean), [query]);
  const matchesSearch = useCallback((track: Track) => {
    const fields = {
      title: track.title,
      artist: track.artist,
      albumArtist: track.albumArtist,
      album: track.album,
      folder: trackFolder(track).join(' '),
    };
    const text = searchText(searchScope === 'all'
      ? `${Object.values(fields).join(' ')} ${track.relPath} ${track.genre.join(' ')}`
      : fields[searchScope]);
    return searchTerms.every(term => text.includes(term));
  }, [searchScope, searchTerms]);
  const visibleLibrary = useMemo(() => (state?.tracks ?? []).filter(track =>
    (!state?.preferences.hideShortTracks || track.duration >= 30 || (folder !== null && track.id === currentId)) &&
    (!trackCategory || (trackCategory.field === 'album' ? albumKey(track) === trackCategory.value
      : trackCategory.field === 'genre' ? track.genre.includes(trackCategory.value)
      : track[trackCategory.field] === trackCategory.value))),
  [state?.tracks, state?.preferences.hideShortTracks, trackCategory, folder, currentId]);
  const folders = useMemo(() => {
    const children = new Map<string, number>();
    const tracks: Track[] = [];
    const subtree: Track[] = [];
    for (const track of visibleLibrary) {
      if (!folder) { tracks.push(track); continue; }
      const path = trackFolder(track);
      if (!folder.every((part, index) => part === path[index])) continue;
      subtree.push(track);
      const child = path[folder.length];
      if (child) children.set(child, (children.get(child) ?? 0) + 1);
      if (!child) tracks.push(track);
    }
    return { tracks, subtree, children: [...children].sort(([a], [b]) => a.localeCompare(b, 'fr')) };
  }, [visibleLibrary, folder]);
  const groups = useMemo(() => groupTracks(folders.tracks), [folders.tracks]);
  const collections = useMemo(() => {
    const tracks = visibleLibrary;
    const favorites = new Set(state?.favorites);
    const disliked = new Set(state?.disliked);
    const recentlyPlayed = tracks.filter(track => (state?.listening[track.id]?.playCount ?? 0) > 0);
    const rediscoveryDate = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const lastPlayed = (track: Track) => state?.listening[track.id]?.lastPlayedAt ?? '';
    const latestImports = [...tracks].reverse().sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    return {
      favorites: tracks.filter(track => favorites.has(track.id))
        .sort((a, b) => (state?.favoriteDates?.[b.id] ?? '').localeCompare(state?.favoriteDates?.[a.id] ?? '')),
      'most-played': [...recentlyPlayed].sort((a, b) => (state?.listening[b.id]?.playCount ?? 0) - (state?.listening[a.id]?.playCount ?? 0)),
      'recently-played': recentlyPlayed.sort((a, b) => (state?.listening[b.id]?.lastPlayedAt ?? '').localeCompare(state?.listening[a.id]?.lastPlayedAt ?? '')),
      'recently-added': latestImports.slice(0, 100),
      unplayed: latestImports.filter(track => !disliked.has(track.id) &&
        !(state?.listening[track.id]?.totalSeconds ?? 0) && !(state?.listening[track.id]?.playCount ?? 0)),
      rediscover: recentlyPlayed.filter(track => !disliked.has(track.id) && Date.parse(lastPlayed(track)) <= rediscoveryDate)
        .sort((a, b) => lastPlayed(a).localeCompare(lastPlayed(b))),
    };
  }, [visibleLibrary, state?.favorites, state?.favoriteDates, state?.listening, state?.disliked]);
  const collectionToPlay = collection ? collections[collection] : [];
  const shuffleChoices = useMemo(() => {
    const tracks = state?.tracks ?? [];
    const folderPath = currentTrack ? JSON.stringify(trackFolder(currentTrack)) : '';
    const favorites = new Set(state?.favorites);
    return [
      { label: 'Toute la bibliothèque', tracks },
      { label: 'Dossier en cours', tracks: tracks.filter(track => JSON.stringify(trackFolder(track)) === folderPath) },
      { label: 'Les plus écoutés', tracks: tracks.filter(track => (state?.listening[track.id]?.playCount ?? 0) > 0) },
      { label: 'Favoris', tracks: tracks.filter(track => favorites.has(track.id)) },
    ];
  }, [state?.tracks, state?.favorites, state?.listening, currentTrack]);
  const searchLibrary = useMemo(() => (state?.tracks ?? []).filter(track =>
    (!state?.preferences.hideShortTracks || track.duration >= 30) && matchesSearch(track)),
  [state?.tracks, state?.preferences.hideShortTracks, matchesSearch]);
  const searchCategories = useMemo(() => {
    if (!searching || !['artist', 'albumArtist', 'album'].includes(searchScope)) return [];
    const field = searchScope as 'artist' | 'albumArtist' | 'album';
    const categories = new Map<string, { field: typeof field; value: string; label: string }>();
    for (const track of searchLibrary) {
      const value = field === 'album' ? albumKey(track) : track[field];
      categories.set(value, { field, value, label: field === 'album' ? `${track.album} · ${track.albumArtist}` : track[field] });
    }
    return [...categories.values()].sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  }, [searching, searchScope, searchLibrary]);
  const nextTracks = useMemo(() => state?.queue.slice(state.index + 1) ?? [], [state?.queue, state?.index]);

  useEffect(() => {
    if (playlistSelection) playlistSelectionPanel.current?.scrollIntoView({ block: 'center' });
  }, [playlistSelection]);

  useEffect(() => {
    if (!revealTrack) return;
    document.querySelector('.offline-wave .track-row.current')?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [revealTrack]);

  useEffect(() => {
    if (!revealQueue) return;
    queuePanel.current?.scrollIntoView({ block: 'start' });
  }, [revealQueue]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(next);
      if (next.openPlayer) setExpanded(true);
      setPosition(next.position);
    };
    window.waveProgress = setPosition;
    window.waveSeekComplete = (request, seconds) => {
      if (request !== pendingSeek.current) return;
      pendingSeek.current = null;
      setPosition(seconds);
      if (seekPointer.current === null) setSeekPreview(undefined);
    };
    window.waveStatistics = setDailyListening;
    window.wavePeaks = result => setWaveforms(previous => {
      const recent = new Map(previous);
      recent.delete(result.id);
      recent.set(result.id, result);
      if (recent.size > 8) {
        const oldest = recent.keys().next();
        if (!oldest.done) recent.delete(oldest.value);
      }
      return recent;
    });
    send('ready');
    const refresh = () => { if (!document.hidden) send('ready'); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  useEffect(() => {
    if (!statisticsOpen) return;
    send('statistics');
    const timer = window.setInterval(() => { if (!document.hidden) send('statistics'); }, 10000);
    return () => window.clearInterval(timer);
  }, [statisticsOpen]);

  useEffect(() => {
    seekPointer.current = null;
    pendingSeek.current = null;
    setSeekPreview(undefined);
    if (currentId) send('waveform', { id: currentId });
  }, [currentId]);

  const saveSearch = useCallback((value: string) => {
    if (value.trim()) send('saveSearch', { query: value });
    setHistoryOpen(false);
  }, []);

  const playTrack = useCallback((track: Track, queue: string[]) => {
    send('play', { id: track.id, queue, openPlayer: true });
  }, []);

  if (!state) return <p role="status">{window.webkit ? 'Chargement de la bibliothèque…' : 'Ouvrez Wave Player sur iPhone.'}</p>;
  const current = currentTrack;
  const seekTo = (seconds: number) => {
    if (!current) return;
    const request = ++seekSequence.current;
    pendingSeek.current = request;
    setSeekPreview({ id: current.id, seconds });
    send('seek', { id: current.id, position: seconds, request });
  };
  const displayPosition = seekPreview && seekPreview.id === currentId ? seekPreview.seconds : position;
  const start = loopStart && loopStart.trackId === currentId ? loopStart.seconds : undefined;
  const bookmarks = state.bookmarks ?? [];
  const managedPlaylist = state.playlists.find(playlist => playlist.id === managedPlaylistId);
  const waveProgress = current?.duration ? Math.max(0, Math.min(480, 480 * displayPosition / current.duration)) : 0;
  const toggle = () => send(state.playing ? 'pause' : 'resume');
  const openSearch = () => {
    flushSync(() => {
      setSearchOpen(true);
      setHistoryOpen(true);
    });
    searchInput.current?.focus({ preventScroll: true });
  };
  const repeatModes = ['off', 'all', 'one', 'stop'];
  const repeatLabels: Record<string, string> = { off: 'Répéter', all: 'Répéter la file', one: 'Répéter le titre', stop: 'Arrêt après ce titre' };
  const transport = (full: boolean) => <div className={full ? 'offline-transport' : 'offline-mini-transport'}>
    <button aria-label="Précédent" onClick={() => changeTrack('previous')}><SkipBack fill="currentColor" /></button>
    {full && <button className="offline-skip" aria-label="Reculer de 10 secondes" onClick={() => send('skip', { seconds: -10 })}>−10 s</button>}
    <button className="offline-transport-main" aria-label={state.playing ? 'Pause' : 'Lecture'} onClick={toggle}>
      {state.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
    </button>
    {full && <button className="offline-skip" aria-label="Avancer de 10 secondes" onClick={() => send('skip', { seconds: 10 })}>+10 s</button>}
    <button aria-label="Suivant" disabled={!state.canAdvance} onClick={() => changeTrack('next')}><SkipForward fill="currentColor" /></button>
  </div>;
  const locateTrack = (track: Track) => {
    setCollection(null);
    setTrackCategory(undefined);
    setFolder(trackFolder(track));
    setView('tracks');
    setQuery('');
    setSearchOpen(false);
    setHistoryOpen(false);
    setRevealTrack(value => value + 1);
  };
  const dismissPlayer = (reveal = true) => {
    if (closingAnimation.current) return;
    const close = () => {
      setExpanded(false);
      setShuffleOpen(false);
      if (reveal && latestTrack.current) locateTrack(latestTrack.current);
    };
    const panel = playerPanel.current;
    if (!panel || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      close();
      return;
    }
    const from = panel.style.translate || '0px 0px';
    const opacity = panel.style.opacity || '1';
    const animation = panel.animate([{ opacity, translate: from },
      { opacity: 0, translate: `0 ${panel.clientHeight * 0.72}px` }],
    { duration: 330, easing: 'cubic-bezier(.25,.55,.3,1)', fill: 'forwards' });
    closingAnimation.current = animation;
    void animation.finished.then(() => {
      flushSync(close);
      panel.style.removeProperty('translate');
      panel.style.removeProperty('opacity');
      animation.cancel();
      closingAnimation.current = null;
    }, () => { closingAnimation.current = null; });
  };
  const changeTrack = (direction: 'next' | 'previous') => {
    trackDirection.current = direction;
    send(direction);
  };
  const queueRowAt = (event: PointerEvent<HTMLButtonElement>) => {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-queue-index]');
    return row && queuePanel.current?.contains(row) ? Number(row.dataset.queueIndex) : undefined;
  };
  const dragQueue = (event: PointerEvent<HTMLButtonElement>) => {
    if (queueDrag.current?.pointer !== event.pointerId) return;
    const list = event.currentTarget.closest('ol');
    const bounds = list?.getBoundingClientRect();
    if (list && bounds) {
      if (event.clientY < bounds.top + 26) list.scrollTop -= 14;
      if (event.clientY > bounds.bottom - 26) list.scrollTop += 14;
    }
    setQueueDrop(queueRowAt(event));
  };
  const endQueueDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const source = queueDrag.current;
    if (!source || source.pointer !== event.pointerId) return;
    queueDrag.current = null;
    setQueueDrop(undefined);
    const destination = commit ? queueRowAt(event) : undefined;
    if (destination !== undefined && destination !== source.index) {
      send('editQueue', { id: source.id, index: source.index, destination });
    }
  };
  const startGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || closingAnimation.current) return;
    gestureReturn.current?.cancel();
    const scroll = event.currentTarget.closest<HTMLElement>('.offline-player-scroll');
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, scroll, scrollTop: scroll?.scrollTop ?? 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveGesture = (event: PointerEvent<HTMLDivElement>) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    if (!start.direction && Math.max(Math.abs(x), Math.abs(y)) >= 12) {
      if (Math.abs(x) > Math.abs(y) * 1.25) start.direction = 'horizontal';
      else if (Math.abs(y) > Math.abs(x) * 1.25) start.direction = y > 0 && start.scrollTop <= 2 ? 'dismiss' : 'scroll';
    }
    if (start.direction === 'scroll' && start.scroll) start.scroll.scrollTop = start.scrollTop - y;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (start.direction === 'horizontal') {
      event.currentTarget.style.translate = `${Math.max(-48, Math.min(48, x / 2))}px 0`;
    } else if (start.direction === 'dismiss' && playerPanel.current) {
      const panel = playerPanel.current;
      const offset = Math.max(0, Math.min(panel.clientHeight * 0.65, y * 0.85));
      panel.style.translate = `0 ${offset}px`;
      panel.style.opacity = String(1 - 0.35 * offset / panel.clientHeight);
    }
  };
  const resetGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    const target = gesture.current.direction === 'dismiss' ? playerPanel.current : event.currentTarget;
    gesture.current = null;
    if (target?.style.translate) {
      gestureReturn.current = target.animate([{ translate: target.style.translate, opacity: target.style.opacity || '1' },
        { translate: '0px 0px', opacity: 1 }], { duration: 280, easing: 'cubic-bezier(.2,.8,.25,1)' });
      target.style.removeProperty('translate');
      target.style.removeProperty('opacity');
    }
  };
  const finishGesture = (event: PointerEvent<HTMLDivElement>) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    if (start.direction !== 'horizontal' && start.direction !== 'scroll' &&
        start.scrollTop <= 2 && y >= 56 && y > Math.abs(x) * 1.25) {
      gesture.current = null;
      dismissPlayer();
      return;
    }
    resetGesture(event);
    if (start.direction !== 'dismiss' && start.direction !== 'scroll' &&
        Math.abs(x) >= 48 && Math.abs(x) > Math.abs(y) * 1.25) {
      if (x < 0) changeTrack('previous');
      else if (state.canAdvance) changeTrack('next');
    }
  };
  const playTracks = (tracks: Track[], random: boolean, preserveOrder = random) => {
    const queue = (random ? shuffled(tracks) : tracks).map(track => track.id);
    if (queue[0]) {
      send('play', { id: queue[0], queue, preserveOrder });
      setExpanded(true);
    }
  };
  const playGroups = (tracks: Track[], mode: 'album' | 'folder') => {
    const groups = new Map<string, Track[]>();
    for (const track of tracks) {
      const key = mode === 'album' ? albumKey(track) : JSON.stringify(trackFolder(track));
      const group = groups.get(key) ?? [];
      group.push(track);
      groups.set(key, group);
    }
    playTracks(shuffled([...groups.values()]).flatMap(group => group.sort((a, b) =>
      (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0) ||
      a.relPath.localeCompare(b.relPath, 'fr', { numeric: true }))), false, true);
  };
  const openCategory = (category?: NonNullable<typeof trackCategory>, path: string[] | null = null) => {
    setTrackCategory(category);
    setFolder(path);
    setCollection(null);
    setView('tracks');
    setQuery('');
    setHistoryOpen(false);
    if (expanded) dismissPlayer(false);
  };
  const playFolder = (random: boolean) => playTracks(
    [...folders.subtree].sort((a, b) => a.relPath.localeCompare(b.relPath, 'fr', { numeric: true })),
    random
  );
  const selectedCollection = collectionCards.find(card => card.id === collection);

  return (
    <main className={current ? 'offline-wave offline-wave-has-player' : 'offline-wave'}>
      <header className="offline-header">
        <h1>Wave Player</h1>
        <div className="offline-folder-nav">
          <button aria-label="Ouvrir la recherche" onClick={openSearch}><Search size={20} /></button>
          <button aria-label="Statistiques" aria-expanded={statisticsOpen} onClick={() => {
            setStatisticsOpen(!statisticsOpen);
            setSettingsOpen(false);
          }}><AudioLines size={20} /></button>
          <button aria-label="Réglages" aria-expanded={settingsOpen} onClick={() => {
            setSettingsOpen(!settingsOpen);
            setStatisticsOpen(false);
          }}><Settings size={20} /></button>
        </div>
      </header>
      {statisticsOpen && <ListeningStatistics daily={dailyListening} tracks={tracksById} />}
      {settingsOpen && <section className="offline-search-page" aria-label="Réglages de Wave Player">
        <header className="offline-header">
          <button onClick={() => setSettingsOpen(false)}>‹ Retour</button><h1>Réglages</h1>
        </header>
        <div className="offline-settings">
        {state.message && <p role="status">{state.message}</p>}
        <details className="offline-equalizer-settings">
          <summary>Égaliseur</summary>
          <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
            onApply={value => send('equalizer', value)} />
        </details>
        <div className="offline-settings-actions">
          <button disabled={state.importing} onClick={() => send('importFolder')}>
            Scanner / actualiser des dossiers
          </button>
          <button disabled={!state.tracks.length || Boolean(state.waveformBatch && state.waveformBatch.completed < state.waveformBatch.total)}
            onClick={() => send('generateMissingWaveforms')}>
            Générer les waveforms manquantes
          </button>
          <button disabled={state.rescanning || !state.tracks.length} onClick={() => send('rescanTags')}>
            {state.rescanning ? 'Lecture des tags…' : 'Relire les tags de la collection'}
          </button>
        </div>
        <small>Sélectionne à nouveau les dossiers dans Fichiers pour ajouter leurs nouveaux morceaux.</small>
        {state.waveformBatch && <div>
          <progress aria-label="Vérification des waveforms" value={state.waveformBatch.completed} max={state.waveformBatch.total} />
          <p role="status">{state.waveformBatch.completed} / {state.waveformBatch.total} morceaux vérifiés
            {state.waveformBatch.failed > 0 && ` · ${state.waveformBatch.failed} en échec`}</p>
        </div>}
        {preferenceFields.map(([key, title]) => <label key={key}>
          <span>{title}</span>
          <input type="checkbox" checked={state.preferences[key] ?? false}
            onChange={event => send('preference', { key, enabled: event.target.checked })} />
        </label>)}
        <label>
          <span>Compter une écoute après</span>
          <select value={state.preferences.countedAfterPercent ?? 50}
            onChange={event => send('listeningThreshold', { percentage: Number(event.target.value) })}>
            {[25, 50, 75, 90].map(percentage => <option key={percentage} value={percentage}>{percentage} %</option>)}
          </select>
        </label>
        <label>
          <span>Fondu enchaîné <small>Prioritaire sur la lecture sans pause</small></span>
          <select aria-label="Fondu enchaîné" value={state.preferences.crossfadeSeconds ?? 0}
            onChange={event => send('crossfade', { seconds: Number(event.target.value) })}>
            {[0, 2, 4, 6, 8].map(seconds => <option key={seconds} value={seconds}>
              {seconds ? `${seconds} s` : 'Désactivé'}
            </option>)}
          </select>
        </label>
        <label>
          <span>ReplayGain <small>Ajuste le niveau selon les tags audio</small></span>
          <select aria-label="ReplayGain" value={state.preferences.replayGainMode ?? 'off'}
            onChange={event => send('replayGain', { mode: event.target.value })}>
            <option value="off">Désactivé</option>
            <option value="track">Par titre</option>
            <option value="album">Par album</option>
          </select>
        </label>
        <div className="offline-settings-actions">
          <button onClick={() => send('exportPreferences')}>Exporter les réglages</button>
          <button onClick={() => send('importPreferences')}>Importer les réglages</button>
        </div>
        <details className="offline-storage">
          <summary>Stockage et sauvegarde</summary>
          <p>{state.tracks.length} titres · {new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
            .format(audioSize / (audioSize >= 1e9 ? 1e9 : 1e6))} {audioSize >= 1e9 ? 'Go' : 'Mo'} d’audio</p>
          <p>La sauvegarde contient les favoris, playlists, statistiques et signets. Pour la restaurer sur un autre iPhone, importe d’abord les morceaux.</p>
          <div className="offline-settings-actions">
            <button onClick={() => send('exportLibrary')}>Sauvegarder la bibliothèque</button>
            <button onClick={() => send('importPreferences')}>Restaurer une sauvegarde</button>
          </div>
          <p>Pour libérer de l’espace, utilise Sélectionner dans la liste des titres.</p>
        </details>
        </div>
      </section>}
      <p role="status">{state.message || (state.tracks.length ? '' : 'Importez vos morceaux pour les écouter hors ligne.')}</p>
      {searchOpen && <section className="offline-search-page" aria-label="Recherche">
      <header className="offline-header">
        <button onClick={() => setSearchOpen(false)}>‹ Retour</button><h1>Recherche</h1>
      </header>
      <form className="search-box offline-search" onSubmit={event => {
        event.preventDefault();
        saveSearch(query);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}>
        <Search size={18} aria-hidden="true" />
        <input ref={searchInput} type="search" enterKeyHint="search" aria-label="Rechercher dans la bibliothèque" maxLength={160}
          placeholder="Rechercher titre, artiste, album…" value={query} onFocus={() => setHistoryOpen(true)}
          onChange={event => { setQuery(event.target.value); setHistoryOpen(true); }} />
        {searching && <button className="offline-search-clear" type="button" aria-label="Effacer la recherche"
          onClick={() => { setQuery(''); setHistoryOpen(true); }}><X size={17} /></button>}
        <button type="submit">Rechercher</button>
      </form>
      {(searching || historyOpen) && <nav className="offline-search-scopes" aria-label="Filtrer la recherche">
        {searchScopes.map(([scope, label]) => <button key={scope} type="button" aria-pressed={searchScope === scope}
          onClick={() => setSearchScope(scope)}>{label}</button>)}
      </nav>}
      {searchCategories.length > 0 && <div className="offline-folder-nav offline-search-results" aria-label="Catégories trouvées">
        {searchCategories.map(category => <button key={category.value} onClick={() => {
          saveSearch(query);
          setSearchOpen(false);
          openCategory(category);
        }}>{category.label}</button>)}
      </div>}
      {historyOpen && !query.trim() && state.searchHistory.length > 0 && (
        <section className="offline-search-history" aria-label="Historique de recherche">
          <div className="offline-history-heading">
            <strong>Recherches récentes</strong>
            <button type="button" onClick={() => send('clearSearch')}>Tout effacer</button>
          </div>
          <ul>{state.searchHistory.map(item => (
            <li key={item}>
              <button type="button" onClick={() => { setQuery(item); saveSearch(item); }}>{item}</button>
              <button type="button" aria-label={`Supprimer « ${item} » de l’historique`}
                onClick={() => send('removeSearch', { query: item })}><X size={18} /></button>
            </li>
          ))}</ul>
        </section>
      )}
      {searching && <Library tracks={searchLibrary} {...groupTracks(searchLibrary)} playlists={[]} favorites={state.favorites}
        showSearch={false} smartPlaylists={emptySmartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        views={emptyViews} favoriteOnly active="tracks" query="" currentTrackId={currentId ?? null}
        onActive={setView} onQuery={setQuery} onPlay={(track, queue) => {
          saveSearch(query); setSearchOpen(false); playTrack(track, queue);
        }} onFavorite={favoriteTrack} onPlayNext={queueNext} onAddToQueue={queueTrack} />}
      {searching && !searchLibrary.length && <p>Aucun titre trouvé.</p>}
      </section>}
      <nav className="offline-folder-nav" aria-label="Bibliothèque">
        <button type="button" aria-pressed={!folder && !collection && !trackCategory} onClick={() => openCategory()}>
          <ListMusic size={17} /> Collection
        </button>
        <button type="button" aria-expanded={foldersOpen} onClick={() => setFoldersOpen(true)}>
          <Folder size={17} /> Dossiers
        </button>
        <button disabled={state.importing} onClick={() => send(folder ? 'importFolder' : 'import')}>
          <Download size={17} /> {folder ? 'Importer un dossier' : 'Importer'}
        </button>
      </nav>
      {foldersOpen && <section className="offline-search-page" aria-label="Tous les dossiers">
        <header className="offline-header">
          <button onClick={() => setFoldersOpen(false)}>‹ Retour</button><h1>Tous les dossiers</h1>
        </header>
        {allFolders.map(({ path, count }) => <button type="button" className="offline-folder-row"
          key={JSON.stringify(path)} onClick={() => {
            openCategory(undefined, path);
            setFoldersOpen(false);
            window.scrollTo(0, 0);
          }}>
          <Folder size={18} /><span>{path.join(' / ')}</span><small>{count} {count === 1 ? 'titre' : 'titres'}</small>
        </button>)}
        {!allFolders.length && <p>Aucun dossier importé.</p>}
      </section>}
      {trackCategory && <div className="offline-folder-nav">
        <strong>{trackCategory.label}</strong>
        <button onClick={() => openCategory()}>Toute la collection</button>
      </div>}
      {!folder && !collection && !trackCategory && visibleLibrary.length > 1 && <div className="offline-folder-nav">
        <button onClick={() => playGroups(visibleLibrary, 'album')}><Shuffle size={16} /> Mélanger les albums</button>
        <button onClick={() => playGroups(visibleLibrary, 'folder')}><Shuffle size={16} /> Mélanger les dossiers</button>
      </div>}
      {!folder && <nav className="offline-collections" aria-label="Collections rapides">
        {collectionCards.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={collection === id}
            onClick={() => { setCollection(collection === id ? null : id); setView('tracks'); }}>
            <Icon size={18} aria-hidden="true" />
            <span>{label}</span>
            <small>{collections[id].length}</small>
          </button>
        ))}
      </nav>}
      {collection === 'recently-played' && !collections[collection].length && <p>Aucune écoute récente.</p>}
      {collection === 'recently-added' && !collections[collection].length && <p>Aucun titre importé.</p>}
      {selectedCollection && <section className="offline-collection-actions" aria-label={selectedCollection.label}>
        {'description' in selectedCollection && <p>{selectedCollection.description}</p>}
        {collectionToPlay.length ? <div className="offline-folder-nav">
          <button type="button" onClick={() => playTracks(collectionToPlay, false)}><Play size={16} /> Lire la sélection</button>
          <button type="button" onClick={() => playTracks(collectionToPlay, true)}><Shuffle size={16} /> Mélanger la sélection</button>
        </div> : 'description' in selectedCollection && <p>Aucun titre dans cette sélection.</p>}
      </section>}
      {folder && <section className="offline-folders" aria-label="Arborescence des dossiers">
        <nav className="offline-folder-nav" aria-label="Chemin du dossier">
          <button type="button" onClick={() => setFoldersOpen(true)}>Tous les dossiers</button>
          {folder.map((part, index) => <button key={index} type="button"
            aria-current={index === folder.length - 1 ? 'location' : undefined}
            onClick={() => setFolder(folder.slice(0, index + 1))}>{part}</button>)}
        </nav>
        {folders.subtree.length > 0 && <div className="offline-folder-nav">
          <button onClick={() => playFolder(false)}><Play size={16} /> Lire le dossier</button>
          <button onClick={() => playFolder(true)}><Shuffle size={16} /> Mélanger le dossier</button>
          {folders.children.length > 0 && <button onClick={() => playGroups(folders.subtree, 'folder')}>Mélanger par dossier</button>}
        </div>}
        {folders.children.map(([name, count]) => (
          <button type="button" className="offline-folder-row" key={name} onClick={() => setFolder([...folder, name])}>
            <Folder size={18} /> <span>{name}</span> <small>{count} {count === 1 ? 'titre' : 'titres'}</small>
          </button>
        ))}
        {!folders.children.length && !folders.tracks.length && <p>Aucun dossier importé.</p>}
      </section>}
      {playlistSelection && <section className="offline-playlist-selection" ref={playlistSelectionPanel} aria-label="Ajouter la sélection à une playlist">
        <strong>{playlistSelection.length} titres à ajouter</strong>
        <PlaylistAddForm playlists={state.playlists} onCancel={() => setPlaylistSelection(undefined)}
          onAdd={(playlistId, name) => {
            send('addSelectionToPlaylist', { ids: playlistSelection, playlistId, name });
            setPlaylistSelection(undefined);
          }} />
      </section>}
      {(!folder || folders.tracks.length > 0) && <Library key={JSON.stringify([collection, folder, revealTrack])}
        {...groups} tracks={collection ? collections[collection] : folders.tracks} playlists={state.playlists} favorites={state.favorites}
        showSearch={false} matchesSearch={matchesSearch} smartPlaylists={emptySmartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        views={folder || collection ? emptyViews : views} preservePlaylistOrder preserveTrackOrder={collection !== null} allowReverseOrder
        active={collection === 'favorites' || collection === 'most-played' ? collection : folder || collection ? 'tracks' : view}
        query="" favoriteOnly currentTrackId={currentId ?? null} onActive={setView} onQuery={setQuery}
        onPlay={playTrack} onFavorite={favoriteTrack} onPlayNext={queueNext}
        onAddSelection={queueSelection} onPlaylistSelection={setPlaylistSelection}
        onDeleteSelection={deleteSelection} onAddToQueue={queueTrack} />}
      {!folder && !collection && view === 'playlists' && state.playlists.length > 0 && (
        <details className="offline-playlist-manager">
          <summary>Gérer les playlists</summary>
          <select aria-label="Playlist à modifier" value={managedPlaylistId} onChange={event => {
            const id = event.target.value;
            setManagedPlaylistId(id);
            setRenamePlaylist(state.playlists.find(playlist => playlist.id === id)?.name ?? '');
            setConfirmPlaylistDelete(false);
          }}>
            <option value="">Choisir une playlist</option>
            {state.playlists.map(playlist => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
          </select>
          {managedPlaylist && <>
            <form className="offline-playlist" onSubmit={event => {
              event.preventDefault();
              send('editPlaylist', { id: managedPlaylist.id, operation: 'rename', name: renamePlaylist });
            }}>
              <input aria-label="Nouveau nom" maxLength={100} value={renamePlaylist}
                onChange={event => setRenamePlaylist(event.target.value)} />
              <button type="submit" disabled={!renamePlaylist.trim()}>Renommer</button>
            </form>
            <ol>
              {managedPlaylist.trackIds.map((id, entry) => {
                const title = tracksById.get(id)?.title ?? 'Titre indisponible';
                const edit = (operation: string, destination?: number) => send('editPlaylist', {
                  id: managedPlaylist.id, operation, trackId: id, entry, ...(destination === undefined ? {} : { destination }),
                });
                return <li className="offline-queue-row" key={entry}>
                  <span>{title}</span>
                  <div>
                    <button disabled={entry === 0} aria-label={`Remonter ${title}`}
                      onClick={() => edit('moveTrack', entry - 1)}><ArrowUp size={16} /></button>
                    <button disabled={entry === managedPlaylist.trackIds.length - 1} aria-label={`Descendre ${title}`}
                      onClick={() => edit('moveTrack', entry + 1)}><ArrowDown size={16} /></button>
                    <button aria-label={`Retirer ${title} de la playlist`}
                      onClick={() => edit('removeTrack')}><X size={16} /></button>
                  </div>
                </li>;
              })}
            </ol>
            {confirmPlaylistDelete ? <div className="offline-folder-nav">
              <button onClick={() => setConfirmPlaylistDelete(false)}>Annuler</button>
              <button onClick={() => {
                send('editPlaylist', { id: managedPlaylist.id, operation: 'delete' });
                setManagedPlaylistId('');
                setConfirmPlaylistDelete(false);
              }}>Confirmer la suppression de la playlist</button>
            </div> : <button onClick={() => setConfirmPlaylistDelete(true)}>Supprimer la playlist</button>}
          </>}
        </details>
      )}
      {!folder && !collection && view === 'playlists' && state.queue.length > 0 && (
        <form className="offline-playlist" onSubmit={(event) => {
          event.preventDefault();
          if (!playlistName.trim()) return;
          send('savePlaylist', { name: playlistName.trim() });
          setPlaylistName('');
        }}>
          <input aria-label="Nom de la playlist" placeholder="Nom de la playlist" value={playlistName}
            maxLength={100} onChange={(event) => setPlaylistName(event.target.value)} />
          <button type="submit">Enregistrer la file</button>
        </form>
      )}
      {current && (
        <footer ref={playerPanel} className={expanded ? 'offline-player offline-player-expanded' : 'offline-player'}>
          {expanded && state.preferences.coverBackdrop && <div className="offline-player-backdrop" aria-hidden="true">
            {outgoingTrack?.coverUrl && <img className="offline-track-backdrop-out" src={outgoingTrack.coverUrl} alt="" draggable={false} />}
            {current.coverUrl && <img key={current.id} className={outgoingTrack ? 'offline-track-backdrop-in' : undefined}
              src={current.coverUrl} alt="" draggable={false} />}
          </div>}
          {expanded && <button className="offline-dismiss-accessible" type="button" onClick={() => dismissPlayer()}>Réduire le lecteur</button>}
          <div className={expanded ? 'offline-player-scroll' : undefined}>
          {expanded && <div className="offline-swipe-surface" onPointerDown={startGesture} onPointerMove={moveGesture}
            onPointerUp={finishGesture} onPointerCancel={resetGesture} onLostPointerCapture={resetGesture}>
            {(outgoingTrack ? [outgoingTrack, current] : [current]).map(track => {
              const outgoing = track.id !== current.id;
              return <div key={`${track.id}-${outgoing}`} aria-hidden={outgoing || undefined}
                className={`${outgoing ? 'offline-track-exit' : outgoingTrack ? 'offline-track-enter' : ''} offline-track-${trackDirection.current}`}>
            {track.coverUrl
              ? <img className="offline-player-cover" alt="" draggable={false} src={track.coverUrl} />
              : <div className="offline-cover-empty" aria-hidden="true"><AudioLines size={70} strokeWidth={1.2} /></div>}
            <div className="offline-player-title">
              <strong>{track.title}</strong><small>{track.artist}</small>
            </div>
            </div>;
            })}
          </div>}
          {!expanded && <button className="offline-current offline-mini-progress" aria-label="Ouvrir le lecteur"
            onClick={() => setExpanded(true)}>
            <progress aria-label="Progression du morceau" max={current.duration || 1} value={displayPosition} />
            <ChevronUp size={18} aria-hidden="true" />
          </button>}
          {expanded && <div className="offline-player-options">
            <button aria-pressed={state.favorites.includes(current.id)} aria-label="Favori"
              onClick={() => send('favorite', { id: current.id, favorite: !state.favorites.includes(current.id) })}><Heart size={20} /></button>
            <button aria-pressed={state.disliked.includes(current.id)} aria-label="Je n’aime pas ce titre"
              onClick={() => send('dislike', { id: current.id, enabled: !state.disliked.includes(current.id) })}><ThumbsDown size={18} /></button>
            <button aria-expanded={shuffleOpen} aria-pressed={state.shuffle} onClick={() => setShuffleOpen(!shuffleOpen)}>
              <Shuffle size={18} /> Aléatoire
            </button>
            <button aria-pressed={state.repeatMode !== 'off'} onClick={() => {
              const next = repeatModes[(repeatModes.indexOf(state.repeatMode) + 1) % repeatModes.length];
              send('repeat', { mode: next });
            }}>↻ {repeatLabels[state.repeatMode] ?? 'Répéter'}</button>
          </div>}
          {expanded && shuffleOpen && <section className="offline-shuffle-options" aria-label="Options de lecture aléatoire">
            {shuffleChoices.map(({ label, tracks }) => <button type="button" key={label} disabled={!tracks.length}
              onClick={() => {
                send('shuffleTracks', { ids: tracks.map(track => track.id) });
                setShuffleOpen(false);
              }}>{label}</button>)}
            {state.shuffle && <button type="button" onClick={() => {
              send('shuffle', { enabled: false });
              setShuffleOpen(false);
            }}>Désactiver l’aléatoire</button>}
          </section>}
          {expanded && <div className="offline-progress">
            <div className="offline-progress-time">
              <span>{formatTime(displayPosition)}</span>
            </div>
            <div className={expanded && peaks ? 'offline-seek offline-seek-wave' : 'offline-seek'}
              onPointerDown={event => {
                if (!peaks || !event.isPrimary || event.button !== 0) return;
                event.preventDefault();
                seekPointer.current = event.pointerId;
                event.currentTarget.setPointerCapture(event.pointerId);
                setSeekPreview({ id: current.id, seconds: pointerPosition(event, current.duration) });
              }}
              onPointerMove={event => {
                if (seekPointer.current === event.pointerId) {
                  setSeekPreview({ id: current.id, seconds: pointerPosition(event, current.duration) });
                }
              }}
              onPointerUp={event => {
                if (seekPointer.current !== event.pointerId) return;
                seekPointer.current = null;
                seekTo(pointerPosition(event, current.duration));
              }}
              onLostPointerCapture={event => {
                if (seekPointer.current !== event.pointerId) return;
                seekPointer.current = null;
                setSeekPreview(undefined);
              }}>
              {expanded && wavePath && <svg className="offline-waveform" viewBox="0 0 480 96" preserveAspectRatio="none" aria-hidden="true">
                <defs><clipPath id="offline-wave-played"><rect width={waveProgress} height="96" /></clipPath></defs>
                <path d={wavePath} fill="#526284" />
                <path d={wavePath} fill="#b7d1ff" clipPath="url(#offline-wave-played)" />
                <line x1={waveProgress} x2={waveProgress} y1="0" y2="96" vectorEffect="non-scaling-stroke" stroke="#b7d1ff" />
              </svg>}
              {expanded && peaks && current.duration > 0 && <div className="offline-wave-marks" aria-hidden="true">
                {state.segmentLoop && <span className="offline-loop-range" style={{
                  left: `${state.segmentLoop.start / current.duration * 100}%`,
                  width: `${(state.segmentLoop.end - state.segmentLoop.start) / current.duration * 100}%`,
                }} />}
                {bookmarks.map(mark => <i key={mark.id} style={{ left: `${mark.seconds / current.duration * 100}%` }} />)}
              </div>}
              <input aria-label="Position de lecture" aria-valuetext={formatTime(displayPosition)} type="range"
                min={0} max={current.duration} step={0.1} value={Math.min(displayPosition, current.duration)}
                onChange={event => seekTo(Number(event.target.value))} />
            </div>
            <div className="offline-progress-time offline-progress-end">
              <span>{formatTime(current.duration)}</span>
            </div>
          </div>}
          {transport(expanded)}
          {expanded && !peaks && <small className="offline-waveform-status" role="status">
            {waveform?.id === current.id ? 'Waveform indisponible pour ce fichier.' : 'Analyse de la waveform…'}
          </small>}
          {expanded && <section className="offline-bookmarks" aria-label="Signets et boucle">
            <div className="offline-settings-actions">
              <button onClick={() => send('bookmark', { seconds: displayPosition })}>＋ Signet</button>
              <button aria-pressed={!!state.segmentLoop} onClick={() => {
                if (state.segmentLoop) { send('clearLoop'); setLoopStart(undefined); return; }
                if (start === undefined) { setLoopStart({ trackId: current.id, seconds: displayPosition }); return; }
                if (Math.abs(displayPosition - start) >= 1) {
                  send('segmentLoop', { start: Math.min(start, displayPosition), end: Math.max(start, displayPosition) });
                }
              }} disabled={!state.segmentLoop && start !== undefined && Math.abs(displayPosition - start) < 1}>
                {state.segmentLoop ? 'Arrêter la boucle' : start === undefined ? 'Début de boucle' : 'Fin de boucle'}
              </button>
              {!state.segmentLoop && start !== undefined && <button onClick={() => setLoopStart(undefined)}>Annuler</button>}
            </div>
            {bookmarks.length > 0 && <details><summary>Signets ({bookmarks.length})</summary><ul>{bookmarks.map(mark => (
              <li key={mark.id}>
                <button onClick={() => send('seek', { position: mark.seconds })}>{formatTime(mark.seconds)}</button>
                <button aria-label={`Supprimer le signet à ${formatTime(mark.seconds)}`}
                  onClick={() => send('removeBookmark', { id: mark.id })}><X size={16} /></button>
              </li>
            ))}</ul></details>}
          </section>}
          {expanded && <details key={current.id} className="offline-track-info">
            <summary>Informations et playlists</summary>
            <button type="button" className="offline-change-cover" onClick={() => send('changeCover', { id: current.id })}>
              Choisir une pochette
            </button>
            <dl>
              <dt>Artiste</dt><dd><button onClick={() => openCategory({ field: 'artist', value: current.artist, label: current.artist })}>{current.artist}</button></dd>
              <dt>Album</dt><dd><button onClick={() => openCategory({ field: 'album', value: albumKey(current), label: current.album })}>{current.album}</button></dd>
              <dt>Genre</dt><dd>{current.genre.length ? current.genre.map(genre => <button key={genre}
                onClick={() => openCategory({ field: 'genre', value: genre, label: genre })}>{genre}</button>) : 'Non renseigné'}</dd>
              <dt>Dossier</dt><dd><button onClick={() => openCategory(undefined, trackFolder(current))}>{trackFolder(current).slice(-1)[0]}</button></dd>
              <dt>Fichier</dt><dd>{current.relPath}</dd>
            </dl>
            <details className="offline-track-tags">
              <summary>Modifier les infos dans Wave Player</summary>
              <form key={JSON.stringify([current.id, current.title, current.artist, current.album, current.albumArtist, current.genre])}
                onSubmit={event => {
                  event.preventDefault();
                  const data = Object.fromEntries(new FormData(event.currentTarget));
                  send('editTrack', { id: current.id, ...data });
                }}>
                {trackFields.map(([key, title]) => <label key={key}>
                  <span>{title}</span>
                  <input name={key} defaultValue={key === 'genre' ? current.genre.join(', ') : current[key]}
                    required={key === 'title'} maxLength={key === 'genre' ? 500 : 250} />
                </label>)}
                <button type="submit">Enregistrer les infos</button>
              </form>
            </details>
            <PlaylistAddForm playlists={state.playlists}
              onAdd={(playlistId, name) => send('addToPlaylist', { id: current.id, playlistId, name })} />
          </details>}
          {expanded && <details ref={queuePanel} open={queueOpen} onToggle={event => setQueueOpen(event.currentTarget.open)}>
            <summary>À suivre ({nextTracks.length})</summary>
            {queueOpen && !nextTracks.length && <p>La file d’attente est vide.</p>}
            {queueOpen && <ol>{nextTracks.map((id, index) => {
              const queueIndex = state.index + 1 + index;
              const title = tracksById.get(id)?.title;
              return <li className={queueDrop === queueIndex ? 'offline-queue-row offline-queue-drop' : 'offline-queue-row'}
                data-queue-index={queueIndex} key={queueIndex}>
                <button onClick={() => send('jump', { index: queueIndex })}>{title}</button>
                {expanded && <div>
                  <button type="button" className="offline-queue-grip" aria-label={`Glisser ${title}`}
                    onPointerDown={event => {
                      if (!event.isPrimary || event.button !== 0) return;
                      event.currentTarget.setPointerCapture(event.pointerId);
                      queueDrag.current = { pointer: event.pointerId, index: queueIndex, id };
                    }}
                    onPointerMove={dragQueue} onPointerUp={event => endQueueDrag(event, true)}
                    onPointerCancel={event => endQueueDrag(event, false)}
                    onLostPointerCapture={event => endQueueDrag(event, false)}><GripVertical size={16} /></button>
                  <button disabled={index === 0} aria-label={`Lire ensuite : ${title}`}
                    onClick={() => send('editQueue', { id, index: queueIndex, destination: state.index + 1 })}>Ensuite</button>
                  <button disabled={index === 0} aria-label={`Remonter ${title}`}
                    onClick={() => send('editQueue', { id, index: queueIndex, destination: queueIndex - 1 })}><ArrowUp size={16} /></button>
                  <button disabled={index === nextTracks.length - 1} aria-label={`Descendre ${title}`}
                    onClick={() => send('editQueue', { id, index: queueIndex, destination: queueIndex + 1 })}><ArrowDown size={16} /></button>
                  <button aria-label={`Retirer ${title} de la file`}
                    onClick={() => send('editQueue', { id, index: queueIndex })}><X size={16} /></button>
                </div>}
              </li>;
            })}</ol>}
          </details>}
          </div>
          {!expanded && <nav className="offline-player-shortcuts" aria-label="Raccourcis du lecteur">
            <button type="button" onClick={() => locateTrack(current)}><Folder size={17} /> Dossier en cours</button>
            <button type="button" aria-label="Rechercher depuis le lecteur" onClick={openSearch}><Search size={17} /> Rechercher</button>
            <button type="button" onClick={() => {
              setExpanded(true);
              setQueueOpen(true);
              setRevealQueue(value => value + 1);
            }}><ListMusic size={17} /> À suivre</button>
          </nav>}
        </footer>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Wave />);
