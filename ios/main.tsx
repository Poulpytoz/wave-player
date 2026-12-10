import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, AudioLines, ChartNoAxesColumn, ChevronLeft, ChevronRight, ChevronUp, Compass, Disc3, Download, Folder, FolderTree, GripVertical, Headphones, Heart, History, Image, LayoutGrid, ListMusic, Lock, Mic2, Monitor, MoreVertical, Music2, Pause, Play, Plus, RotateCcw, Save, Search, Settings, Shuffle, SkipBack, SkipForward, ThumbsDown, Volume2, X } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, ListeningTrackStats, Playlist, SmartPlaylist, Track } from '../src/types/music';
import { EqualizerPanel, type EqualizerSettings } from './EqualizerPanel';
import { ListeningStatistics, type DailyListening } from './ListeningStatistics';
import { mergeWaveState } from './bridgeState';
import { matchTrack, searchText, type SearchScope } from './librarySearch';
import '../src/styles.css';
import './mobile.css';

export type Snapshot = {
  rescanning?: boolean;
  restoringBackup?: boolean;
  backupStatus?: string;
  backupExcluded?: boolean;
  waveMP3BackupExcluded?: boolean;
  backupFoldersToReconnect?: string[];
  importedFolderNames?: string[];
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
  preferences: Record<PreferenceKey, boolean> & { countedAfterPercent?: number; crossfadeSeconds?: number; replayGainMode?: string; playbackVolume?: number };
  equalizer: EqualizerSettings;
  importing: boolean;
  recoverableImport?: boolean;
  message: string;
};
type LibraryUpdate = Pick<Snapshot, 'tracks' | 'favorites' | 'favoriteDates' | 'playlists' |
  'importedFolderNames' | 'searchHistory' | 'disliked'>;
export type PlaybackUpdate = Omit<Snapshot, keyof LibraryUpdate | 'queue' | 'listening'> & {
  library?: LibraryUpdate; queue?: string[]; listening?: Snapshot['listening'];
};
type PlaybackTimings = { title: string; opened?: number; started?: number; waveform?: number };

declare global {
  interface Window {
    waveState: (state: Snapshot | PlaybackUpdate) => void;
    waveProgress: (seconds: number) => void;
    waveSeekComplete: (request: number, seconds: number) => void;
    waveStatistics: (daily: DailyListening) => void;
    waveSettingsBack: () => void;
    waveDiagnostics: (contents: string) => void;
    wavePeaks: (result: { id: string; peaks?: number[] }) => void;
    wavePlayComplete: (request: number, started: boolean) => void;
    waveBatchProgress: (total: number, completed: number, failed: number) => void;
    waveImportProgress: (progress: ImportProgress) => void;
    webkit?: { messageHandlers: { wave: { postMessage: (message: object) => void } } };
  }
}

