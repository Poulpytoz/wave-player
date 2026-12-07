import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, AudioLines, ChartNoAxesColumn, ChevronLeft, ChevronRight, ChevronUp, Compass, Disc3, Download, Folder, FolderTree, GripVertical, Headphones, Heart, History, Image, LayoutGrid, ListMusic, Lock, Mic2, Monitor, MoreVertical, Music2, Pause, Play, Plus, RotateCcw, Save, Search, Settings, Shuffle, SkipBack, SkipForward, ThumbsDown, Volume2, X } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, ListeningTrackStats, Playlist, SmartPlaylist, Track } from '../src/types/music';
import { EqualizerPanel, type EqualizerSettings } from './EqualizerPanel';
import { ListeningStatistics, type DailyListening } from './ListeningStatistics';
import '../src/styles.css';
import './mobile.css';

type Snapshot = {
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
  message: string;
};
type LibraryUpdate = Pick<Snapshot, 'tracks' | 'favorites' | 'favoriteDates' | 'playlists' |
  'importedFolderNames' | 'searchHistory' | 'disliked'>;
type PlaybackUpdate = Omit<Snapshot, keyof LibraryUpdate | 'queue' | 'listening'> & {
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
    wavePeaks: (result: { id: string; peaks?: number[] }) => void;
    wavePlayComplete: (request: number, started: boolean) => void;
    waveBatchProgress: (total: number, completed: number, failed: number) => void;
    webkit?: { messageHandlers: { wave: { postMessage: (message: object) => void } } };
  }
}

