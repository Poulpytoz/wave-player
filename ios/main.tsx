import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDown, ArrowUp, AudioLines, ChevronDown, Clock, Compass, Download, Folder, Heart, History, ListMusic, Pause, Play, Plus, RotateCcw, Search, Settings, Shuffle, SkipBack, SkipForward, SlidersHorizontal, ThumbsDown, X } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, ListeningTrackStats, Playlist, SmartPlaylist, Track } from '../src/types/music';
import { EqualizerPanel, type EqualizerSettings } from './EqualizerPanel';
import '../src/styles.css';
import './mobile.css';

type Snapshot = {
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
  sleepDeadline?: number;
  preferences: Record<PreferenceKey, boolean> & { countedAfterPercent?: number; crossfadeSeconds?: number; replayGainMode?: string };
  playbackRate: number;
  equalizer: EqualizerSettings;
  importing: boolean;
  message: string;
};

declare global {
  interface Window {
    waveState: (state: Snapshot) => void;
    waveProgress: (seconds: number) => void;
    wavePeaks: (result: { id: string; peaks?: number[] }) => void;
    waveLyrics: (result: { id: string; text?: string }) => void;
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
  ['all', 'Tout'], ['title', 'Titres'], ['artist', 'Artistes'], ['album', 'Albums'], ['folder', 'Dossiers'],
] as const;
type SearchScope = (typeof searchScopes)[number][0];
const preferenceFields = [
  ['resumeHeadphones', 'Reprendre à la reconnexion du casque'],
  ['keepScreenOn', 'Laisser l’écran allumé'],
  ['lockScreenArtwork', 'Afficher la pochette sur l’écran verrouillé'],
  ['coverBackdrop', 'Estomper la pochette en arrière-plan'],
  ['gapless', 'Enchaîner sans pause (lecture standard)'],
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

function trackFolder(track: Track) {
  const parents = track.relPath.split('/').slice(0, -1);
  return parents.length ? parents : [track.libraryFolderName || 'Imports'];
}

function displayPeaks(peaks: number[]) {
  const count = Math.min(56, peaks.length);
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * peaks.length / count);
    const end = Math.floor((index + 1) * peaks.length / count);
    return Math.max(...peaks.slice(start, end));
  });
}

