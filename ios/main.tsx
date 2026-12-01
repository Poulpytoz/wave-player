import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, Download, Folder, Heart, Pause, Play, Search, Shuffle, SkipBack, SkipForward, X } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, ListeningTrackStats, Playlist, Track } from '../src/types/music';
import '../src/styles.css';
import './mobile.css';

type Snapshot = {
  tracks: Track[];
  favorites: string[];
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
  importing: boolean;
  message: string;
};

declare global {
  interface Window {
    waveState: (state: Snapshot) => void;
    waveProgress: (seconds: number) => void;
    wavePeaks: (result: { id: string; peaks?: number[] }) => void;
    webkit?: { messageHandlers: { wave: { postMessage: (message: object) => void } } };
  }
}

const views = ['tracks', 'favorites', 'most-played', 'artists', 'albums', 'playlists', 'smart'] as const;
const coverSource = (url: string) => url;
const send = (action: string, data = {}) => window.webkit?.messageHandlers.wave.postMessage({ action, ...data });

function trackFolder(track: Track) {
  const parents = track.relPath.split('/').slice(0, -1);
  return parents.length ? parents : [track.libraryFolderName || 'Imports'];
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [folder, setFolder] = useState<string[] | null>(null);
  const [waveform, setWaveform] = useState<{ id: string; peaks?: number[] }>();
  const [view, setView] = useState<LibraryView>('tracks');
  const [playlistName, setPlaylistName] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [targetPlaylist, setTargetPlaylist] = useState('');
  const [newPlaylist, setNewPlaylist] = useState('');
  const currentId = state?.queue[state.index];
  const searching = query.trim().length > 0;
  const folders = useMemo(() => {
    const children = new Map<string, number>();
    const tracks: Track[] = [];
    for (const track of state?.tracks ?? []) {
      if (!folder) { tracks.push(track); continue; }
      const path = trackFolder(track);
      if (!folder.every((part, index) => part === path[index])) continue;
      const child = path[folder.length];
      if (child) children.set(child, (children.get(child) ?? 0) + 1);
      if (!child || searching) tracks.push(track);
    }
    return { tracks, children: [...children].sort(([a], [b]) => a.localeCompare(b, 'fr')) };
  }, [state?.tracks, folder, searching]);
  const groups = useMemo(() => groupTracks(folders.tracks), [folders.tracks]);
  const smartPlaylists = useMemo(() => {
    if (!state) return [];
    const recentlyPlayed = Object.values(state.listening).filter(stat => stat.playCount > 0)
      .sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt)).map(stat => stat.trackId);
    const recentlyAdded = [...state.tracks].sort((a, b) => b.addedAt.localeCompare(a.addedAt)).map(track => track.id);
    return [
      { id: 'recently-played', name: 'Écoutés récemment', description: 'Par dernière écoute', trackIds: recentlyPlayed },
      { id: 'recently-added', name: 'Ajoutés récemment', description: 'Par date d’import', trackIds: recentlyAdded },
    ];
  }, [state?.tracks, state?.listening]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(next);
      setPosition(next.position);
    };
    window.waveProgress = setPosition;
    window.wavePeaks = setWaveform;
    send('ready');
    const refresh = () => { if (!document.hidden) send('ready'); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  useEffect(() => {
    if (expanded && currentId) send('waveform', { id: currentId });
  }, [currentId, expanded]);

  if (!state) return <p role="status">{window.webkit ? 'Chargement de la bibliothèque…' : 'Ouvrez Wave Player sur iPhone.'}</p>;
  const current = state.tracks.find(track => track.id === currentId);
  const nextTracks = state.queue.slice(state.index + 1);
  const toggle = () => send(state.playing ? 'pause' : 'resume');
  const peaks = waveform?.id === currentId ? waveform?.peaks : undefined;
  const saveSearch = (value: string) => {
    if (value.trim()) send('saveSearch', { query: value });
    setHistoryOpen(false);
  };

  return (
    <main className="offline-wave">
      <header className="offline-header">
        <h1>Wave Player</h1>
        <button disabled={state.importing} onClick={() => send('import')}><Download size={18} /> Importer depuis Fichiers</button>
        <button disabled={state.importing} onClick={() => send('importFolder')}><Folder size={18} /> Importer un dossier</button>
      </header>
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
        <button type="submit">Rechercher</button>
      </form>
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
        <button type="button" aria-pressed={!folder} onClick={() => setFolder(null)}>Collection</button>
        <button type="button" aria-pressed={folder !== null} onClick={() => setFolder([])}>Dossiers</button>
      </nav>
      {folder && <section className="offline-folders" aria-label="Arborescence des dossiers">
        <nav className="offline-folder-nav" aria-label="Chemin du dossier">
          <button type="button" onClick={() => setFolder([])}>Tous les dossiers</button>
          {folder.map((part, index) => <button key={index} type="button"
            aria-current={index === folder.length - 1 ? 'location' : undefined}
            onClick={() => setFolder(folder.slice(0, index + 1))}>{part}</button>)}
        </nav>
        {folders.children.map(([name, count]) => (
          <button type="button" className="offline-folder-row" key={name} onClick={() => setFolder([...folder, name])}>
            <Folder size={18} /> <span>{name}</span> <small>{count} {count === 1 ? 'titre' : 'titres'}</small>
          </button>
        ))}
        {!folders.children.length && !folders.tracks.length && <p>Aucun dossier importé.</p>}
      </section>}
      {(!folder || folders.tracks.length > 0) && <Library {...groups} tracks={folders.tracks} playlists={state.playlists} favorites={state.favorites}
        showSearch={false} smartPlaylists={smartPlaylists} listeningStats={state.listening} coverSource={coverSource}
        views={folder ? ['tracks'] : views} preservePlaylistOrder
        active={folder ? 'tracks' : view} query={query} currentTrackId={currentId ?? null} onActive={setView} onQuery={setQuery}
        onPlay={(track, queue) => { saveSearch(query); send('play', { id: track.id, queue }); setExpanded(true); }}
        onFavorite={(track, favorite) => send('favorite', { id: track.id, favorite })}
        onPlayNext={(track) => send('enqueue', { id: track.id, next: true })}
        onAddToQueue={(track) => send('enqueue', { id: track.id })} />}
      {!folder && view === 'playlists' && state.queue.length > 0 && (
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
          {expanded && <div className="offline-player-heading">
            <button type="button" onClick={() => setExpanded(false)} aria-label="Réduire le lecteur"><ChevronDown /></button>
            <span>En cours de lecture</span>
          </div>}
          {expanded && current.coverUrl && <img className="offline-player-cover" alt="" src={current.coverUrl} />}
          <div className="offline-now">
            {!expanded && current.coverUrl && <img alt="" src={current.coverUrl} />}
            <button className="offline-current" onClick={() => setExpanded(!expanded)}>
              <strong>{current.title}</strong><small>{current.artist}</small>
            </button>
            <button aria-label="Précédent" onClick={() => send('previous')}><SkipBack /></button>
            <button aria-label={state.playing ? 'Pause' : 'Lecture'} onClick={toggle}>{state.playing ? <Pause /> : <Play />}</button>
            <button aria-label="Suivant" disabled={!state.canAdvance} onClick={() => send('next')}><SkipForward /></button>
          </div>
          {expanded && <div className="offline-player-options">
            <button aria-pressed={state.favorites.includes(current.id)} aria-label="Favori"
              onClick={() => send('favorite', { id: current.id, favorite: !state.favorites.includes(current.id) })}><Heart size={20} /></button>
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
          </div>}
          <div className="offline-progress">
            <span>{formatTime(position)}</span>
            <div className={expanded && peaks ? 'offline-seek offline-seek-wave' : 'offline-seek'}>
              {expanded && peaks && <div className="offline-waveform" aria-hidden="true">
                {peaks.map((peak, index) => <i key={index}
                  className={index / peaks.length < position / current.duration ? 'played' : undefined}
                  style={{ height: `${Math.max(3, peak * 100)}%` }} />)}
              </div>}
              <input aria-label="Position de lecture" aria-valuetext={formatTime(position)} type="range"
                min={0} max={current.duration} step={0.1} value={Math.min(position, current.duration)}
                onChange={event => send('seek', { position: Number(event.target.value) })} />
            </div>
            <span>{formatTime(current.duration)}</span>
          </div>
          {expanded && <details key={current.id} className="offline-track-info">
            <summary>Informations et playlists</summary>
            <dl>
              <dt>Artiste</dt><dd>{current.artist}</dd>
              <dt>Album</dt><dd>{current.album}</dd>
              <dt>Genre</dt><dd>{current.genre.join(', ') || 'Non renseigné'}</dd>
              <dt>Fichier</dt><dd>{current.relPath}</dd>
            </dl>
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
          {nextTracks.length > 0 && <details><summary>À suivre ({nextTracks.length})</summary>
            <ol>{nextTracks.map((id, index) => <li key={index}><button onClick={() => send('jump', { index: state.index + 1 + index })}>
              {state.tracks.find(track => track.id === id)?.title}
            </button></li>)}</ol>
          </details>}
        </footer>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Wave />);