type ImportProgress = { detected: number; processed: number; imported: number; skipped: number; failed: number; updated: number; moved: number; elapsedSeconds: number; stage: string };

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
const settingsSections = [
  { id: 'appearance', title: 'Apparence', detail: 'Écran allumé pendant la lecture', icon: Monitor },
  { id: 'audio', title: 'Audio', detail: 'Égaliseur, fondu enchaîné, lecture sans pause et ReplayGain', icon: Volume2 },
  { id: 'waveform', title: 'Visualisation', detail: 'Génération des waveforms manquantes', icon: AudioLines },
  { id: 'backdrop', title: 'Arrière-plan', detail: 'Pochette estompée dans le lecteur', icon: LayoutGrid },
  { id: 'covers', title: 'Pochettes', detail: 'Ajouter une image aux titres sans pochette', icon: Image },
  { id: 'library', title: 'Collection', detail: 'Dossiers musicaux et tags', icon: FolderTree },
  { id: 'headphones', title: 'Casque / Bluetooth', detail: 'Reprise à la reconnexion du casque', icon: Headphones },
  { id: 'lock', title: 'Écran de verrouillage', detail: 'Affichage de la pochette', icon: Lock },
  { id: 'backup', title: 'Stockage et sauvegarde', detail: 'Exporter ou restaurer la bibliothèque et les réglages', icon: Save },
  { id: 'performance', title: 'Performances', detail: 'Délais d’ouverture, de lecture et de waveform', icon: ChartNoAxesColumn },
  { id: 'diagnostics', title: 'Diagnostic', detail: 'Exporter ou effacer le journal local', icon: Download },
  { id: 'statistics', title: 'Statistiques', detail: 'Temps d’écoute et titres les plus joués', icon: AudioLines },
] as const;
type SettingsSection = (typeof settingsSections)[number]['id'];
const preferenceSections: Record<PreferenceKey, SettingsSection> = {
  resumeHeadphones: 'headphones', keepScreenOn: 'appearance', lockScreenArtwork: 'lock',
  coverBackdrop: 'backdrop', gapless: 'audio', manualCrossfade: 'audio', hideShortTracks: 'library',
};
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
  const [importProgress, setImportProgress] = useState<ImportProgress>();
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
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [diagnostics, setDiagnostics] = useState('');
  const [settingsSearch, setSettingsSearch] = useState<string | null>(null);
  const [equalizerOpen, setEqualizerOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [folderOptionsOpen, setFolderOptionsOpen] = useState(false);
  const [collectionPage, setCollectionPage] = useState<'menu' | 'genres' | null>(null);
  const [shuffleMode, setShuffleMode] = useState(-1);
  const [dailyListening, setDailyListening] = useState<DailyListening>();
  const [loopStart, setLoopStart] = useState<{ trackId: string; seconds: number }>();
  const searchInput = useRef<HTMLInputElement>(null);
  const playerPanel = useRef<HTMLElement>(null);
  const playbackOrigin = useRef<{ page: HTMLElement | null; pageTop: number; windowTop: number } | null>(null);
  const [revealToken, setRevealToken] = useState(0);
  const [libraryResetToken, setLibraryResetToken] = useState(0);
  const revealFallbackId = useRef<string | null>(null);
  const rememberPlaybackOrigin = () => {
    if (expanded || playbackOrigin.current) return;
    const page = document.querySelector<HTMLElement>('.offline-search-page[aria-label="Recherche"]');
    playbackOrigin.current = { page, pageTop: page?.scrollTop ?? 0, windowTop: window.scrollY };
  };
  const closingAnimation = useRef<Animation | null>(null);
  const gestureReturn = useRef<Animation | null>(null);
  const trackDirection = useRef<'left' | 'right'>('left');
  const gesture = useRef<{
    id: number; x: number; y: number; scrollTop: number; scroll: HTMLElement | null;
    direction?: 'horizontal' | 'dismiss' | 'scroll';
  } | null>(null);
  const [view, setView] = useState<LibraryView>('tracks');
  const [manageTracks, setManageTracks] = useState(false);
  const [collection, setCollection] = useState<CollectionId | null>(null);
  const [playlistName, setPlaylistName] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [pendingPlay, setPendingPlay] = useState<{ id: string; request: number }>();
  const playSequence = useRef(0);
  const tapMeasurement = useRef<{ request: number; id: string; time: number } | undefined>(undefined);
  const [timings, setTimings] = useState<PlaybackTimings>();
  const [queueOpen, setQueueOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const volumeSlot = useRef<HTMLDivElement>(null);
  const queuePanel = useRef<HTMLElement>(null);
  const queueDrag = useRef<{ pointer: number; index: number; id: string } | null>(null);
  const [queueDrop, setQueueDrop] = useState<number>();
  const [playlistSelection, setPlaylistSelection] = useState<string[]>();
  const playlistSelectionPanel = useRef<HTMLElement>(null);
  const [managedPlaylistId, setManagedPlaylistId] = useState('');
  const [renamePlaylist, setRenamePlaylist] = useState('');
  const [confirmPlaylistDelete, setConfirmPlaylistDelete] = useState(false);
  const playingId = state?.queue[state.index];
  const currentId = pendingPlay?.id ?? playingId;
  const tracksById = useMemo(() => new Map(state?.tracks.map(track => [track.id, track])), [state?.tracks]);
  const currentTrack = currentId ? tracksById.get(currentId) : undefined;
  const [trackTransition, setTrackTransition] = useState<{ outgoing: Track; direction: 'left' | 'right' }>();
  const outgoingTrack = trackTransition?.outgoing;
  const previousTrack = useRef<Track | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousTrack.current;
    previousTrack.current = expanded ? currentTrack : undefined;
    setTrackTransition(previous && expanded && previous.id !== currentId
      ? { outgoing: previous, direction: trackDirection.current } : undefined);
    trackDirection.current = 'left';
  }, [expanded, currentId]);
  useEffect(() => {
    if (!outgoingTrack) return;
    const timer = window.setTimeout(() => setTrackTransition(undefined), 350);
    return () => window.clearTimeout(timer);
  }, [outgoingTrack, currentId]);
  const allFolders = useMemo(() => {
    const entries = new Map<string, { path: string[]; count: number }>();
    for (const name of state?.importedFolderNames ?? []) {
      entries.set(JSON.stringify([name]), { path: [name], count: 0 });
    }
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
  }, [state?.tracks, state?.importedFolderNames]);
  useEffect(() => { setFolderOptionsOpen(false); }, [folder]);
  const genres = useMemo(() => [...new Set((state?.tracks ?? []).flatMap(track => track.genre).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'fr')), [state?.tracks]);
  const audioSize = useMemo(() => (state?.tracks ?? []).reduce((total, track) => total + track.size, 0), [state?.tracks]);
  const waveform = currentId ? waveforms.get(currentId) : undefined;
  const peaks = waveform?.peaks;
  const wavePath = useMemo(() => peaks?.length ? waveformPath(peaks) : '', [peaks]);
  const searching = query.trim().length > 0;
  const searchTerms = useMemo(() => searchText(query).trim().split(/\s+/).filter(Boolean), [query]);
  const matchesSearch = useCallback((track: Track) => matchTrack(track, searchTerms, searchScope), [searchScope, searchTerms]);
  const includedCurrentId = state?.preferences.hideShortTracks ? currentId : undefined;
  const visibleLibrary = useMemo(() => (state?.tracks ?? []).filter(track =>
    (!state?.preferences.hideShortTracks || track.duration >= 30 || track.id === includedCurrentId) &&
    (!trackCategory || (trackCategory.field === 'album' ? albumKey(track) === trackCategory.value
      : trackCategory.field === 'genre' ? track.genre.includes(trackCategory.value)
      : track[trackCategory.field] === trackCategory.value))),
  [state?.tracks, state?.preferences.hideShortTracks, trackCategory, includedCurrentId]);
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
    const tracks = (state?.tracks ?? []).filter(track => !state?.preferences.hideShortTracks || track.duration >= 30);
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
  }, [state?.tracks, state?.preferences.hideShortTracks, state?.favorites, state?.favoriteDates, state?.listening, state?.disliked]);
  const collectionToPlay = collection ? collections[collection] : [];
  const shuffleFolderPath = currentTrack ? JSON.stringify(trackFolder(currentTrack)) : '';
  const shuffleChoices = useMemo(() => {
    const tracks = state?.tracks ?? [];
    const favorites = new Set(state?.favorites);
    return [
      { label: 'Toute la bibliothèque', tracks },
      { label: 'Dossier en cours', tracks: tracks.filter(track => JSON.stringify(trackFolder(track)) === shuffleFolderPath) },
      { label: 'Les plus écoutés', tracks: tracks.filter(track => (state?.listening[track.id]?.playCount ?? 0) > 0) },
      { label: 'Favoris', tracks: tracks.filter(track => favorites.has(track.id)) },
    ];
  }, [state?.tracks, state?.favorites, state?.listening, shuffleFolderPath]);
  useEffect(() => {
    if (!state?.shuffle) setShuffleMode(-1);
  }, [state?.shuffle]);
  const searchLibrary = useMemo(() => searchOpen && searching ? (state?.tracks ?? []).filter(track =>
    (!state?.preferences.hideShortTracks || track.duration >= 30) && matchesSearch(track)) : [],
  [searchOpen, searching, state?.tracks, state?.preferences.hideShortTracks, matchesSearch]);
  const searchGroups = useMemo(() => groupTracks(searchLibrary), [searchLibrary]);
  const revealInAllTracks = useCallback((trackId: string) => {
    if (revealFallbackId.current === trackId || !tracksById.has(trackId)) return;
    revealFallbackId.current = trackId;
    setSearchOpen(false);
    setFoldersOpen(false);
    setCollectionPage(null);
    setFolder(null);
    setCollection(null);
    setTrackCategory(undefined);
    setView('tracks');
    setLibraryResetToken(token => token + 1);
    setRevealToken(token => token + 1);
  }, [tracksById]);
  useLayoutEffect(() => {
    if (!revealToken || expanded || !currentId) return;
    if ((searchOpen && !searching) || (!searchOpen && folder && folders.tracks.length === 0)) {
      revealInAllTracks(currentId);
    }
  }, [revealToken, expanded, currentId, searchOpen, searching, folder, folders.tracks.length, revealInAllTracks]);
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


  useEffect(() => { setInfoOpen(false); }, [currentId]);
  useLayoutEffect(() => {
    if (!expanded || !currentId) return;
    const slot = volumeSlot.current;
    if (!slot) return;
    const scroll = slot.closest('.offline-player-scroll');
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = slot.getBoundingClientRect();
      send('systemVolumeFrame', { visible: true, x: rect.left,
        y: rect.top, width: rect.width, height: rect.height });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    scroll?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(slot);
    return () => {
      scroll?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      send('systemVolumeFrame', { visible: false });
    };
  }, [expanded, currentId]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(previous => mergeWaveState(previous, next));
      if (next.openPlayer) {
        if (!playbackOrigin.current) {
          const page = document.querySelector<HTMLElement>('.offline-search-page[aria-label="Recherche"]');
          playbackOrigin.current = { page, pageTop: page?.scrollTop ?? 0, windowTop: window.scrollY };
        }
        setExpanded(true);
      }
      setPosition(next.position);
    };
    window.waveProgress = setPosition;
    window.wavePlayComplete = (request, started) => {
      const measurement = tapMeasurement.current;
      if (started && measurement?.request === request) {
        setTimings(previous => previous && { ...previous, started: Math.round(performance.now() - measurement.time) });
      }
      setPendingPlay(pending => pending?.request === request ? undefined : pending);
    };
    window.waveBatchProgress = (total, completed, failed) => {
      setState(previous => previous && { ...previous, waveformBatch: { total, completed, failed } });
    };
    window.waveImportProgress = setImportProgress;
    window.waveSeekComplete = (request, seconds) => {
      if (request !== pendingSeek.current) return;
      pendingSeek.current = null;
      setPosition(seconds);
      if (seekPointer.current === null) setSeekPreview(undefined);
    };
    window.waveStatistics = setDailyListening;
    window.waveDiagnostics = setDiagnostics;
    window.wavePeaks = result => setWaveforms(previous => {
      const recent = new Map(previous);
      recent.delete(result.id);
      recent.set(result.id, result);
      if (recent.size > 24) {
        const oldest = recent.keys().next();
        if (!oldest.done) recent.delete(oldest.value);
      }
      return recent;
    });
    send('ready', { fresh: true });
    const refresh = () => { if (!document.hidden) send('ready'); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  useEffect(() => {
    if (!settingsOpen || settingsSection !== 'statistics') return;
    send('statistics');
    const timer = window.setInterval(() => { if (!document.hidden) send('statistics'); }, 10000);
    return () => window.clearInterval(timer);
  }, [settingsOpen, settingsSection]);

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
    if (!playbackOrigin.current) {
      const page = document.querySelector<HTMLElement>('.offline-search-page[aria-label="Recherche"]');
      playbackOrigin.current = { page, pageTop: page?.scrollTop ?? 0, windowTop: window.scrollY };
    }
    const request = ++playSequence.current;
    tapMeasurement.current = { id: track.id, request, time: performance.now() };
    setTimings({ title: track.title });
    setPendingPlay({ id: track.id, request });
    setExpanded(true);
    send('play', { id: track.id, queue, request });
  }, []);

  useEffect(() => {
    send('playerTransition');
  }, [expanded]);

  useEffect(() => {
    const measurement = tapMeasurement.current;
    if (!expanded || !measurement || measurement.id !== currentId) return;
    let paint = 0;
    const frame = requestAnimationFrame(() => {
      paint = requestAnimationFrame(() => {
        if (tapMeasurement.current !== measurement) return;
        const elapsed = Math.round(performance.now() - measurement.time);
        setTimings(previous => {
          if (!previous || (previous.opened !== undefined && (!peaks || previous.waveform !== undefined))) return previous;
          return { ...previous, opened: previous.opened ?? elapsed, waveform: previous.waveform ?? (peaks ? elapsed : undefined) };
        });
      });
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(paint); };
  }, [expanded, currentId, peaks, pendingPlay?.request]);

  useEffect(() => {
    window.waveSettingsBack = () => {
      if (infoOpen) setInfoOpen(false);
      else if (queueOpen) setQueueOpen(false);
      else if (equalizerOpen) setEqualizerOpen(false);
      else if (settingsOpen) goBackSettings();
      else if (expanded) dismissPlayer();
      else if (searchOpen) setSearchOpen(false);
      else if (foldersOpen) setFoldersOpen(false);
      else if (collectionPage) setCollectionPage(null);
      else if (playlistSelection) setPlaylistSelection(undefined);
      else if (folder?.length) setFolder(folder.slice(0, -1));
      else if (folder || collection || trackCategory) openCategory();
    };
    return () => { window.waveSettingsBack = () => {}; };
  }, [infoOpen, queueOpen, equalizerOpen, settingsOpen, settingsSection, searchOpen, foldersOpen,
    collectionPage, playlistSelection, expanded, folder, collection, trackCategory]);
  if (!state) return <p role="status">{window.webkit ? 'Chargement de la bibliothèque…' : 'Ouvrez Wave Player sur iPhone.'}</p>;
  const current = currentTrack;
  const seekTo = (seconds: number) => {
    if (!current || (pendingPlay && playingId !== current.id)) return;
    const request = ++seekSequence.current;
    pendingSeek.current = request;
    setSeekPreview({ id: current.id, seconds });
    send('seek', { id: current.id, position: seconds, request });
  };
  const displayPosition = pendingPlay && playingId !== currentId ? 0
    : seekPreview && seekPreview.id === currentId ? seekPreview.seconds : position;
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
  const transport = (full: boolean) => <div className={full ? 'offline-transport' : 'offline-mini-transport'}
    onClick={event => {
      if (!full && current && event.target === event.currentTarget) {
        rememberPlaybackOrigin();
        setExpanded(true);
      }
    }}>
    <button aria-label="Précédent" disabled={!current} onClick={() => changeTrack('previous')}><SkipBack fill="currentColor" /></button>
    {full && <button className="offline-skip" aria-label="Reculer de 10 secondes" onClick={() => send('skip', { seconds: -10 })}>−10 s</button>}
    <button className="offline-transport-main" aria-label={state.playing ? 'Pause' : 'Lecture'} disabled={!current} onClick={toggle}>
      {state.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
    </button>
    {full && <button className="offline-skip" aria-label="Avancer de 10 secondes" onClick={() => send('skip', { seconds: 10 })}>+10 s</button>}
    <button aria-label="Suivant" disabled={!current || !state.canAdvance} onClick={() => changeTrack('next')}><SkipForward fill="currentColor" /></button>
  </div>;
  const dismissPlayer = (restoreOrigin = true) => {
    if (closingAnimation.current) return;
    send('playerTransition');
    const panel = playerPanel.current;
    const source = panel?.querySelector<HTMLElement>(
      '.offline-swipe-surface > :not(.offline-track-exit) > :is(.offline-player-cover, .offline-cover-empty)'
    );
    const close = () => {
      setExpanded(false);
      setInfoOpen(false);
      playbackOrigin.current = null;
      if (restoreOrigin && currentId) {
        revealFallbackId.current = null;
        setRevealToken(token => token + 1);
      }
    };
    if (!panel || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      close();
      return;
    }
    let floatingCover: HTMLElement | undefined;
    let target: HTMLElement | null = null;
    let coverAnimation: Animation | undefined;
    const duration = 360;
    const easing = 'cubic-bezier(.22,.72,.24,1)';
    if (source) {
      const start = source.getBoundingClientRect();
      const row = document.querySelector<HTMLElement>(searchOpen
        ? '.offline-search-page[aria-label="Recherche"] .track-row.current'
        : '.offline-wave > .library .track-row.current');
      target = row?.querySelector<HTMLElement>('.thumb') ?? null;
      const end = target?.getBoundingClientRect();
      if (target && end && start.width > 0 && start.height > 0 && end.width > 0 && end.height > 0 &&
          end.top >= 0 && end.bottom <= window.innerHeight) {
        floatingCover = source.cloneNode(true) as HTMLElement;
        floatingCover.classList.add('offline-cover-flight');
        floatingCover.setAttribute('aria-hidden', 'true');
        Object.assign(floatingCover.style, {
          left: `${start.left}px`, top: `${start.top}px`, width: `${start.width}px`, height: `${start.height}px`,
        });
        document.body.append(floatingCover);
        source.style.visibility = 'hidden';
        target.style.visibility = 'hidden';
        coverAnimation = floatingCover.animate([
          { transform: 'translate(0, 0) scale(1)' },
          { transform: `translate(${end.left - start.left}px, ${end.top - start.top}px) scale(${end.width / start.width}, ${end.height / start.height})` },
        ], { duration, easing, fill: 'forwards' });
      }
    }
    const from = panel.style.translate || '0px 0px';
    const opacity = panel.style.opacity || '1';
    const distance = floatingCover ? 75 : panel.clientHeight * 0.72;
    const offset = parseFloat(panel.style.translate.split(' ')[1] || '0');
    const animation = panel.animate([{ opacity, translate: from },
      { opacity: 0, translate: `0 ${offset + distance}px` }],
    { duration, easing, fill: 'forwards' });
    closingAnimation.current = animation;
    const finish = () => {
      flushSync(close);
      source?.style.removeProperty('visibility');
      target?.style.removeProperty('visibility');
      coverAnimation?.cancel();
      floatingCover?.remove();
      panel.style.removeProperty('translate');
      panel.style.removeProperty('opacity');
      animation.cancel();
      closingAnimation.current = null;
    };
    void animation.finished.then(finish, finish);
  };
  const changeTrack = (direction: 'next' | 'previous', slide: 'left' | 'right' = direction === 'next' ? 'left' : 'right') => {
    if (direction === 'previous' && state.index <= 0) return;
    trackDirection.current = slide;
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
      if (x < 0) changeTrack('previous', 'left');
      else if (state.canAdvance) changeTrack('next', 'right');
    }
  };
  const playTracks = (tracks: Track[], random: boolean, preserveOrder = random) => {
    const queue = (random ? shuffled(tracks) : tracks).map(track => track.id);
    if (queue[0]) {
      rememberPlaybackOrigin();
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
    setManageTracks(false);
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
  const goBackSettings = () => {
    if (settingsSection) setSettingsSection(null);
    else setSettingsOpen(false);
  };
  const homeList = view === 'tracks' && !folder && !collection && !trackCategory && !manageTracks;
  const cycleShuffle = () => {
    for (let offset = 1; offset <= shuffleChoices.length; offset++) {
      const next = (shuffleMode + offset) % (shuffleChoices.length + 1);
      if (next === shuffleChoices.length) {
        setShuffleMode(-1);
        send('shuffle', { enabled: false });
        return;
      }
      if (shuffleChoices[next].tracks.length) {
        setShuffleMode(next);
        send('shuffleTracks', { ids: shuffleChoices[next].tracks.map(track => track.id) });
        return;
      }
    }
  };
  const fromCollection = (view: LibraryView = 'tracks', path: string[] | null = null, selection: CollectionId | null = null) => {
    openCategory(undefined, path);
    setView(view);
    setCollection(selection);
    setCollectionPage(null);
    window.scrollTo(0, 0);
  };
  const openQueue = () => {
    setCollectionPage(null);
    setQueueOpen(true);
  };
  const collectionItems: { label: string; icon: typeof Music2; open: () => void; detail?: string | number; disabled?: boolean }[] = [
    { label: 'Toutes les chansons', icon: Music2, open: () => fromCollection() },
    { label: 'Gérer les titres', icon: ListMusic, open: () => { fromCollection(); setManageTracks(true); } },
    { label: 'Dossiers', icon: Folder, open: () => { setCollectionPage(null); setFoldersOpen(true); } },
    { label: 'Structure de dossiers', icon: FolderTree, open: () => fromCollection('tracks', []) },
    { label: 'Albums', icon: Disc3, open: () => fromCollection('albums') },
    { label: 'Artistes', icon: Mic2, open: () => fromCollection('artists') },
    { label: 'Genres', icon: AudioLines, open: () => setCollectionPage('genres') },
    { label: 'Listes de lecture', icon: ListMusic, open: () => fromCollection('playlists') },
    { label: 'File d’attente', icon: ListMusic, open: openQueue, detail: state.queue.length, disabled: !current },
    { label: 'Mélanger les albums', icon: Shuffle, disabled: state.tracks.length < 2, open: () => {
      setCollectionPage(null); playGroups(state.tracks, 'album');
    } },
    { label: 'Mélanger les dossiers', icon: Shuffle, disabled: state.tracks.length < 2, open: () => {
      setCollectionPage(null); playGroups(state.tracks, 'folder');
    } },
    ...collectionCards.map(({ id, label, icon }) => ({
      label: id === 'favorites' ? 'Les mieux notés' : label,
      icon,
      detail: id === 'favorites' ? `${collections[id].length} favoris` : collections[id].length,
      open: () => fromCollection('tracks', null, id),
    })),
  ];

  return (
    <main className="offline-wave offline-wave-has-player">
      {equalizerOpen && <section className="offline-search-page offline-equalizer-page" aria-label="Réglages audio">
        <header className="offline-header">
          <button type="button" onClick={() => setEqualizerOpen(false)}>‹ Retour</button><h1>Égaliseur</h1>
        </header>
        <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
          onApply={value => send('equalizer', value)} />
      </section>}
      {collectionPage && <section key={collectionPage} className="offline-search-page" aria-label={collectionPage === 'menu' ? 'Menu Collection' : 'Genres'}>
        <header className="offline-header">
          <button type="button" onClick={() => setCollectionPage(collectionPage === 'genres' ? 'menu' : null)}>‹ Retour</button>
          <h1>{collectionPage === 'menu' ? 'Collection' : 'Genres'}</h1>
        </header>
        <ul className="offline-collection-menu">
          {collectionPage === 'menu' ? collectionItems.map(({ label, icon: Icon, open, detail, disabled }) =>
            <li key={label}><button type="button" disabled={disabled} onClick={open}>
              <span className="offline-collection-icon"><Icon size={20} aria-hidden="true" /></span>
              <span>{label}</span>{detail !== undefined && <small>{detail}</small>}
            </button></li>) : genres.map(genre => <li key={genre}><button type="button" onClick={() => {
              openCategory({ field: 'genre', value: genre, label: genre });
              setCollectionPage(null);
              window.scrollTo(0, 0);
            }}>{genre}</button></li>)}
        </ul>
        {collectionPage === 'menu' && allFolders.length > 0 && <section aria-label="Dossiers importés">
          <h2 className="offline-imported-folders-title">Dossiers importés</h2>
          <ul className="offline-collection-menu">
            {allFolders.filter(({ path }) => path.length === 1).map(({ path, count }) => <li key={path[0]}>
              <button type="button" onClick={() => fromCollection('tracks', path)}>
                <span className="offline-collection-icon"><Folder size={20} aria-hidden="true" /></span>
                <span>{path[0]}</span><small>{count}</small>
              </button>
            </li>)}
          </ul>
        </section>}
        {collectionPage === 'genres' && !genres.length && <p>Aucun genre renseigné.</p>}
      </section>}
      {settingsOpen && <section key={settingsSection ?? 'settings'} className="offline-search-page offline-settings-page"
        aria-label="Réglages de Wave Player">
        <header className="offline-header offline-settings-header">
          <button type="button" aria-label="Retour" onClick={goBackSettings}><ChevronLeft size={22} /></button>
          <h1>{settingsSections.find(section => section.id === settingsSection)?.title ?? 'Paramètres'}</h1>
          {!settingsSection && <button type="button" aria-label="Rechercher dans les paramètres" onClick={() =>
            setSettingsSearch(settingsSearch === null ? '' : null)}><Search size={20} /></button>}
          <button type="button" aria-label="Fermer les paramètres" onClick={() => setSettingsOpen(false)}><X size={20} /></button>
        </header>
        {!settingsSection ? <>
          {settingsSearch !== null && <input className="offline-settings-search" type="search" autoFocus
            aria-label="Filtrer les paramètres" placeholder="Rechercher un réglage" value={settingsSearch}
            onChange={event => setSettingsSearch(event.target.value)} />}
          <ul className="offline-collection-menu offline-settings-menu">
            {settingsSections.filter(({ title, detail }) => searchText(`${title} ${detail}`).includes(searchText(settingsSearch?.trim() ?? '')))
              .map(({ id, title, detail, icon: Icon }) => <li key={id}><button type="button" onClick={() => setSettingsSection(id)}>
                <span className="offline-collection-icon"><Icon size={20} aria-hidden="true" /></span>
                <span className="offline-settings-menu-copy"><strong>{title}</strong><small>{detail}</small></span>
                <ChevronRight className="offline-settings-chevron" size={16} aria-hidden="true" />
              </button></li>)}
          </ul>
        </> : <div className="offline-settings">
        {settingsSection === 'statistics' && <ListeningStatistics daily={dailyListening} tracks={tracksById} />}
        {state.message && state.message !== state.backupStatus && <p role="status">{state.message}</p>}
        {state.backupStatus && <p role="status">{state.backupStatus}</p>}
        {settingsSection === 'audio' && <details className="offline-equalizer-settings">
          <summary>Égaliseur</summary>
          <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
            onApply={value => send('equalizer', value)} />
        </details>}
        {settingsSection === 'library' && <><div className="offline-settings-actions">
          <button type="button" disabled={state.importing || state.restoringBackup || state.recoverableImport} onClick={() => send('indexWaveMP3')}>
            Indexer WaveMP3
          </button>
          <button disabled={state.importing || state.recoverableImport} onClick={() => send('import')}>
            <Download size={17} /> Importer des fichiers
          </button>
          <button disabled={state.importing || state.recoverableImport} onClick={() => send('importFolder')}>
            <Folder size={17} /> Importer un dossier
          </button>
          <button type="button" disabled={state.importing || state.recoverableImport || !state.importedFolderNames?.length}
            onClick={() => send('scanFolders')}>Actualiser les dossiers enregistrés</button>
          {state.importing && !state.restoringBackup && <button type="button" onClick={() => send('cancelImport')}>
            Annuler l'import
          </button>}
          {state.recoverableImport && !state.importing && <>
            <button type="button" onClick={() => send('resumeImport')}>Reprendre l'import interrompu</button>
            <button type="button" onClick={() => send('abandonImport')}>Abandonner cette session</button>
          </>}
          <button disabled={state.rescanning || !state.tracks.length} onClick={() => send('rescanTags')}>
            {state.rescanning ? 'Lecture des tags…' : 'Relire les tags de la collection'}
          </button>
        </div>
        {state.tracks.some(track => track.unavailable) && <p role="status">{state.tracks.filter(track => track.unavailable).length} fichier(s) indisponible(s) lors du dernier scan. Les favoris et statistiques sont conservés.</p>}
        {state.importing && importProgress && <p role="status">{importProgress.stage} · {importProgress.processed} traités, {importProgress.detected} détectés, {importProgress.imported} indexés, {importProgress.updated} actualisés, {importProgress.moved} déplacés, {importProgress.skipped} ignorés, {importProgress.failed} en erreur · {importProgress.elapsedSeconds} s</p>}
        <small>Wave Player lit les fichiers à leur emplacement d’origine. Utilise « Actualiser les dossiers enregistrés » pour ajouter les nouveaux titres et vérifier ceux déjà indexés.</small></>}
        {settingsSection === 'waveform' && <>
          <div className="offline-settings-actions"><button disabled={!state.tracks.length || Boolean(state.waveformBatch && state.waveformBatch.completed < state.waveformBatch.total)}
            onClick={() => send('generateMissingWaveforms')}>Générer les waveforms manquantes</button></div>
          {state.waveformBatch && <div>
          <progress aria-label="Vérification des waveforms" value={state.waveformBatch.completed} max={state.waveformBatch.total} />
          <p role="status">{state.waveformBatch.completed} / {state.waveformBatch.total} morceaux vérifiés
            {state.waveformBatch.failed > 0 && ` · ${state.waveformBatch.failed} en échec`}</p>
          </div>}
        </>}
        {settingsSection === 'covers' && <ul className="offline-collection-menu">
          {state.tracks.filter(track => !track.coverUrl).map(track => <li key={track.id}>
            <button type="button" onClick={() => send('changeCover', { id: track.id })}>
              <Image size={18} aria-hidden="true" /><span>{track.title}</span><small>Choisir une image</small>
            </button>
          </li>)}
          {state.tracks.every(track => track.coverUrl) && <li>Aucune pochette manquante.</li>}
        </ul>}
        {preferenceFields.filter(([key]) => preferenceSections[key] === settingsSection).map(([key, title]) => <label key={key}>
          <span>{title}</span>
          <input type="checkbox" checked={state.preferences[key] ?? false}
            onChange={event => send('preference', { key, enabled: event.target.checked })} />
        </label>)}
        {settingsSection === 'library' && <label>
          <span>Compter une écoute après</span>
          <select value={state.preferences.countedAfterPercent ?? 50}
            onChange={event => send('listeningThreshold', { percentage: Number(event.target.value) })}>
            {[25, 50, 75, 90].map(percentage => <option key={percentage} value={percentage}>{percentage} %</option>)}
          </select>
        </label>}
        {settingsSection === 'audio' && <><label>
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
        </label></>}
        {settingsSection === 'backup' && <><div className="offline-settings-actions">
          <button onClick={() => send('exportPreferences')}>Exporter les réglages</button>
          <button disabled={state.importing || state.restoringBackup} onClick={() => send('importPreferences')}>Importer les réglages</button>
        </div>
        <label>
          <span>Exclure WaveMP3 de la sauvegarde iCloud
            <small>Fichiers → Sur mon iPhone → Wave Player → WaveMP3</small>
          </span>
          <input type="checkbox" checked={state.waveMP3BackupExcluded ?? false} onChange={event =>
            send('excludeWaveMP3Backup', { enabled: event.target.checked })} />
        </label>
        <label>
          <span>Exclure les données locales de Wave de la sauvegarde iCloud
            <small>Bibliothèque, pochettes, waveforms et anciennes copies internes.</small>
          </span>
          <input type="checkbox" checked={state.backupExcluded ?? false} onChange={event =>
            send('excludeWaveBackup', { enabled: event.target.checked })} />
        </label>
        <div className="offline-storage">
          <p>{state.tracks.length} titres · {new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
            .format(audioSize / (audioSize >= 1e9 ? 1e9 : 1e6))} {audioSize >= 1e9 ? 'Go' : 'Mo'} d’audio indexé</p>
          <p>La bibliothèque locale conserve les références aux dossiers source, les favoris, les playlists, les statistiques et les signets. Garde les fichiers audio à leur emplacement d’origine pour pouvoir les lire.</p>
          <div className="offline-settings-actions">
            <button onClick={() => send('exportLibrary')}>Sauvegarder la bibliothèque</button>
            <button disabled={state.importing || state.restoringBackup} onClick={() => send('prepareLegacyRollback')}>
              Préparer le retour à l'ancienne IPA
            </button>
            <button disabled={state.importing || state.restoringBackup} onClick={() => send('importPreferences')}>
              {state.restoringBackup ? 'Restauration en cours…' : 'Restaurer une sauvegarde'}
            </button>
          </div>
          {state.backupFoldersToReconnect && <>
            {state.backupFoldersToReconnect.length > 0 && <p>Dossiers d’origine : {state.backupFoldersToReconnect.join(', ')}</p>}
            <button type="button" disabled={state.importing || state.restoringBackup} onClick={() => send('reconnectBackupFolders')}>
              Reconnecter les dossiers
            </button>
          </>}
          <p>Pour libérer de l’espace, utilise Sélectionner dans la liste des titres.</p>
        </div></>}
        {settingsSection === 'performance' && (timings ? <dl>
          <dt>Morceau</dt><dd>{timings.title}</dd>
          <dt>Affichage du lecteur</dt><dd>{timings.opened === undefined ? '—' : `${timings.opened} ms`}</dd>
          <dt>Démarrage confirmé par iOS</dt><dd>{timings.started === undefined ? '—' : `${timings.started} ms`}</dd>
          <dt>Affichage de la waveform</dt><dd>{timings.waveform === undefined ? '—' : `${timings.waveform} ms`}</dd>
        </dl> : <p>Touche un morceau dans la bibliothèque pour mesurer les délais.</p>)}
        {settingsSection === 'diagnostics' && <div className="offline-settings-actions">
          <button type="button" onClick={() => send('readDiagnostics')}>Vérifier SQLite et afficher le journal</button>
          <button type="button" onClick={() => send('exportDiagnostics')}>Exporter le journal</button>
          <button type="button" onClick={() => send('clearDiagnostics')}>Effacer le journal</button>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto' }}>{diagnostics}</pre>
        </div>}
        </div>}
      </section>}
      {state.message && <p role="status">{state.message}</p>}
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
      {searching && <Library tracks={searchLibrary} {...searchGroups} playlists={[]} favorites={state.favorites}
        showSearch={false} smartPlaylists={emptySmartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        views={emptyViews} favoriteOnly active="tracks" query="" currentTrackId={currentId ?? null}
        revealToken={searchOpen ? revealToken : 0} onRevealMissing={revealInAllTracks}
        onActive={setView} onQuery={setQuery} onPlay={(track, queue) => {
          saveSearch(query); playTrack(track, queue);
        }} onFavorite={favoriteTrack} onPlayNext={queueNext} onAddToQueue={queueTrack} />}
      {searching && !searchLibrary.length && <p>Aucun titre trouvé.</p>}
      </section>}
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
        <nav className="offline-folder-nav offline-folder-heading" aria-label="Chemin du dossier">
          {!folder.length && <strong>Structure de dossiers</strong>}
          {folder.map((part, index) => <button key={index} type="button"
            aria-current={index === folder.length - 1 ? 'location' : undefined}
            onClick={() => setFolder(folder.slice(0, index + 1))}>{part}</button>)}
          <button type="button" className="offline-folder-more" aria-label="Options du dossier" aria-expanded={folderOptionsOpen}
            onClick={() => setFolderOptionsOpen(!folderOptionsOpen)}>⋮</button>
        </nav>
        {folderOptionsOpen && <div className="offline-folder-nav">
          <button type="button" onClick={() => setFoldersOpen(true)}>Tous les dossiers</button>
          {folders.subtree.length > 0 && <>
          <button onClick={() => playFolder(false)}><Play size={16} /> Lire le dossier</button>
          <button onClick={() => playFolder(true)}><Shuffle size={16} /> Mélanger le dossier</button>
          {folders.children.length > 0 && <button onClick={() => playGroups(folders.subtree, 'folder')}>Mélanger par dossier</button>}
          </>}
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
      {homeList && <div className="offline-library-heading"><strong>Tous les morceaux</strong>
        <small>{visibleLibrary.length} {visibleLibrary.length === 1 ? 'titre' : 'titres'}</small></div>}
      {(!folder || folders.tracks.length > 0) && <Library key={JSON.stringify([collection, folder, homeList, libraryResetToken])}
        {...groups} tracks={collection ? collections[collection] : folders.tracks} playlists={state.playlists} favorites={state.favorites}
        showSearch={false} matchesSearch={matchesSearch} smartPlaylists={emptySmartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        showFilters={!homeList && (!folder || folderOptionsOpen)} showFolderFilter={!folder}
        showTrackTools={!folder || folderOptionsOpen} showEmptyState={!homeList}
        views={homeList || folder || collection ? emptyViews : views} preservePlaylistOrder preserveTrackOrder={collection !== null} allowReverseOrder={!homeList}
        active={collection === 'favorites' || collection === 'most-played' ? collection : folder || collection ? 'tracks' : view}
        query="" favoriteOnly currentTrackId={currentId ?? null} onActive={setView} onQuery={setQuery}
        revealToken={searchOpen ? 0 : revealToken} onRevealMissing={revealInAllTracks}
        onPlay={playTrack} onFavorite={favoriteTrack} onPlayNext={queueNext}
        onAddSelection={homeList ? undefined : queueSelection} onPlaylistSelection={setPlaylistSelection}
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
        <footer ref={playerPanel} className={current && expanded ? 'offline-player offline-player-expanded' : 'offline-player'}
          onClick={event => {
            if (current && !expanded && event.target === event.currentTarget) {
              rememberPlaybackOrigin();
              setExpanded(true);
            }
          }}>
          {current ? <>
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
                className={`${outgoing ? 'offline-track-exit' : outgoingTrack ? 'offline-track-enter' : ''} offline-track-slide-${trackTransition?.direction ?? 'left'}`}>
            {track.coverUrl
              ? <img className="offline-player-cover" alt="" draggable={false} src={track.coverUrl} />
              : <div className="offline-cover-empty" aria-hidden="true"><AudioLines size={70} strokeWidth={1.2} /></div>}
            <div className="offline-player-title">
              <strong>{track.title}</strong><small>{track.artist}</small>
            </div>
            </div>;
            })}
          </div>}
          {!expanded && <button type="button" className="offline-current offline-mini-progress" aria-label="Ouvrir le lecteur"
            onClick={() => { rememberPlaybackOrigin(); setExpanded(true); }}>
            <span className="offline-mini-cover" aria-hidden="true">
              {current.coverUrl ? <img src={current.coverUrl} alt="" draggable={false} /> : <AudioLines size={21} />}
            </span>
            <span className="offline-mini-details">
              <strong>{current.title}</strong>
              <small>{current.artist}</small>
            </span>
            <ChevronUp size={18} aria-hidden="true" />
            <progress aria-label="Progression du morceau" max={current.duration || 1} value={displayPosition} />
          </button>}
          {expanded && <div className="offline-player-options">
            <button aria-pressed={state.favorites.includes(current.id)} aria-label="Favori"
              onClick={() => send('favorite', { id: current.id, favorite: !state.favorites.includes(current.id) })}><Heart size={20} /></button>
            <button aria-pressed={state.disliked.includes(current.id)} aria-label="Je n’aime pas ce titre"
              onClick={() => send('dislike', { id: current.id, enabled: !state.disliked.includes(current.id) })}><ThumbsDown size={18} /></button>
            <button aria-pressed={state.shuffle} aria-label={`Aléatoire : ${state.shuffle && shuffleMode >= 0 ? shuffleChoices[shuffleMode]?.label : 'désactivé'}. Changer de mode`}
              onClick={cycleShuffle}>
              <Shuffle size={18} /> {state.shuffle && shuffleMode >= 0 ? `Aléatoire · ${shuffleChoices[shuffleMode]?.label}` : 'Aléatoire'}
            </button>
            <button aria-pressed={state.repeatMode !== 'off'} onClick={() => {
              const next = repeatModes[(repeatModes.indexOf(state.repeatMode) + 1) % repeatModes.length];
              send('repeat', { mode: next });
            }}>↻ {repeatLabels[state.repeatMode] ?? 'Répéter'}</button>
            <button type="button" className="offline-info-trigger" aria-label="Informations et playlists" aria-expanded={infoOpen}
              onClick={() => setInfoOpen(true)}><MoreVertical size={20} /></button>
          </div>}
          {expanded && <div className="offline-progress">
            <div className="offline-progress-time">
              <span>{formatTime(displayPosition)}</span>
            </div>
            <div className={peaks ? 'offline-seek offline-seek-wave' : 'offline-seek offline-seek-loading'}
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
          {expanded && <div className="offline-volume"><Volume2 size={19} aria-hidden="true" />
            <div className="offline-volume-slot" ref={volumeSlot} aria-hidden="true" />
          </div>}
          {expanded && !pendingPlay && state.message.startsWith('Lecture impossible') && <p role="status">{state.message}</p>}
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
          {expanded && infoOpen && <section key={current.id} className="offline-track-info offline-info-sheet" aria-label="Informations et playlists">
            <header><h2>Informations et playlists</h2><button type="button" aria-label="Fermer les informations" onClick={() => setInfoOpen(false)}><X size={20} /></button></header>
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
          </section>}
          {queueOpen && <section ref={queuePanel} className="offline-queue-page offline-search-page" aria-label="File d'attente">
            <header className="offline-header"><button type="button" onClick={() => setQueueOpen(false)}>‹ Retour</button>
              <h1>À suivre ({nextTracks.length})</h1></header>
            {!nextTracks.length && <p>La file d'attente est vide.</p>}
            <ol>{nextTracks.map((id, index) => {
              const queueIndex = state.index + 1 + index;
              const title = tracksById.get(id)?.title;
              return <li className={queueDrop === queueIndex ? 'offline-queue-row offline-queue-drop' : 'offline-queue-row'}
                data-queue-index={queueIndex} key={queueIndex}>
                <button onClick={() => { send('jump', { index: queueIndex }); setQueueOpen(false); }}>{title}</button>
                <div>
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
                </div>
              </li>;
            })}</ol>
          </section>}
          </div>
          </> : <>
            <div className="offline-mini-progress offline-mini-empty" aria-hidden="true">
              <span className="offline-mini-cover"><AudioLines size={21} /></span>
              <progress max={1} value={0} />
            </div>
            {transport(false)}
          </>}
          {(!expanded || !current) && <nav className="offline-player-shortcuts" aria-label="Raccourcis du lecteur">
            <button type="button" aria-expanded={collectionPage !== null} onClick={() => setCollectionPage('menu')}>
              <LayoutGrid size={17} /> Collection
            </button>
            <button type="button" aria-label="Ouvrir l’égaliseur" aria-expanded={equalizerOpen} onClick={() => setEqualizerOpen(true)}>
              <ChartNoAxesColumn size={20} aria-hidden="true" /><span>Égaliseur</span>
            </button>
            <button type="button" aria-label="Rechercher depuis le lecteur" aria-expanded={searchOpen} onClick={openSearch}><Search size={17} /> Rechercher</button>
            <button type="button" disabled={!current} aria-expanded={expanded && queueOpen} onClick={openQueue}><ListMusic size={17} /> À suivre</button>
            <button type="button" aria-label="Ouvrir les paramètres" aria-expanded={settingsOpen} onClick={() => {
              setSettingsOpen(true);
              setSettingsSection(null);
              setSettingsSearch(null);
            }}><Settings size={18} /> Paramètres</button>
          </nav>}
        </footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Wave />);