function pointerPosition(event: PointerEvent<HTMLInputElement>, duration: number) {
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
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [folder, setFolder] = useState<string[] | null>(null);
  const [waveform, setWaveform] = useState<{ id: string; peaks?: number[] }>();
  const [seekPreview, setSeekPreview] = useState<{ id: string; seconds: number }>();
  const seekPointer = useRef<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [showSleepTimer, setShowSleepTimer] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loopStart, setLoopStart] = useState<{ trackId: string; seconds: number }>();
  const [equalizerOpen, setEqualizerOpen] = useState(false);
  const [lyrics, setLyrics] = useState<Record<string, string | null>>({});
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const gesture = useRef<{
    id: number; x: number; y: number; scrollTop: number; scroll: HTMLElement | null;
    direction?: 'horizontal' | 'dismiss' | 'scroll';
  } | null>(null);
  const [view, setView] = useState<LibraryView>('tracks');
  const [collection, setCollection] = useState<CollectionId | null>(null);
  const [playlistName, setPlaylistName] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [targetPlaylist, setTargetPlaylist] = useState('');
  const [newPlaylist, setNewPlaylist] = useState('');
  const [managedPlaylistId, setManagedPlaylistId] = useState('');
  const [renamePlaylist, setRenamePlaylist] = useState('');
  const [confirmPlaylistDelete, setConfirmPlaylistDelete] = useState(false);
  const currentId = state?.queue[state.index];
  const tracksById = useMemo(() => new Map(state?.tracks.map(track => [track.id, track])), [state?.tracks]);
  const audioSize = useMemo(() => (state?.tracks ?? []).reduce((total, track) => total + track.size, 0), [state?.tracks]);
  const peaks = useMemo(() => waveform && waveform.id === currentId && waveform.peaks?.length
    ? displayPeaks(waveform.peaks) : undefined, [waveform, currentId]);
  const searching = query.trim().length > 0;
  const searchTerms = useMemo(() => searchText(query).trim().split(/\s+/).filter(Boolean), [query]);
  const matchesSearch = useCallback((track: Track) => {
    const fields = {
      title: track.title,
      artist: `${track.artist} ${track.albumArtist}`,
      album: track.album,
      folder: trackFolder(track).join(' '),
    };
    const text = searchText(searchScope === 'all'
      ? `${Object.values(fields).join(' ')} ${track.relPath} ${track.genre.join(' ')}`
      : fields[searchScope]);
    return searchTerms.every(term => text.includes(term));
  }, [searchScope, searchTerms]);
  const folders = useMemo(() => {
    const children = new Map<string, number>();
    const tracks: Track[] = [];
    const subtree: Track[] = [];
    for (const track of state?.tracks ?? []) {
      if (!folder) { tracks.push(track); continue; }
      const path = trackFolder(track);
      if (!folder.every((part, index) => part === path[index])) continue;
      subtree.push(track);
      const child = path[folder.length];
      if (child) children.set(child, (children.get(child) ?? 0) + 1);
      if (!child || searching) tracks.push(track);
    }
    return { tracks, subtree, children: [...children].sort(([a], [b]) => a.localeCompare(b, 'fr')) };
  }, [state?.tracks, folder, searching]);
  const groups = useMemo(() => groupTracks(folders.tracks), [folders.tracks]);
  const collections = useMemo(() => {
    const tracks = state?.tracks ?? [];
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
  }, [state?.tracks, state?.favorites, state?.favoriteDates, state?.listening, state?.disliked]);
  const collectionToPlay = useMemo(() => collection ? collections[collection].filter(matchesSearch) : [],
    [collection, collections, matchesSearch]);
  const nextTracks = useMemo(() => state?.queue.slice(state.index + 1) ?? [], [state?.queue, state?.index]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(next);
      setPosition(next.position);
      if (seekPointer.current === null) setSeekPreview(undefined);
    };
    window.waveProgress = setPosition;
    window.wavePeaks = setWaveform;
    window.waveLyrics = result => setLyrics(previous => ({ ...previous, [result.id]: result.text ?? null }));
    send('ready');
    const refresh = () => { if (!document.hidden) send('ready'); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  useEffect(() => {
    seekPointer.current = null;
    setSeekPreview(undefined);
    if (currentId) send('waveform', { id: currentId });
  }, [currentId]);

  useEffect(() => {
    if (!expanded || !state?.sleepDeadline) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expanded, state?.sleepDeadline]);

  const saveSearch = useCallback((value: string) => {
    if (value.trim()) send('saveSearch', { query: value });
    setHistoryOpen(false);
  }, []);

  const playTrack = useCallback((track: Track, queue: string[]) => {
    saveSearch(query);
    send('play', { id: track.id, queue });
    setExpanded(true);
  }, [query, saveSearch]);

  useEffect(() => {
    if (expanded && lyricsOpen && currentId && !(currentId in lyrics)) send('lyrics', { id: currentId });
  }, [expanded, lyricsOpen, currentId, lyrics]);

  if (!state) return <p role="status">{window.webkit ? 'Chargement de la bibliothèque…' : 'Ouvrez Wave Player sur iPhone.'}</p>;
  const current = currentId ? tracksById.get(currentId) : undefined;
  const displayPosition = seekPreview && seekPreview.id === currentId ? seekPreview.seconds : position;
  const start = loopStart && loopStart.trackId === currentId ? loopStart.seconds : undefined;
  const bookmarks = state.bookmarks ?? [];
  const managedPlaylist = state.playlists.find(playlist => playlist.id === managedPlaylistId);
  const sleepRemaining = state.sleepDeadline ? Math.max(0, Math.ceil(state.sleepDeadline - clock / 1000)) : 0;
  const toggle = () => send(state.playing ? 'pause' : 'resume');
  const startGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    const scroll = event.currentTarget.closest<HTMLElement>('.offline-player-expanded');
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
    if (start.direction === 'horizontal' || start.direction === 'dismiss') {
      const offset = start.direction === 'horizontal'
        ? `${Math.max(-24, Math.min(24, x / 4))}px 0`
        : `0 ${Math.max(0, Math.min(36, y / 3))}px`;
      event.currentTarget.style.translate = offset;
    }
  };
  const resetGesture = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    event.currentTarget.style.removeProperty('translate');
  };
  const finishGesture = (event: PointerEvent<HTMLDivElement>) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    resetGesture(event);
    if (start.direction !== 'horizontal' && start.direction !== 'scroll' &&
        start.scrollTop <= 2 && y >= 56 && y > Math.abs(x) * 1.25) {
      setExpanded(false);
    } else if (start.direction !== 'dismiss' && start.direction !== 'scroll' &&
        Math.abs(x) >= 48 && Math.abs(x) > Math.abs(y) * 1.25) {
      if (x < 0) send('previous');
      else if (state.canAdvance) send('next');
    }
  };
  const playTracks = (tracks: Track[], random: boolean) => {
    const queue = tracks.map(track => track.id);
    if (random) {
      for (let index = queue.length - 1; index > 0; index--) {
        const other = Math.floor(Math.random() * (index + 1));
        [queue[index], queue[other]] = [queue[other], queue[index]];
      }
    }
    if (queue[0]) {
      send('play', { id: queue[0], queue });
      setExpanded(true);
    }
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
        <button aria-label="Réglages" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}><Settings size={20} /></button>
      </header>
      {settingsOpen && <section className="offline-settings" aria-label="Réglages de Wave Player">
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
      </section>}
      <p role="status">{state.message || (state.tracks.length ? '' : 'Importez vos morceaux pour les écouter hors ligne.')}</p>
      <form className="search-box offline-search" onSubmit={event => {
        event.preventDefault();
        saveSearch(query);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}>
        <Search size={18} aria-hidden="true" />
        <input type="search" enterKeyHint="search" aria-label="Rechercher dans la bibliothèque" maxLength={160}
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
      <nav className="offline-folder-nav" aria-label="Bibliothèque">
        <button type="button" aria-pressed={!folder && !collection} onClick={() => { setFolder(null); setCollection(null); }}>
          <ListMusic size={17} /> Collection
        </button>
        <button type="button" aria-pressed={folder !== null} onClick={() => { setFolder([]); setCollection(null); }}>
          <Folder size={17} /> Dossiers
        </button>
        <button disabled={state.importing} onClick={() => send(folder ? 'importFolder' : 'import')}>
          <Download size={17} /> {folder ? 'Importer un dossier' : 'Importer'}
        </button>
      </nav>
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
          <button type="button" onClick={() => setFolder([])}>Tous les dossiers</button>
          {folder.map((part, index) => <button key={index} type="button"
            aria-current={index === folder.length - 1 ? 'location' : undefined}
            onClick={() => setFolder(folder.slice(0, index + 1))}>{part}</button>)}
        </nav>
        {folders.subtree.length > 0 && <div className="offline-folder-nav">
          <button onClick={() => playFolder(false)}><Play size={16} /> Lire le dossier</button>
          <button onClick={() => playFolder(true)}><Shuffle size={16} /> Mélanger le dossier</button>
        </div>}
        {folders.children.map(([name, count]) => (
          <button type="button" className="offline-folder-row" key={name} onClick={() => setFolder([...folder, name])}>
            <Folder size={18} /> <span>{name}</span> <small>{count} {count === 1 ? 'titre' : 'titres'}</small>
          </button>
        ))}
        {!folders.children.length && !folders.tracks.length && <p>Aucun dossier importé.</p>}
      </section>}
      {(!folder || folders.tracks.length > 0) && <Library key={collection ?? folder?.join('/') ?? 'collection'}
        {...groups} tracks={collection ? collections[collection] : folders.tracks} playlists={state.playlists} favorites={state.favorites}
        showSearch={false} matchesSearch={matchesSearch} smartPlaylists={emptySmartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        views={folder || collection ? emptyViews : views} preservePlaylistOrder preserveTrackOrder={collection !== null} allowReverseOrder
        active={collection === 'favorites' || collection === 'most-played' ? collection : folder || collection ? 'tracks' : view}
        query={query} currentTrackId={currentId ?? null} onActive={setView} onQuery={setQuery}
        onPlay={playTrack} onFavorite={favoriteTrack} onPlayNext={queueNext}
        onAddSelection={queueSelection} onDeleteSelection={deleteSelection} onAddToQueue={queueTrack} />}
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
        <footer className={expanded ? 'offline-player offline-player-expanded' : 'offline-player'}>
          {expanded && current.coverUrl && state.preferences.coverBackdrop && <div className="offline-player-backdrop" aria-hidden="true">
            <img src={current.coverUrl} alt="" draggable={false} />
          </div>}
          {expanded && <div className="offline-player-heading">
            <button type="button" onClick={() => setExpanded(false)} aria-label="Réduire le lecteur"><ChevronDown /></button>
            <span>En cours de lecture</span>
            <button aria-label="Égaliseur" aria-expanded={equalizerOpen} className="offline-open-eq"
              onClick={() => setEqualizerOpen(!equalizerOpen)}><SlidersHorizontal size={20} /></button>
          </div>}
          {expanded && <div className="offline-swipe-surface" onPointerDown={startGesture} onPointerMove={moveGesture}
            onPointerUp={finishGesture} onPointerCancel={resetGesture} onLostPointerCapture={resetGesture}>
            {current.coverUrl
              ? <img className="offline-player-cover" alt="" draggable={false} src={current.coverUrl} />
              : <div className="offline-cover-empty" aria-hidden="true"><AudioLines size={70} strokeWidth={1.2} /></div>}
            <div className="offline-player-title">
              <strong>{current.title}</strong><small>{current.artist}</small>
            </div>
          </div>}
          {!expanded && <div className="offline-now">
            {current.coverUrl && <img alt="" src={current.coverUrl} />}
            <button className="offline-current" onClick={() => setExpanded(true)}>
              <strong>{current.title}</strong><small>{current.artist}</small>
            </button>
            <button aria-label="Précédent" onClick={() => send('previous')}><SkipBack /></button>
            <button aria-label={state.playing ? 'Pause' : 'Lecture'} onClick={toggle}>{state.playing ? <Pause /> : <Play />}</button>
            <button aria-label="Suivant" disabled={!state.canAdvance} onClick={() => send('next')}><SkipForward /></button>
          </div>}
          {expanded && <div className="offline-player-options">
            <button aria-pressed={state.favorites.includes(current.id)} aria-label="Favori"
              onClick={() => send('favorite', { id: current.id, favorite: !state.favorites.includes(current.id) })}><Heart size={20} /></button>
            <button aria-pressed={state.disliked.includes(current.id)} aria-label="Je n’aime pas ce titre"
              onClick={() => send('dislike', { id: current.id, enabled: !state.disliked.includes(current.id) })}><ThumbsDown size={18} /></button>
            <button aria-pressed={state.shuffle} onClick={() => send('shuffle', { enabled: !state.shuffle })}>
              <Shuffle size={18} /> Aléatoire
            </button>
            <select aria-label="Fin de lecture" value={state.repeatMode}
              onChange={event => send('repeat', { mode: event.target.value })}>
              <option value="off">Lecture normale</option>
              <option value="all">Répéter la file</option>
              <option value="one">Répéter le titre</option>
              <option value="stop">Arrêter après ce titre</option>
            </select>
            <select aria-label="Vitesse de lecture" value={state.playbackRate}
              onChange={event => send('rate', { rate: Number(event.target.value) })}>
              {[0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].map(rate => (
                <option key={rate} value={rate}>{rate.toLocaleString('fr-FR')}×</option>
              ))}
            </select>
            <button aria-expanded={showSleepTimer} aria-label="Minuterie d’arrêt"
              onClick={() => setShowSleepTimer(!showSleepTimer)}>
              <Clock size={18} /> {state.sleepDeadline ? formatTime(sleepRemaining) : 'Minuterie'}
            </button>
          </div>}
          {expanded && showSleepTimer && <section className="offline-sleep" aria-label="Arrêt automatique">
            {[5, 15, 30, 45, 60, 90].map(minutes => <button key={minutes}
              onClick={() => { setClock(Date.now()); send('sleepTimer', { minutes }); setShowSleepTimer(false); }}>
              {minutes} min
            </button>)}
            {state.sleepDeadline && <button onClick={() => { send('sleepTimer', { minutes: 0 }); setShowSleepTimer(false); }}>
              Annuler la minuterie
            </button>}
          </section>}
          <div className="offline-progress">
            <span>{formatTime(displayPosition)}</span>
            <div className={expanded && peaks ? 'offline-seek offline-seek-wave' : 'offline-seek'}>
              {expanded && peaks && <div className="offline-waveform" aria-hidden="true">
                {peaks.map((peak, index) => <i key={index}
                  className={(index + 0.5) / peaks.length <= displayPosition / current.duration ? 'played' : undefined}
                  style={{ height: `${Math.max(5, Math.sqrt(peak) * 100)}%` }} />)}
              </div>}
              {expanded && peaks && current.duration > 0 && <div className="offline-wave-marks" aria-hidden="true">
                {state.segmentLoop && <span className="offline-loop-range" style={{
                  left: `${state.segmentLoop.start / current.duration * 100}%`,
                  width: `${(state.segmentLoop.end - state.segmentLoop.start) / current.duration * 100}%`,
                }} />}
                {bookmarks.map(mark => <i key={mark.id} style={{ left: `${mark.seconds / current.duration * 100}%` }} />)}
              </div>}
              <input aria-label="Position de lecture" aria-valuetext={formatTime(displayPosition)} type="range"
                min={0} max={current.duration} step={0.1} value={Math.min(displayPosition, current.duration)}
                onPointerDown={event => {
                  if (!event.isPrimary || event.button !== 0) return;
                  seekPointer.current = event.pointerId;
                  if (expanded && peaks) {
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setSeekPreview({ id: current.id, seconds: pointerPosition(event, current.duration) });
                  }
                }}
                onPointerMove={event => {
                  if (expanded && peaks && seekPointer.current === event.pointerId) {
                    setSeekPreview({ id: current.id, seconds: pointerPosition(event, current.duration) });
                  }
                }}
                onPointerUp={event => {
                  if (seekPointer.current !== event.pointerId) return;
                  seekPointer.current = null;
                  const seconds = expanded && peaks ? pointerPosition(event, current.duration) : Number(event.currentTarget.value);
                  setSeekPreview({ id: current.id, seconds });
                  send('seek', { position: seconds });
                }}
                onPointerCancel={() => { seekPointer.current = null; setSeekPreview(undefined); }}
                onLostPointerCapture={event => {
                  if (seekPointer.current === event.pointerId) { seekPointer.current = null; setSeekPreview(undefined); }
                }}
                onBlur={() => {
                  if (seekPointer.current !== null) { seekPointer.current = null; setSeekPreview(undefined); }
                }}
                onChange={event => {
                  const seconds = Number(event.target.value);
                  setSeekPreview({ id: current.id, seconds });
                  if (seekPointer.current === null) send('seek', { position: seconds });
                }} />
            </div>
            <span>{formatTime(current.duration)}</span>
          </div>
          {expanded && !peaks && <small className="offline-waveform-status" role="status">
            {waveform?.id === current.id ? 'Waveform indisponible pour ce fichier.' : 'Analyse de la waveform…'}
          </small>}
          {expanded && <div className="offline-transport">
            <button aria-label="Précédent" onClick={() => send('previous')}><SkipBack fill="currentColor" /></button>
            <button className="offline-transport-main" aria-label={state.playing ? 'Pause' : 'Lecture'} onClick={toggle}>
              {state.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
            </button>
            <button aria-label="Suivant" disabled={!state.canAdvance} onClick={() => send('next')}><SkipForward fill="currentColor" /></button>
          </div>}
          {expanded && equalizerOpen && <EqualizerPanel key={JSON.stringify(state.equalizer)} settings={state.equalizer}
            onApply={value => send('equalizer', value)} />}
          {expanded && <details className="offline-bookmarks">
            <summary>Signets et boucle A–B {state.segmentLoop ? '· active' : ''}</summary>
            <div className="offline-settings-actions">
              <button onClick={() => send('bookmark', { seconds: displayPosition })}>Ajouter un signet</button>
              <button onClick={() => setLoopStart({ trackId: current.id, seconds: displayPosition })}>
                {start === undefined ? 'Placer A' : `A · ${formatTime(start)}`}
              </button>
              <button disabled={start === undefined || displayPosition - start < 1} onClick={() => {
                if (start !== undefined) send('segmentLoop', { start, end: displayPosition });
              }}>Placer B et boucler</button>
              {state.segmentLoop && <button onClick={() => { send('clearLoop'); setLoopStart(undefined); }}>Arrêter la boucle</button>}
            </div>
            {bookmarks.length > 0 && <ul>{bookmarks.map(mark => (
              <li key={mark.id}>
                <button onClick={() => send('seek', { position: mark.seconds })}>{formatTime(mark.seconds)}</button>
                <button aria-label={`Supprimer le signet à ${formatTime(mark.seconds)}`}
                  onClick={() => send('removeBookmark', { id: mark.id })}><X size={16} /></button>
              </li>
            ))}</ul>}
          </details>}
          {expanded && <details open={lyricsOpen} onToggle={event => setLyricsOpen(event.currentTarget.open)}>
            <summary>Paroles</summary>
            <div className="offline-lyrics">
              {lyrics[current.id] === undefined ? 'Lecture des paroles…'
                : lyrics[current.id] ?? 'Aucune parole intégrée à ce fichier.'}
            </div>
          </details>}
          {expanded && <details key={current.id} className="offline-track-info">
            <summary>Informations et playlists</summary>
            <button type="button" className="offline-change-cover" onClick={() => send('changeCover', { id: current.id })}>
              Choisir une pochette
            </button>
            <dl>
              <dt>Artiste</dt><dd>{current.artist}</dd>
              <dt>Album</dt><dd>{current.album}</dd>
              <dt>Genre</dt><dd>{current.genre.join(', ') || 'Non renseigné'}</dd>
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
            <form className="offline-playlist" onSubmit={event => {
              event.preventDefault();
              if (!targetPlaylist && !newPlaylist.trim()) return;
              send('addToPlaylist', { id: current.id, playlistId: targetPlaylist, name: newPlaylist.trim() });
              setNewPlaylist('');
            }}>
              <select aria-label="Playlist" value={targetPlaylist} onChange={event => setTargetPlaylist(event.target.value)}>
                <option value="">Nouvelle playlist</option>
                {state.playlists.map(playlist => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
              </select>
              {!targetPlaylist && <input aria-label="Nom de la nouvelle playlist" placeholder="Nom"
                maxLength={100} value={newPlaylist} onChange={event => setNewPlaylist(event.target.value)} />}
              <button type="submit" disabled={!targetPlaylist && !newPlaylist.trim()}>Ajouter</button>
            </form>
          </details>}
          {expanded && nextTracks.length > 0 && <details open={queueOpen} onToggle={event => setQueueOpen(event.currentTarget.open)}>
            <summary>À suivre ({nextTracks.length})</summary>
            {queueOpen && <ol>{nextTracks.map((id, index) => {
              const queueIndex = state.index + 1 + index;
              const title = tracksById.get(id)?.title;
              return <li className="offline-queue-row" key={queueIndex}>
                <button onClick={() => send('jump', { index: queueIndex })}>{title}</button>
                {expanded && <div>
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
        </footer>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Wave />);