const views = ['tracks', 'artists', 'albums', 'playlists'] as const;
const collectionCards = [
  { id: 'favorites', label: 'Favoris', icon: Heart },
  { id: 'most-played', label: 'Les plus √©cout√©s', icon: AudioLines },
  { id: 'recently-played', label: '√âcout√©s r√©cemment', icon: History },
  { id: 'recently-added', label: 'Ajouts r√©cents', icon: Plus },
  { id: 'unplayed', label: 'Jamais √©cout√©s', icon: Compass, description: 'Les titres que tu n‚Äôas pas encore lanc√©s.' },
  { id: 'rediscover', label: '√Ä red√©couvrir', icon: RotateCcw, description: 'Les titres dont la derni√®re √©coute compt√©e remonte √† au moins 30 jours.' },
] as const;
type CollectionId = (typeof collectionCards)[number]['id'];
const searchScopes = [
  ['all', 'Tout'], ['title', 'Titres'], ['artist', 'Artistes'], ['albumArtist', 'Artistes de l‚Äôalbum'], ['album', 'Albums'], ['folder', 'Dossiers'],
] as const;
type SearchScope = (typeof searchScopes)[number][0];
const preferenceFields = [
  ['resumeHeadphones', 'Reprendre √† la reconnexion du casque'],
  ['keepScreenOn', 'Laisser l‚Äô√©cran allum√©'],
  ['lockScreenArtwork', 'Afficher la pochette sur l‚Äô√©cran verrouill√©'],
  ['coverBackdrop', 'Estomper la pochette en arri√®re-plan'],
  ['gapless', 'Encha√Æner sans pause (lecture standard)'],
  ['manualCrossfade', 'Fondu sur Pr√©c√©dent et Suivant (lecture standard)'],
  ['hideShortTracks', 'Masquer les titres de moins de 30 secondes'],
] as const;
type PreferenceKey = (typeof preferenceFields)[number][0];
const settingsSections = [
  { id: 'appearance', title: 'Apparence', detail: '√âcran allum√© pendant la lecture', icon: Monitor },
  { id: 'audio', title: 'Audio', detail: '√âgaliseur, fondu encha√Æn√©, lecture sans pause et ReplayGain', icon: Volume2 },
  { id: 'waveform', title: 'Visualisation', detail: 'G√©n√©ration des waveforms manquantes', icon: AudioLines },
  { id: 'backdrop', title: 'Arri√®re-plan', detail: 'Pochette estomp√©e dans le lecteur', icon: LayoutGrid },
  { id: 'covers', title: 'Pochettes', detail: 'Ajouter une image aux titres sans pochette', icon: Image },
  { id: 'library', title: 'Collection', detail: 'Dossiers musicaux et tags', icon: FolderTree },
  { id: 'headphones', title: 'Casque / Bluetooth', detail: 'Reprise √† la reconnexion du casque', icon: Headphones },
  { id: 'lock', title: '√âcran de verrouillage', detail: 'Affichage de la pochette', icon: Lock },
  { id: 'backup', title: 'Stockage et sauvegarde', detail: 'Exporter ou restaurer la biblioth√®que et les r√©glages', icon: Save },
  { id: 'performance', title: 'Performances', detail: 'D√©lais d‚Äôouverture, de lecture et de waveform', icon: ChartNoAxesColumn },
  { id: 'statistics', title: 'Statistiques', detail: 'Temps d‚Äô√©coute et titres les plus jou√©s', icon: AudioLines },
] as const;
type SettingsSection = (typeof settingsSections)[number]['id'];
const preferenceSections: Record<PreferenceKey, SettingsSection> = {
  resumeHeadphones: 'headphones', keepScreenOn: 'appearance', lockScreenArtwork: 'lock',
  coverBackdrop: 'backdrop', gapless: 'audio', manualCrossfade: 'audio', hideShortTracks: 'library',
};
const trackFields = [
  ['title', 'Titre'], ['artist', 'Artiste'], ['album', 'Album'], ['albumArtist', 'Artiste de l‚Äôalbum'], ['genre', 'Genres s√©par√©s par des virgules'],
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
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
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
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [revealTrack, setRevealTrack] = useState(0);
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
  const latestTrack = useRef(currentTrack);
  latestTrack.current = currentTrack;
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
  const shuffleChoices = useMemo(() => {
    const tracks = state?.tracks ?? [];
    const folderPath = currentTrack ? JSON.stringify(trackFolder(currentTrack)) : '';
    const favorites = new Set(state?.favorites);
    return [
      { label: 'Toute la biblioth√®que', tracks },
      { label: 'Dossier en cours', tracks: tracks.filter(track => JSON.stringify(trackFolder(track)) === folderPath) },
      { label: 'Les plus √©cout√©s', tracks: tracks.filter(track => (state?.listening[track.id]?.playCount ?? 0) > 0) },
      { label: 'Favoris', tracks: tracks.filter(track => favorites.has(track.id)) },
    ];
  }, [state?.tracks, state?.favorites, state?.listening, currentTrack]);
  useEffect(() => {
    if (!state?.shuffle) setShuffleMode(-1);
  }, [state?.shuffle]);
  const searchLibrary = useMemo(() => (state?.tracks ?? []).filter(track =>
    (!state?.preferences.hideShortTracks || track.duration >= 30) && matchesSearch(track)),
  [state?.tracks, state?.preferences.hideShortTracks, matchesSearch]);
  const searchCategories = useMemo(() => {
    if (!searching || !['artist', 'albumArtist', 'album'].includes(searchScope)) return [];
    const field = searchScope as 'artist' | 'albumArtist' | 'album';
    const categories = new Map<string, { field: typeof field; value: string; label: string }>();
    for (const track of searchLibrary) {
      const value = field === 'album' ? albumKey(track) : track[field];
      categories.set(value, { field, value, label: field === 'album' ? `${track.album} ¬∑ ${track.albumArtist}` : track[field] });
    }
    return [...categories.values()].sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  }, [searching, searchScope, searchLibrary]);
  const nextTracks = useMemo(() => state?.queue.slice(state.index + 1) ?? [], [state?.queue, state?.index]);

  useEffect(() => {
    if (playlistSelection) playlistSelectionPanel.current?.scrollIntoView({ block: 'center' });
  }, [playlistSelection]);

  useLayoutEffect(() => {
    if (!revealTrack) return;
    document.querySelector('.offline-wave .track-row.current')?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [revealTrack]);

  useEffect(() => { setInfoOpen(false); }, [currentId]);
  useEffect(() => {
    if (volumeDraft === null) return;
    if (Math.abs((state?.preferences.playbackVolume ?? 1) - volumeDraft) < .001) {
      setVolumeDraft(null);
      return;
    }
    const timer = window.setTimeout(() => send('playbackVolume', { volume: volumeDraft }), 120);
    return () => window.clearTimeout(timer);
  }, [volumeDraft, state?.preferences.playbackVolume]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(previous => {
        if ('tracks' in next) return next;
        const { library, queue, ...playback } = next;
        const data = library ?? previous;
        if (!data) return previous;
        return {
          ...playback, queue: queue ?? previous?.queue ?? [], tracks: data.tracks,
          favorites: data.favorites, favoriteDates: data.favoriteDates, playlists: data.playlists,
          importedFolderNames: data.importedFolderNames, listening: next.listening ?? previous?.listening ?? {},
          searchHistory: data.searchHistory, disliked: data.disliked,
        };
      });
      if (next.openPlayer) setExpanded(true);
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

  if (!state) return <p role="status">{window.webkit ? 'Chargement de la biblioth√®que‚Ä¶' : 'Ouvrez Wave Player sur iPhone.'}</p>;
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
  const repeatLabels: Record<string, string> = { off: 'R√©p√©ter', all: 'R√©p√©ter la file', one: 'R√©p√©ter le titre', stop: 'Arr√™t apr√®s ce titre' };
  const transport = (full: boolean) => <div className={full ? 'offline-transport' : 'offline-mini-transport'}
    onClick={event => {
      if (!full && current && event.target === event.currentTarget) setExpanded(true);
    }}>
    <button aria-label="Pr√©c√©dent" disabled={!current} onClick={() => changeTrack('previous')}><SkipBack fill="currentColor" /></button>
    {full && <button className="offline-skip" aria-label="Reculer de 10 secondes" onClick={() => send('skip', { seconds: -10 })}>‚àí10 s</button>}
    <button className="offline-transport-main" aria-label={state.playing ? 'Pause' : 'Lecture'} disabled={!current} onClick={toggle}>
      {state.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
    </button>
    {full && <button className="offline-skip" aria-label="Avancer de 10 secondes" onClick={() => send('skip', { seconds: 10 })}>+10 s</button>}
    <button aria-label="Suivant" disabled={!current || !state.canAdvance} onClick={() => changeTrack('next')}><SkipForward fill="currentColor" /></button>
  </div>;
  const locateTrack = (track: Track) => {
    setCollection(null);
    setTrackCategory(undefined);
    const path = trackFolder(track);
    setFolder(existing => existing?.length === path.length && existing.every((part, index) => part === path[index]) ? existing : path);
    setView('tracks');
    setQuery('');
    setSearchOpen(false);
    setHistoryOpen(false);
    setRevealTrack(value => value + 1);
  };
  const dismissPlayer = (reveal = true) => {
    if (closingAnimation.current) return;
    send('playerTransition');
    const track = reveal ? latestTrack.current : undefined;
    const panel = playerPanel.current;
    const source = track && panel?.querySelector<HTMLElement>(
      '.offline-swipe-surface > :not(.offline-track-exit) > :is(.offline-player-cover, .offline-cover-empty)'
    );
    const close = () => {
      setExpanded(false);
      setInfoOpen(false);
      if (reveal && latestTrack.current && (!source || latestTrack.current.id !== track?.id)) locateTrack(latestTrack.current);
    };
    if (!panel || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (source && track) locateTrack(track);
      close();
      return;
    }
    let floatingCover: HTMLElement | undefined;
    let target: HTMLElement | null = null;
    let coverAnimation: Animation | undefined;
    const duration = 360;
    const easing = 'cubic-bezier(.22,.72,.24,1)';
    if (source && track) {
      const start = source.getBoundingClientRect();
      flushSync(() => locateTrack(track));
      const row = document.querySelector<HTMLElement>('.offline-wave .track-row.current');
      target = row?.querySelector<HTMLElement>('.thumb') ?? null;
      const end = target?.getBoundingClientRect();
      if (target && end && start.width > 0 && start.height > 0 && end.width > 0 && end.height > 0) {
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
  useEffect(() => {
    window.waveSettingsBack = () => {
      if (infoOpen) setInfoOpen(false);
      else if (queueOpen) setQueueOpen(false);
      else if (equalizerOpen) setEqualizerOpen(false);
      else if (settingsOpen) goBackSettings();
      else if (searchOpen) setSearchOpen(false);
      else if (foldersOpen) setFoldersOpen(false);
      else if (collectionPage) setCollectionPage(null);
      else if (playlistSelection) setPlaylistSelection(undefined);
      else if (expanded) dismissPlayer(false);
      else if (folder?.length) setFolder(folder.slice(0, -1));
      else if (folder || collection || trackCategory) openCategory();
    };
    return () => { window.waveSettingsBack = () => {}; };
  }, [infoOpen, queueOpen, equalizerOpen, settingsOpen, settingsSection, searchOpen, foldersOpen,
    collectionPage, playlistSelection, expanded, folder, collection, trackCategory]);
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
    { label: 'G√©rer les titres', icon: ListMusic, open: () => { fromCollection(); setManageTracks(true); } },
    { label: 'Dossiers', icon: Folder, open: () => { setCollectionPage(null); setFoldersOpen(true); } },
    { label: 'Structure de dossiers', icon: FolderTree, open: () => fromCollection('tracks', []) },
    { label: 'Albums', icon: Disc3, open: () => fromCollection('albums') },
    { label: 'Artistes', icon: Mic2, open: () => fromCollection('artists') },
    { label: 'Genres', icon: AudioLines, open: () => setCollectionPage('genres') },
    { label: 'Listes de lecture', icon: ListMusic, open: () => fromCollection('playlists') },
    { label: 'File d‚Äôattente', icon: ListMusic, open: openQueue, detail: state.queue.length, disabled: !current },
    { label: 'M√©langer les albums', icon: Shuffle, disabled: state.tracks.length < 2, open: () => {
      setCollectionPage(null); playGroups(state.tracks, 'album');
    } },
    { label: 'M√©langer les dossiers', icon: Shuffle, disabled: state.tracks.length < 2, open: () => {
      setCollectionPage(null); playGroups(state.tracks, 'folder');
    } },
    ...collectionCards.map(({ id, label, icon }) => ({
      label: id === 'favorites' ? 'Les mieux not√©s' : label,
      icon,
      detail: id === 'favorites' ? `${collections[id].length} favoris` : collections[id].length,
      open: () => fromCollection('tracks', null, id),
    })),
  ];

  return (
    <main className="offline-wave offline-wave-has-player">
      {equalizerOpen && <section className="offline-search-page offline-equalizer-page" aria-label="R√©glages audio">
        <header className="offline-header">
          <button type="button" onClick={() => setEqualizerOpen(false)}>‚Äπ Retour</button><h1>√âgaliseur</h1>
        </header>
        <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
          onApply={value => send('equalizer', value)} />
      </section>}
      {collectionPage && <section key={collectionPage} className="offline-search-page" aria-label={collectionPage === 'menu' ? 'Menu Collection' : 'Genres'}>
        <header className="offline-header">
          <button type="button" onClick={() => setCollectionPage(collectionPage === 'genres' ? 'menu' : null)}>‚Äπ Retour</button>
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
        {collectionPage === 'menu' && allFolders.length > 0 && <section aria-label="Dossiers import√©s">
          <h2 className="offline-imported-folders-title">Dossiers import√©s</h2>
          <ul className="offline-collection-menu">
            {allFolders.filter(({ path }) => path.length === 1).map(({ path, count }) => <li key={path[0]}>
              <button type="button" onClick={() => fromCollection('tracks', path)}>
                <span className="offline-collection-icon"><Folder size={20} aria-hidden="true" /></span>
                <span>{path[0]}</span><small>{count}</small>
              </button>
            </li>)}
          </ul>
        </section>}
        {collectionPage === 'genres' && !genres.length && <p>Aucun genre renseign√©.</p>}
      </section>}
      {settingsOpen && <section key={settingsSection ?? 'settings'} className="offline-search-page offline-settings-page"
        aria-label="R√©glages de Wave Player">
        <header className="offline-header offline-settings-header">
          <button type="button" aria-label="Retour" onClick={goBackSettings}><ChevronLeft size={22} /></button>
          <h1>{settingsSections.find(section => section.id === settingsSection)?.title ?? 'Param√®tres'}</h1>
          {!settingsSection && <button type="button" aria-label="Rechercher dans les param√®tres" onClick={() =>
            setSettingsSearch(settingsSearch === null ? '' : null)}><Search size={20} /></button>}
          <button type="button" aria-label="Fermer les param√®tres" onClick={() => setSettingsOpen(false)}><X size={20} /></button>
        </header>
        {!settingsSection ? <>
          {settingsSearch !== null && <input className="offline-settings-search" type="search" autoFocus
            aria-label="Filtrer les param√®tres" placeholder="Rechercher un r√©glage" value={settingsSearch}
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
          <summary>√âgaliseur</summary>
          <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
            onApply={value => send('equalizer', value)} />
        </details>}
        {settingsSection === 'library' && <><div className="offline-settings-actions">
          <button type="button" disabled={state.importing || state.restoringBackup} onClick={() => send('indexWaveMP3')}>
            Indexer WaveMP3
          </button>
          <button disabled={state.importing} onClick={() => send('import')}>
            <Download size={17} /> Importer des fichiers
          </button>
          <button disabled={state.importing} onClick={() => send('importFolder')}>
            <Folder size={17} /> Importer un dossier
          </button>
          <button disabled={state.rescanning || !state.tracks.length} onClick={() => send('rescanTags')}>
            {state.rescanning ? 'Lecture des tags‚Ä¶' : 'Relire les tags de la collection'}
          </button>
        </div>
        <small>Wave Player indexe les morceaux depuis Fichiers et les lit √† leur emplacement d‚Äôorigine. S√©lectionne √† nouveau un dossier pour actualiser son index.</small></>}
        {settingsSection === 'waveform' && <>
          <div className="offline-settings-actions"><button disabled={!state.tracks.length || Boolean(state.waveformBatch && state.waveformBatch.completed < state.waveformBatch.total)}
            onClick={() => send('generateMissingWaveforms')}>G√©n√©rer les waveforms manquantes</button></div>
          {state.waveformBatch && <div>
          <progress aria-label="V√©rification des waveforms" value={state.waveformBatch.completed} max={state.waveformBatch.total} />
          <p role="status">{state.waveformBatch.completed} / {state.waveformBatch.total} morceaux v√©rifi√©s
            {state.waveformBatch.failed > 0 && ` ¬∑ ${state.waveformBatch.failed} en √©chec`}</p>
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
          <span>Compter une √©coute apr√®s</span>
          <select value={state.preferences.countedAfterPercent ?? 50}
            onChange={event => send('listeningThreshold', { percentage: Number(event.target.value) })}>
            {[25, 50, 75, 90].map(percentage => <option key={percentage} value={percentage}>{percentage} %</option>)}
          </select>
        </label>}
        {settingsSection === 'audio' && <><label>
          <span>Fondu encha√Æn√© <small>Prioritaire sur la lecture sans pause</small></span>
          <select aria-label="Fondu encha√Æn√©" value={state.preferences.crossfadeSeconds ?? 0}
            onChange={event => send('crossfade', { seconds: Number(event.target.value) })}>
            {[0, 2, 4, 6, 8].map(seconds => <option key={seconds} value={seconds}>
              {seconds ? `${seconds} s` : 'D√©sactiv√©'}
            </option>)}
          </select>
        </label>
        <label>
          <span>ReplayGain <small>Ajuste le niveau selon les tags audio</small></span>
          <select aria-label="ReplayGain" value={state.preferences.replayGainMode ?? 'off'}
            onChange={event => send('replayGain', { mode: event.target.value })}>
            <option value="off">D√©sactiv√©</option>
            <option value="track">Par titre</option>
            <option value="album">Par album</option>
          </select>
        </label></>}
        {settingsSection === 'backup' && <><div className="offline-settings-actions">
          <button onClick={() => send('exportPreferences')}>Exporter les r√©glages</button>
          <button disabled={state.importing || state.restoringBackup} onClick={() => send('importPreferences')}>Importer les r√©glages</button>
        </div>
        <label>
          <span>Exclure WaveMP3 de la sauvegarde iCloud
            <small>Fichiers ‚Üí Sur mon iPhone ‚Üí Wave Player ‚Üí WaveMP3</small>
          </span>
          <input type="checkbox" checked={state.waveMP3BackupExcluded ?? false} onChange={event =>
            send('excludeWaveMP3Backup', { enabled: event.target.checked })} />
        </label>
        <label>
          <span>Exclure les donn√©es locales de Wave de la sauvegarde iCloud
            <small>Biblioth√®que, pochettes, waveforms et anciennes copies internes.</small>
          </span>
          <input type="checkbox" checked={state.backupExcluded ?? false} onChange={event =>
            send('excludeWaveBackup', { enabled: event.target.checked })} />
        </label>
        <div className="offline-storage">
          <p>{state.tracks.length} titres ¬∑ {new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
            .format(audioSize / (audioSize >= 1e9 ? 1e9 : 1e6))} {audioSize >= 1e9 ? 'Go' : 'Mo'} d‚Äôaudio index√©</p>
          <p>Le fichier JSON conserve les r√©f√©rences aux dossiers source, les favoris, les playlists, les statistiques et les signets. Garde les fichiers audio √† leur emplacement d‚Äôorigine pour pouvoir les lire.</p>
          <div className="offline-settings-actions">
            <button onClick={() => send('exportLibrary')}>Sauvegarder la biblioth√®que</button>
            <button disabled={state.importing || state.restoringBackup} onClick={() => send('importPreferences')}>
              {state.restoringBackup ? 'Restauration en cours‚Ä¶' : 'Restaurer une sauvegarde'}
            </button>
          </div>
          {state.backupFoldersToReconnect && <>
            {state.backupFoldersToReconnect.length > 0 && <p>Dossiers d‚Äôorigine : {state.backupFoldersToReconnect.join(', ')}</p>}
            <button type="button" disabled={state.importing || state.restoringBackup} onClick={() => send('reconnectBackupFolders')}>
              Reconnecter les dossiers
            </button>
          </>}
          <p>Pour lib√©rer de l‚Äôespace, utilise S√©lectionner dans la liste des titres.</p>
        </div></>}
        {settingsSection === 'performance' && (timings ? <dl>
          <dt>Morceau</dt><dd>{timings.title}</dd>
          <dt>Affichage du lecteur</dt><dd>{timings.opened === undefined ? '‚Äî' : `${timings.opened} ms`}</dd>
          <dt>D√©marrage confirm√© par iOS</dt><dd>{timings.started === undefined ? '‚Äî' : `${timings.started} ms`}</dd>
          <dt>Affichage de la waveform</dt><dd>{timings.waveform === undefined ? '‚Äî' : `${timings.waveform} ms`}</dd>
        </dl> : <p>Touche un morceau dans la biblioth√®que pour mesurer les d√©lais.</p>)}
        </div>}
      </section>}
      {state.message && <p role="status">{state.message}</p>}
      {searchOpen && <section className="offline-search-page" aria-label="Recherche">
      <header className="offline-header">
        <button onClick={() => setSearchOpen(false)}>‚Äπ Retour</button><h1>Recherche</h1>
      </header>
      <form className="search-box offline-search" onSubmit={event => {
        event.preventDefault();
        saveSearch(query);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}>
        <Search size={18} aria-hidden="true" />
        <input ref={searchInput} type="search" enterKeyHint="search" aria-label="Rechercher dans la biblioth√®que" maxLength={160}
          placeholder="Rechercher titre, artiste, album‚Ä¶" value={query} onFocus={() => setHistoryOpen(true)}
          onChange={event => { setQuery(event.target.value); setHistoryOpen(true); }} />
        {searching && <button className="offline-search-clear" type="button" aria-label="Effacer la recherche"
          onClick={() => { setQuery(''); setHistoryOpen(true); }}><X size={17} /></button>}
        <button type="submit">Rechercher</button>
      </form>
      {(searching || historyOpen) && <nav className="offline-search-scopes" aria-label="Filtrer la recherche">
        {searchScopes.map(([scope, label]) => <button key={scope} type="button" aria-pressed={searchScope === scope}
          onClick={() => setSearchScope(scope)}>{label}</button>)}
      </nav>}
      {searchCategories.length > 0 && <div className="offline-folder-nav offline-search-results" aria-label="Cat√©gories trouv√©es">
        {searchCategories.map(category => <button key={category.value} onClick={() => {
          saveSearch(query);
          setSearchOpen(false);
          openCategory(category);
        }}>{category.label}</button>)}
      </div>}
      {historyOpen && !query.trim() && state.searchHistory.length > 0 && (
        <section className="offline-search-history" aria-label="Historique de recherche">
          <div className="offline-history-heading">
            <strong>Recherches r√©centes</strong>
            <button type="button" onClick={() => send('clearSearch')}>Tout effacer</button>
          </div>
          <ul>{state.searchHistory.map(item => (
            <li key={item}>
              <button type="button" onClick={() => { setQuery(item); saveSearch(item); }}>{item}</button>
              <button type="button" aria-label={`Supprimer ¬´ ${item} ¬ª de l‚Äôhistorique`}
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
      {searching && !searchLibrary.length && <p>Aucun titre trouv√©.</p>}
      </section>}
      {foldersOpen && <section className="offline-search-page" aria-label="Tous les dossiers">
        <header className="offline-header">
          <button onClick={() => setFoldersOpen(false)}>‚Äπ Retour</button><h1>Tous les dossiers</h1>
        </header>
        {allFolders.map(({ path, count }) => <button type="button" className="offline-folder-row"
          key={JSON.stringify(path)} onClick={() => {
            openCategory(undefined, path);
            setFoldersOpen(false);
            window.scrollTo(0, 0);
          }}>
          <Folder size={18} /><span>{path.join(' / ')}</span><small>{count} {count === 1 ? 'titre' : 'titres'}</small>
        </button>)}
        {!allFolders.length && <p>Aucun dossier import√©.</p>}
      </section>}
      {trackCategory && <div className="offline-folder-nav">
        <strong>{trackCategory.label}</strong>
        <button onClick={() => openCategory()}>Toute la collection</button>
      </div>}
      {collection === 'recently-played' && !collections[collection].length && <p>Aucune √©coute r√©cente.</p>}
      {collection === 'recently-added' && !collections[collection].length && <p>Aucun titre import√©.</p>}
      {selectedCollection && <section className="offline-collection-actions" aria-label={selectedCollection.label}>
        {'description' in selectedCollection && <p>{selectedCollection.description}</p>}
        {collectionToPlay.length ? <div className="offline-folder-nav">
          <button type="button" onClick={() => playTracks(collectionToPlay, false)}><Play size={16} /> Lire la s√©lection</button>
          <button type="button" onClick={() => playTracks(collectionToPlay, true)}><Shuffle size={16} /> M√©langer la s√©lection</button>
        </div> : 'description' in selectedCollection && <p>Aucun titre dans cette s√©lection.</p>}
      </section>}
      {folder && <section className="offline-folders" aria-label="Arborescence des dossiers">
        <nav className="offline-folder-nav offline-folder-heading" aria-label="Chemin du dossier">
          {!folder.length && <strong>Structure de dossiers</strong>}
          {folder.map((part, index) => <button key={index} type="button"
            aria-current={index === folder.length - 1 ? 'location' : undefined}
            onClick={() => setFolder(folder.slice(0, index + 1))}>{part}</button>)}
          <button type="button" className="ofgm|„[hëÈÏ∂ªßq´^w€èÀöYOH›]Kú]Y]YV⁄[ô^Kà]òX⁄»H›]KùòX⁄‹Àôö\ú›
⁄\ôNà»	öYOH›]Kú]Y]YV⁄[ô^HJH[ŸH»ô]\õàBà]ô[XZ[ö[ô»H›]€⁄[ôÀô\ò][€àH›]€⁄[ôÀò›\úô[ù[YBà]\ò][€àHZ[ä€€ôöY›\ôY\ò][€ãZ[ä›]€⁄[ôÀô\ò][€ã[ò€€Z[ôÀô\ò][€äH»äBà›X\ôô[XZ[ö[ô»àåKô[XZ[ö[ô»H\ò][€à[ŸH»ô]\õàBà»H‹õ‹‹ŸòYJúõ€Nà›]€⁄[ôÀŒà[ò€€Z[ôÀòX⁄ŒàòX⁄À[ô^à[ô^\ò][€éàô[XZ[ö[ô BàBÇàö]ò]Hù[ò»X[ùX[ù[\
»[ô^à[ù
HOàõ€€¬à›X\ô›]Kú]Y]YKö[ôXŸ\Àò€€ùZ[ú [ô^
H[ŸH»ô]\õàò[ŸHBà]›\ùH[ô^OH›]Kö[ô^»à
›]Kõ€ô’òX⁄‘‹⁄][€úœ÷‹›]Kú]Y]YV⁄[ô^WHœ»
Bà›X\ôôYô\ô[òŸ\ÀõX[ùX[‹õ‹‹ŸòYHOHùYKY\]X[^ô\ãô[òXõY^Z[ôÀà[ô^OH›]Kö[ô^]›]€⁄[ô»H]Y[Àà]òX⁄»H›]KùòX⁄‹Àôö\ú›
⁄\ôNà»	öYOH›]Kú]Y]YV⁄[ô^HJH[ŸH»ô]\õàù[\
Œà[ô^›\ù]à›\ù
HBà›‹‹õ‹‹ŸòYJ
Bàÿ[òŸ[ÿ⁄Y[Y]Y[ 
Bà]ô\\ôYHŸ[X›Yô\\ò][€èÀò]Y[»œ»
]Y[‘ô\\ò][€èÀöYOHòX⁄ÀöY»ô\\ôY]Y[»àö[
Bà›X\ô][ò€€Z[ô»Hô\\ôYœ»
ûO»Xúò\ûKõXZŸP]Y[‘^Y\äòX⁄ JH[ŸH»ô]\õàù[\
Œà[ô^›\ù]à›\ù
HBà]\ò][€àHZ[äåÕK›]€⁄[ôÀô\ò][€àH›]€⁄[ôÀò›\úô[ù[YK
[ò€€Z[ôÀô\ò][€àH›\ù
H»äBà›X\ô\ò][€ààåK‹õ‹‹ŸòYJúõ€Nà›]€⁄[ôÀŒà[ò€€Z[ôÀòX⁄ŒàòX⁄À[ô^à[ô^\ò][€éà\ò][€ã›\ù]à›\ù
Bà[ŸH»ô]\õàù[\
Œà[ô^›\ù]à›\ù
HBàô]\õàùYBàBÇàö]ò]Hù[ò»‹õ‹‹ŸòYJúõ€H›]€⁄[ôŒàUê]Y[‘^Y\ã»[ò€€Z[ôŒàUê]Y[‘^Y\ãàòX⁄Œàÿÿ[òX⁄À[ô^à[ù\ò][€éà›XõK›\ù]à›XõHH
HOàõ€€¬à\ÿÿ\ô]Y[‘ô\\ò][€ä
Bà[ò€€Z[ôÀô[Yÿ]HHŸ[Çà[ò€€Z[ôÀò›\úô[ù[YHH›\ù]à[ò€€Z[ôÀùõ€[YHHà›X\ô[ò€€Z[ôÀú^J
H[ŸH»ô]\õàò[ŸHBàô[Y[Xô\ì€ô’òX⁄‘‹⁄][€ä
BàŸY€Y[ù€‹Hö[àòY[ô–]Y[»H›]€⁄[ô¬à]Y[»H[ò€€Z[ô¬à›]€⁄[ôÀúŸ]õ€[YJòYQ\ò][€éà\ò][€äBà[ò€€Z[ôÀúŸ]õ€[YJ^XòX⁄’õ€[YJõ‹éàòX⁄ KòYQ\ò][€éà\ò][€äBà][Y\àH[Y\ä[YR[ù\ùò[à\ò][€ãô\X]Œàò[ŸJH»›ŸXZ»Ÿ[óH»[àŸ[èÀú›‹‹õ‹‹ŸòYJ
HBàòYQ[ô[Y\àH[Y\Çàù[ì€‹õXZ[ãòY
[Y\ãõ‹ì[ŸNàò€€[[€äBà›]Kö[ô^H[ô^à›]Kú‹⁄][€àH›\ù]à€›[ùY›\úô[ù^HHò[ŸBà\›[ôYŸX€€ô»Hàô]ö[›\’X⁄»H]J
Bà\ù€‹ö»HÿY\ù€‹ö òX⁄ Bà\ú⁄\›

BàXõ\⁄

Bàô]\õàùYBàBÇàö]ò]Hù[ò»›‹‹õ‹‹ŸòYJ
H¬àòYQ[ô[Y\èÀö[ùò[Y]J
BàòYQ[ô[Y\àHö[à›X\ô]›]€⁄[ô»HòY[ô–]Y[»[ŸH»ô]\õàBàòY[ô–]Y[»Hö[à›]€⁄[ôÀú›‹

BàYà]òX⁄»H›\úô[ù»]Y[œÀúŸ]õ€[YJ^XòX⁄’õ€[YJõ‹éàòX⁄ KòYQ\ò][€éà
HBàBÇàö]ò]Hò\à[›‹—ÿ\\‹Œàõ€€¬àôYô\ô[òŸ\Àôÿ\\‹»OHùYH	âà
ôYô\ô[òŸ\Àò‹õ‹‹ŸòYTŸX€€ô»œ»
HOH	âÇàY\]X[^ô\ãô[òXõY	âàŸY€Y[ù€‹OHö[	âà›]Kúô\X][ŸHOHõ€ôHà	âà›]Kúô\X][ŸHOHú›‹ÇàBÇàö]ò]Hù[ò»ÿ⁄Y[Qÿ\\‹“YîôXYJ
H¬à›X\ô[›‹—ÿ\\‹Àÿ⁄Y[Y]Y[»OHö[]›]€⁄[ô»H]Y[À][ò€€Z[ô»Hô\\ôY]Y[Àà][ô^H\€€Z[ô“[ô^[ô^OH›]Kö[ô^à]Y[‘ô\\ò][€èÀöYOH›]Kú]Y]YV⁄[ô^Kà]òX⁄»H›]KùòX⁄‹Àôö\ú›
⁄\ôNà»	öYOH›]Kú]Y]YV⁄[ô^HJH[ŸH»ô]\õàBà]ô[XZ[ö[ô»H›]€⁄[ôÀô\ò][€àH›]€⁄[ôÀò›\úô[ù[YBà›X\ôô[XZ[ö[ô»èHåãô[XZ[ö[ô»HKåçH[ŸH»ô]\õàBà[ò€€Z[ôÀô[Yÿ]HHŸ[Çà[ò€€Z[ôÀùõ€[YHH^XòX⁄’õ€[YJõ‹éàòX⁄ Bà[ò€€Z[ôÀò›\úô[ù[YHHàô\\ôY]Y[»Hö[àYà[ò€€Z[ôÀú^J][YNà›]€⁄[ôÀô]öXŸP›\úô[ù[YH
»ô[XZ[ö[ô H¬àÿ⁄Y[Y]Y[»H
òX⁄ÀöY[ò€€Z[ô BàBàBÇàö]ò]Hù[ò»ÿ[òŸ[ÿ⁄Y[Y]Y[ 
H¬à›X\ô]ÿ⁄Y[YHÿ⁄Y[Y]Y[»[ŸH»ô]\õàBàÿ⁄Y[Y]Y[»Hö[àÿ⁄Y[Yú^Y\ãú›‹

Bà\ÿÿ\ô]Y[‘ô\\ò][€ä
BàBÇàö]ò]Hù[ò»õ€[›Tÿ⁄Y[Y]Y[ 
HOàõ€€¬à›X\ô]ÿ⁄Y[YHÿ⁄Y[Y]Y[À][ô^H\€€Z[ô“[ô^à›]Kú]Y]YV⁄[ô^HOHÿ⁄Y[YöY[›‹—ÿ\\‹»[ŸH»ô]\õàò[ŸHBàÿ⁄Y[Y]Y[»Hö[à\ÿÿ\ô]Y[‘ô\\ò][€ä
Bà]Y[»Hÿ⁄Y[Yú^Y\Çà›]Kö[ô^H[ô^à›]Kú‹⁄][€àHÿ⁄Y[Yú^Y\ãò›\úô[ù[YBà€›[ùY›\úô[ù^HHò[ŸBà\›[ôYŸX€€ô»HàYà]òX⁄»H›\úô[ù»\ù€‹ö»HÿY\ù€‹ö òX⁄ HBà›\ù[Y\ä
Bà\ú⁄\›

BàXõ\⁄

Bàô]\õàùYBàBÇàö]ò]Hù[ò»\ÿÿ\ô]Y[‘ô\\ò][€ä
H¬à]Y[‘ô\\ò][€àHö[àô\\ôY]Y[»Hö[àBÇàö]ò]Hù[ò»ô\\ôU\€€Z[ô–]Y[ 
H¬à›X\ô^Z[ôÀY\]X[^ô\ãô[òXõY]YH\€€Z[ô’òX⁄“Yà]òX⁄»H›]KùòX⁄‹Àôö\ú›
⁄\ôNà»	öYOHYJH[ŸH¬à\ÿÿ\ô]Y[‘ô\\ò][€ä
Bàô]\õÇàBà›X\ô]Y[‘ô\\ò][€èÀöYOHY[ŸH»ô]\õàBà]⁄Ÿ[àHURQ

Bà]Y[‘ô\\ò][€àH
Y⁄Ÿ[äBàô\\ôY]Y[»Hö[à]Xúò\ûHHŸ[ãõXúò\ûBà]Y[‘ô\\ò][€î]Y]YKò\ﬁ[ò»»›ŸXZ»Ÿ[óH[Çà]]‹ô[X\Ÿ\€€¬à]^Y\àHûO»Xúò\ûKõXZŸP]Y[‘^Y\äòX⁄ Bà][XYŸHHòX⁄Àò€›ô\ï\õOHö[»ö[àRR[XYŸJ€€ù[ù”Ÿëö[NàXúò\ûKò€›ô\ïTì
Y
Kú]
Bà\‹]⁄]Y]YKõXZ[ãò\ﬁ[ò»»›ŸXZ»Ÿ[óH[Çà›X\ô]Ÿ[ãŸ[ãò]Y[‘ô\\ò][€èÀù⁄Ÿ[àOH⁄Ÿ[ãŸ[ãú^Z[ôÀàŸ[ãù\€€Z[ô’òX⁄“YOHY]^Y\à[ŸH»ô]\õàBàYà][XYŸH»Ÿ[ãúô\\ôY\ù€‹ö»H
Y[XYŸJHBàYà^Y\ãúô\\ôU‘^J
H»Ÿ[ãúô\\ôY]Y[»H^Y\àBàBàBàBàBÇàù[ò»]\ŸJ
H¬à›‹‹õ‹‹ŸòYJ
Bàÿ[òŸ[ÿ⁄Y[Y]Y[ 
Bà\ÿ€€õôX›YXY€ô\Àúô[[›ôP[

Bàô\›[YPYù\í[ù\úù\[€àHò[ŸBà]Y[œÀú]\ŸJ
BàYà]\]X[^ôY]Y[»»\]X[^ôY]Y[Àú›‹
]à\]X[^ôY]Y[Àú‹⁄][€äHBà›‹[Y\ä
Bà\ú⁄\›

BàXõ\⁄

BàBÇà\ÿÿ\ôXõTô\›[àù[ò»ŸYZ »ŸX€€ôŒà›XõJHOàõ€€¬à›X\ôŸX€€ôÀö\—ö[ö]K]›\úô[ù[ŸH»ô]\õàò[ŸHBà›‹‹õ‹‹ŸòYJ
Bàÿ[òŸ[ÿ⁄Y[Y]Y[ 
Bà›]Kú‹⁄][€àHX^
Z[äŸX€€ôÀ›\úô[ùô\ò][€äJBà]Y[œÀò›\úô[ù[YHH›]Kú‹⁄][€ÇàYà]^Y\àH\]X[^ôY]Y[»¬àYà^Y\ãú^Z[ôÀ›]Kú‹⁄][€à^Y\ãô\ò][€à¬à»»ûH^Y\ãú^Júõ€Nà›]Kú‹⁄][€äHBàÿ]⁄»^Y\ãú›‹
]à›]Kú‹⁄][€äN»›‹[Y\ä
HBàH[ŸH¬à^Y\ãú›‹
]à›]Kú‹⁄][€äBà›‹[Y\ä
BàBàBà\ú⁄\›

BàXõ\⁄

Bàô]\õàùYBàBÇà\ÿÿ\ôXõTô\›[àù[ò»ô]ö[›\ 
HOàõ€€¬à›X\ô›]Kö[ô^à›]Kú]Y]YKö[ôXŸ\Àò€€ùZ[ú ›]Kö[ô^
H[ŸH»ô]\õàò[ŸHBàô]\õàX[ùX[ù[\
Œà›]Kö[ô^HJBàBÇàù[ò»]Y[‘^Y\ëYö[ö\⁄^Z[ô »^Y\éàUê]Y[‘^Y\ã›XÿŸ\‹Ÿù[HõYŒàõ€€
H¬àYà^Y\àOOHÿ⁄Y[Y]Y[œÀú^Y\à¬àÿ[òŸ[ÿ⁄Y[Y]Y[ 
Bàô]\õÇàBàYà^Y\àOOHòY[ô–]Y[»¬à›‹‹õ‹‹ŸòYJ
Bàô]\õÇàBà›X\ô^Y\àOOH]Y[»[ŸH»ô]\õàBàö[ö\⁄òX⁄ ›XÿŸ\‹ŒàõY BàBÇàö]ò]Hù[ò»ö[ö\⁄òX⁄ ›XÿŸ\‹»õYŒàõ€€
H¬à›‹‹õ‹‹ŸòYJ
BàYàõYÀõ€[›Tÿ⁄Y[Y]Y[ 
H»ô]\õàBàÿ[òŸ[ÿ⁄Y[Y]Y[ 
BàYàõY»¬àYà]òX⁄»H›\úô[ù»›]Kõ€ô’òX⁄‘‹⁄][€úœÀúô[[›ôUò[YJõ‹íŸ^NàòX⁄ÀöY
HBàYà]€‹HŸY€Y[ù€‹»ŸYZ €‹ú›\ù
N»ô\›[YJ
N»ô]\õàBàYà›]Kúô\X][ŸHOHõ€ôHà»ù[\
Œà›]Kö[ô^
N»ô]\õàBàYà›]Kúô\X][ŸHOHú›‹ã]\€€Z[ô“[ô^»ù[\
Œà\€€Z[ô“[ô^
N»ô]\õàBàBà]Y[»Hö[à\]X[^ôY]Y[»Hö[à›]Kú‹⁄][€àHà›‹[Y\ä
Bà€›[ùY›\úô[ù^HHò[ŸBà\›[ôYŸX€€ô»HàYàYõY»»Y\‹ÿYŸHHìHX›\ôHH[‹òŸX]HH0Í]0ÍH[ù\úõ€\YH\à[ôH\úô]\à]Y[ÀààBà\ú⁄\›

BàXõ\⁄

BàBÇàù[ò»]Y[‘^Y\ëX€ŸQ\úõ‹ëYÿÿ›\ä»^Y\éàUê]Y[‘^Y\ã\úõ‹éà\úõ‹è H¬à]Y[‘^Y\ëYö[ö\⁄^Z[ô ^Y\ã›XÿŸ\‹Ÿù[Nàò[ŸJBàBÇàö]ò]Hù[ò»›\ù[Y\ä
H¬à›‹[Y\ä
Bàô]ö[›\’X⁄»H]J
Bà]ô^H[Y\ä[YR[ù\ùò[àŸY€Y[ù€‹OHö[»çHàåKô\X]ŒàùYJH»›ŸXZ»Ÿ[óH»[Çà›X\ô]Ÿ[ãŸ[ãú^Z[ô»[ŸH»ô]\õàBàŸ[ãúôX€‹ô\›[ö[ô 
BàYà]€‹HŸ[ãúŸY€Y[ù€‹Ÿ[ãú‹⁄][€àèH€‹ô[ô¬àŸ[ãúŸYZ €‹ú›\ù
BàH[ŸHYàŸ[ãúŸY€Y[ù€‹OHö[¬àŸ[ãúÿ⁄Y[Qÿ\\‹“YîôXYJ
BàŸ[ãòôY⁄[ê‹õ‹‹ŸòYRYîôXYJ
BàBàYà]J
Kù[YR[ù\ùò[⁄[òŸJŸ[ãõ\›ÿ]ôJHèHH»Ÿ[ãú\ú⁄\›

HBàŸ[ãúõŸ‹ô\‹œ Ÿ[ãú‹⁄][€äBàBà[Y\àHô^àù[ì€‹õXZ[ãòY
ô^õ‹ì[ŸNàò€€[[€äBàBÇàö]ò]Hù[ò»ôX€‹ô\›[ö[ô 
H¬à›X\ô]òX⁄»H›\úô[ù[ŸH»ô]\õàBà]õ›»H]J
Bà][\ŸYHZ[äKX^
õ›Àù[YR[ù\ùò[⁄[òŸJô]ö[›\’X⁄ JJBàô]ö[›\’X⁄»Hõ›¬à\›[ôYŸX€€ô»
œH[\ŸYàò\à›]»H›]Kõ\›[ö[ôœ÷›òX⁄ÀöYHœ»ÿÿ[\›[ö[ô‘›] òX⁄“YàòX⁄ÀöYà^P€›[ùà\›^YY]ààã›[ŸX€€ôŒà
Bà›]Àù›[ŸX€€ô»
œH[\ŸYà]úòX›[€àH›XõJôYô\ô[òŸ\Àò€›[ùYYù\î\òŸ[ùœ»L
H»Là]ôXX⁄Yô\⁄€HX€›[ùY›\úô[ù^H	âà\›[ôYŸX€€ô»èHX^
çKòX⁄Àô\ò][€à
àúòX›[€äBàYàôXX⁄Yô\⁄€¬à€›[ùY›\úô[ù^HHùYBà›]Àú^P€›[ù
œHBà›]Àõ\›^YY]HT”ŒåQ]Qõ‹õX]\ä
Kú›ö[ô úõ€Nàõ› BàBàYà›]Kõ\›[ö[ô»OHö[»›]Kõ\›[ö[ô»HŒóHBà›]Kõ\›[ö[ôœ÷›òX⁄ÀöYHH›]¬àYà[\ŸYà»ôX€‹ôZ[S\›[ö[ô òX⁄ÀöY]àõ›ÀŸX€€ôŒà[\ŸY€›[ùYàôXX⁄Yô\⁄€
HBàYàôXX⁄Yô\⁄€¬à\ú⁄\›

Bà⁄[ôŸY 
BàBàBÇàö]ò]Hù[ò»ôX€‹ôZ[S\›[ö[ô »Yà›ö[ôÀ]]Nà]KŸX€€ôŒà›XõK€›[ùYàõ€€
H¬à]ÿ[[ô\àHÿ[[ô\äY[ùYöY\éàô‹ôY€‹öX[äBàù[ò»^RŸ^J»]Nà]JHOà›ö[ô»¬à]\ù»Hÿ[[ô\ãô]P€€\€ô[ù ÀûYX\ãõ[€ùô^WKúõ€Nà]JBàô]\õà›ö[ô õ‹õX]àâLILôILôã\ùÀûYX\àœ»\ùÀõ[€ùœ»\ùÀô^Hœ»
BàBà]^HH^RŸ^J]JBàYà\››]\›X‹—^HOH^H¬à\››]\›X‹—^HH^BàYà]›]ŸôàHÿ[[ô\ãô]JûPY[ôŒàô^Kò[YNàLéKŒà]JH¬à]ö\ú›^HH^RŸ^J›]ŸôäBà›]KôZ[S\›[ö[ô»H›]KôZ[S\›[ö[ôœÀôö[\à»	öŸ^HèHö\ú›^HBàBàBàYà›]KôZ[S\›[ö[ô»OHö[»›]KôZ[S\›[ö[ô»HŒóHBàò\à›]»H›]KôZ[S\›[ö[ôœ÷Ÿ^WO÷⁄YHœ»Z[S\›[ö[ô 
Bà›]ÀúŸX€€ô»
œHŸX€€ô¬àYà€›[ùY»›]Àú^\»
œHHBà›]KôZ[S\›[ö[ôœ÷Ÿ^KYò][àŒóWV⁄YHH›]¬àBÇàö]ò]Hù[ò»›‹[Y\ä
H¬à[Y\èÀö[ùò[Y]J
Bà[Y\àHö[àBÇàö]ò]Hù[ò»Xõ\⁄

H¬àYà]ÿ⁄Y[Y]Y[Àÿ⁄Y[Y]Y[ÀöYOH\€€Z[ô’òX⁄“YX[›‹—ÿ\\‹»¬àÿ[òŸ[ÿ⁄Y[Y]Y[ 
BàBàô\\ôU\€€Z[ô–]Y[ 
Bà]€€[X[ô»HTô[[›P€€[X[ôŸ[ù\ãú⁄\ôY

Bà]\’òX⁄»H›\úô[ùOHö[à€€[X[ôÀú^P€€[X[ôö\—[òXõYH\’òX⁄¬à€€[X[ôÀú]\ŸP€€[X[ôö\—[òXõYH\’òX⁄¬à€€[X[ôÀùŸŸ€T^T]\ŸP€€[X[ôö\—[òXõYH\’òX⁄¬à€€[X[ôÀò⁄[ôŸT^XòX⁄‘‹⁄][€ê€€[X[ôö\—[òXõYH\’òX⁄¬à€€[X[ôÀúô]ö[›\’òX⁄–€€[X[ôö\—[òXõYH\’òX⁄¬à€€[X[ôÀõô^òX⁄–€€[X[ôö\—[òXõYHÿ[êYò[òŸBà›X\ô]òX⁄»H›\úô[ù[ŸH¬àTõ›‘^Z[ô“[ôõ–Ÿ[ù\ãôYò][

Kõõ›‘^Z[ô“[ôõ»Hö[à⁄[ôŸY 
Bàô]\õÇàBàò\à[ôõŒà‘›ö[ôŒà[ûWHH¬àTYYXR][Tõ‹\ùU]NàòX⁄Àù]KTYYXR][Tõ‹\ùP\ù\›àòX⁄Àò\ù\›àTõ›‘^Z[ô“[ôõ‘õ‹\ùQ^\õò[€€ù[ùY[ùYöY\éàòX⁄ÀöYàTYYXR][Tõ‹\ùP[ù[U]NàòX⁄Àò[ù[KTYYXR][Tõ‹\ùT^XòX⁄—\ò][€éàòX⁄Àô\ò][€ãàTõ›‘^Z[ô“[ôõ‘õ‹\ùQ[\ŸY^XòX⁄’[YNà‹⁄][€ãTõ›‘^Z[ô“[ôõ‘õ‹\ùT^XòX⁄‘ò]Nà^Z[ô»»HààTõ›‘^Z[ô“[ôõ‘õ‹\ùT^XòX⁄‘]Y]YR[ô^à›]Kö[ô^Tõ›‘^Z[ô“[ôõ‘õ‹\ùT^XòX⁄‘]Y]YP€›[ùà›]Kú]Y]YKò€›[ùàBàYàôYô\ô[òŸ\Àõÿ⁄‘ÿ‹ôY[ê\ù€‹öÀ]\ù€‹ö»»[ôõ÷”TYYXR][Tõ‹\ùP\ù€‹ö◊HH\ù€‹ö»BàTõ›‘^Z[ô“[ôõ–Ÿ[ù\ãôYò][

Kõõ›‘^Z[ô“[ôõ»H[ôõ¬à⁄[ôŸY 
BàBÇàö]ò]Hù[ò»€€ôöY›\ôP€€[X[ô 
H¬à]€€[X[ô»HTô[[›P€€[X[ôŸ[ù\ãú⁄\ôY

Bà€€[X[ôÀú⁄⁄\õ‹ùÿ\ô€€[X[ôö\—[òXõYHò[ŸBà€€[X[ôÀú⁄⁄\òX⁄›ÿ\ô€€[X[ôö\—[òXõYHò[ŸBà€€[X[ôÀúŸYZ—õ‹ùÿ\ô€€[X[ôö\—[òXõYHò[ŸBà€€[X[ôÀúŸYZ–òX⁄›ÿ\ô€€[X[ôö\—[òXõYHò[ŸBàù[ò»ö[ô
»€€[X[ôàTô[[›P€€[X[ô»^X›]Nà\ÿÿ\[ô»
ÿÿ[^Y\äHOàõ€€
H¬à€€[X[ôòY\ôŸ]»›ŸXZ»Ÿ[óH»[Çà›X\ô]Ÿ[à[ŸH»ô]\õàò€€[X[ôòZ[YBà]›XÿŸ\‹»HôXYö\”XZ[ïôXY»^X›]JŸ[äHà\‹]⁄]Y]YKõXZ[ãúﬁ[ò»»^X›]JŸ[äHBàô]\õà›XÿŸ\‹»»ú›XÿŸ\‹»àò€€[X[ôòZ[YàBàBàö[ô
€€[X[ôÀú^P€€[X[ô
H»	ú^Z[ô»	úô\›[YJ
HBàö[ô
€€[X[ôÀú]\ŸP€€[X[ô
H»	ú]\ŸJ
N»ô]\õàùYHBàö[ô
€€[X[ôÀùŸŸ€T^T]\ŸP€€[X[ô
H»^Y\à[ÇàYà^Y\ãú^Z[ô»»^Y\ãú]\ŸJ
N»ô]\õàùYHBàô]\õà^Y\ãúô\›[YJ
BàBàö[ô
€€[X[ôÀõô^òX⁄–€€[X[ô
H»	õô^

HBàö[ô
€€[X[ôÀúô]ö[›\’òX⁄–€€[X[ô
H»	úô]ö[›\ 
HBà€€[X[ôÀò⁄[ôŸT^XòX⁄‘‹⁄][€ê€€[X[ôòY\ôŸ]»›ŸXZ»Ÿ[óH]ô[ù[Çà›X\ô]Ÿ[ã]]ô[ùH]ô[ù\œ»T⁄[ôŸT^XòX⁄‘‹⁄][€ê€€[X[ô]ô[ù[ŸH»ô]\õàò€€[X[ôòZ[YBà]›XÿŸ\‹»HôXYö\”XZ[ïôXY»Ÿ[ãúŸYZ ]ô[ùú‹⁄][€ï[YJHà\‹]⁄]Y]YKõXZ[ãúﬁ[ò»»Ÿ[ãúŸYZ ]ô[ùú‹⁄][€ï[YJHBàô]\õà›XÿŸ\‹»»ú›XÿŸ\‹»àò€€[X[ôòZ[YàBàBÇàÿöò»ö]ò]Hù[ò»[ù\úù\[€ä»õ›YöXÿ][€éàõ›YöXÿ][€äH¬à]ò[Y\»Hõ›YöXÿ][€ãù\Ÿ\í[ôõ¬à\‹]⁄]Y]YKõXZ[ãò\ﬁ[ò»»›ŸXZ»Ÿ[óH[Çà›X\ô]Ÿ[ã]ò]»Hò[Y\œ÷–Uê]Y[‘Ÿ\‹⁄[€í[ù\úù\[€ï\RŸ^WH\œ»R[ùà]\HHUê]Y[‘Ÿ\‹⁄[€ãí[ù\úù\[€ï\Jò]’ò[YNàò] H[ŸH»ô]\õàBà›⁄]⁄\H¬àÿ\ŸHòôYÿ[éÇàÀ»S‘»X^H]ôH›‹YH\ôÿ\ôHôYõ‹ôH[]ô\ö[ô»\»õ›YöXÿ][€ãÇà]ÿ\‘^Z[ô»HŸ[ãù[Y\àOHö[àŸ[ãú]\ŸJ
BàŸ[ãúô\›[YPYù\í[ù\úù\[€àHÿ\‘^Z[ô¬àÿ\ŸHô[ôYÇà]‹[€ú»HUê]Y[‘Ÿ\‹⁄[€ãí[ù\úù\[€ì‹[€ú ò]’ò[YNàò[Y\œ÷–Uê]Y[‘Ÿ\‹⁄[€í[ù\úù\[€ì‹[€íŸ^WH\œ»R[ùœ»
BàYàŸ[ãúô\›[YPYù\í[ù\úù\[€ã‹[€úÀò€€ùZ[ú ú⁄›[ô\›[YJH»Ÿ[ãúô\›[YJ
HBàŸ[ãúô\›[YPYù\í[ù\úù\[€àHò[ŸBà[ö€õ›€àYò][àúôXZ¬àBàBàBÇàÿöò»ö]ò]Hù[ò»õ›]P⁄[ôŸY
»õ›YöXÿ][€éàõ›YöXÿ][€äH¬à›X\ô]ò]»Hõ›YöXÿ][€ãù\Ÿ\í[ôõœ÷–Uê]Y[‘Ÿ\‹⁄[€îõ›]P⁄[ôŸTôX\€€íŸ^WH\œ»R[ùà]ôX\€€àHUê]Y[‘Ÿ\‹⁄[€ãîõ›]P⁄[ôŸTôX\€€äò]’ò[YNàò] H[ŸH»ô]\õàBà\‹]⁄]Y]YKõXZ[ãò\ﬁ[ò»»›ŸXZ»Ÿ[óH[Çà›X\ô]Ÿ[à[ŸH»ô]\õàBà]›]]»HUê]Y[‘Ÿ\‹⁄[€ãú⁄\ôY[ú›[òŸJ
Kò›\úô[ùõ›]Kõ›]]¬à]XY€ô\»HŸ]
›]]Àôö[\à»Ÿ[ãöXY€ôT‹ùÀò€€ùZ[ú 	ú‹ù\JHKõX\
ùZY
JBà]ô]ö[›\»Hõ›YöXÿ][€ãù\Ÿ\í[ôõœ÷–Uê]Y[‘Ÿ\‹⁄[€îõ›]P⁄[ôŸTô]ö[›\‘õ›]RŸ^WH\œ»Uê]Y[‘Ÿ\‹⁄[€îõ›]Q\ÿ‹ö\[€Çà]€XY€ô\»HŸ]

ô]ö[›\œÀõ›]]»œ»◊JKôö[\à»Ÿ[ãöXY€ôT‹ùÀò€€ùZ[ú 	ú‹ù\JHKõX\
ùZY
JBàYàôX\€€àOHõ€]öXŸU[ò]òZ[XõK[€XY€ô\Àö\—[\Kà€XY€ô\Àö\—\⁄õ⁄[ù
⁄]àXY€ô\ KŸ[ãù[Y\àOHö[¬àŸ[ãú]\ŸJ
BàYàŸ[ãúôYô\ô[òŸ\Àúô\›[YRXY€ô\»»Ÿ[ãô\ÿ€€õôX›YXY€ô\»H€XY€ô\»BàH[ŸHYàôX\€€àOHõô]—]öXŸP]òZ[XõK\Ÿ[ãô\ÿ€€õôX›YXY€ô\Àö\—\⁄õ⁄[ù
⁄]àXY€ô\ H¬àŸ[ãúô\›[YJ
BàBàBàBüBÇúö]ò]H[ù[H^XòX⁄—\úõ‹éà\úõ‹à»ÿ\ŸHÿ[õõ›^HB