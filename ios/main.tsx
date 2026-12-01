import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Download, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { Library, type LibraryView } from '../src/components/Library';
import { formatTime } from '../src/lib/format';
import type { Album, Artist, Playlist, Track } from '../src/types/music';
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
  importing: boolean;
  message: string;
};

declare global {
  interface Window {
    waveState: (state: Snapshot) => void;
    waveProgress: (seconds: number) => void;
    webkit?: { messageHandlers: { wave: { postMessage: (message: object) => void } } };
  }
}

const views = ['tracks', 'favorites', 'artists', 'albums', 'playlists'] as const;
const coverSource = (url: string) => url;
const send = (action: string, data = {}) => window.webkit?.messageHandlers.wave.postMessage({ action, ...data });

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
  const [view, setView] = useState<LibraryView>('tracks');
  const [playlistName, setPlaylistName] = useState('');
  const groups = useMemo(() => groupTracks(state?.tracks ?? []), [state?.tracks]);

  useEffect(() => {
    window.waveState = (next) => {
      setState(next);
      setPosition(next.position);
    };
    window.waveProgress = setPosition;
    send('ready');
    const refresh = () => { if (!document.hidden) send('ready'); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  if (!state) return <p role="status">{window.webkit ? 'Chargement de la bibliothèque…' : 'Ouvrez Wave Player sur iPhone.'}</p>;
  const currentId = state.queue[state.index];
  const current = state.tracks.find(track => track.id === currentId);
  const nextTracks = state.queue.slice(state.index + 1);
  const toggle = () => send(state.playing ? 'pause' : 'resume');

  return (
    <main className="offline-wave">
      <header className="offline-header">
        <h1>Wave Player</h1>
        <button disabled={state.importing} onClick={() => send('import')}><Download size={18} /> Importer depuis Fichiers</button>
      </header>
      <p role="status">{state.message || (state.tracks.length ? '' : 'Importez vos morceaux pour les écouter hors ligne.')}</p>
      <Library {...groups} tracks={state.tracks} playlists={state.playlists} favorites={state.favorites}
        smartPlaylists={[]} listeningStats={{}} coverSource={coverSource} views={views} preservePlaylistOrder
        active={view} query={query} currentTrackId={currentId ?? null} onActive={setView} onQuery={setQuery}
        onPlay={(track, queue) => send('play', { id: track.id, queue })}
        onFavorite={(track, favorite) => send('favorite', { id: track.id, favorite })}
        onPlayNext={(track) => send('enqueue', { id: track.id, next: true })}
        onAddToQueue={(track) => send('enqueue', { id: track.id })} />
      {view === 'playlists' && state.queue.length > 0 && (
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
        <footer className="offline-player">
          <div className="offline-now">
            {current.coverUrl && <img alt="" src={current.coverUrl} />}
            <div><strong>{current.title}</strong><small>{current.artist}</small></div>
            <button aria-label="Précédent" onClick={() => send('previous')}><SkipBack /></button>
            <button aria-label={state.playing ? 'Pause' : 'Lecture'} onClick={toggle}>{state.playing ? <Pause /> : <Play />}</button>
            <button aria-label="Suivant" disabled={!nextTracks.length} onClick={() => send('next')}><SkipForward /></button>
          </div>
          <div className="offline-progress">
            <span>{formatTime(position)}</span>
            <input aria-label="Position de lecture" type="range" min={0} max={current.duration} step={0.1}
              value={Math.min(position, current.duration)} onChange={(event) => send('seek', { position: Number(event.target.value) })} />
            <span>{formatTime(current.duration)}</span>
          </div>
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
