import { ArrowRightToLine, FolderTree, Heart, ListMusic, Search, Sparkles } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { Album, Artist, ListeningTrackStats, Playlist, SmartPlaylist, Track } from '../types/music';
import { formatTime } from '../lib/format';
import { sortTracks, type SortKey } from '../lib/sortTracks';
import { TRACK_ROW_HEIGHT, virtualRange } from '../lib/virtualRange';
import { albumIdentity, filterAlbums, indexAlbums } from '../lib/albumIndex';

export type LibraryView = 'tracks' | 'artists' | 'albums' | 'playlists' | 'favorites' | 'smart' | 'most-played';

type OpenCollection = {
  id: string;
  name: string;
  description?: string;
  trackIds: string[];
  albumIds?: string[];
};

interface Props {
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
  playlists: Playlist[];
  smartPlaylists: SmartPlaylist[];
  favorites: string[];
  listeningStats: Record<string, ListeningTrackStats>;
  active: LibraryView;
  query: string;
  currentTrackId: string | null;
  onQuery: (value: string) => void;
  onActive: (value: LibraryView) => void;
  onPlay: (track: Track, queue: string[]) => void;
  onFavorite: (track: Track, favorite: boolean) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  coverSource?: (url: string) => string;
  views?: readonly LibraryView[];
  showSearch?: boolean;
  showFilters?: boolean;
  showFolderFilter?: boolean;
  showTrackTools?: boolean;
  showEmptyState?: boolean;
  preserveTrackOrder?: boolean;
  allowReverseOrder?: boolean;
  onAddSelection?: (ids: string[]) => void;
  onPlaylistSelection?: (ids: string[]) => void;
  favoriteOnly?: boolean;
  onDeleteSelection?: (ids: string[]) => void;
  matchesSearch?: (track: Track, query: string) => boolean;
  preservePlaylistOrder?: boolean;
  revealToken?: number;
  onRevealMissing?: (trackId: string) => void;
}

const webViews = ['tracks', 'favorites', 'most-played', 'artists', 'albums', 'playlists', 'smart'] as const;

const SORT_LABELS: Record<SortKey, string> = {
  library: 'Bibliotheque',
  title: 'Titre',
  artist: 'Artiste',
  album: 'Album',
  recent: 'Ajout récent',
  duration: 'Duree',
  plays: 'Ecoutes'
};

export const Library = memo(function Library({
  tracks,
  artists,
  albums,
  playlists,
  smartPlaylists,
  favorites,
  listeningStats,
  active,
  query,
  currentTrackId,
  onQuery,
  onActive,
  onPlay,
  onFavorite,
  onPlayNext,
  onAddToQueue,
  coverSource = (url) => url,
  showSearch = true,
  showFilters = true,
  showFolderFilter = true,
  showTrackTools = true,
  showEmptyState = true,
  preserveTrackOrder = false,
  allowReverseOrder = false,
  onAddSelection,
  onPlaylistSelection,
  favoriteOnly = false,
  onDeleteSelection,
  matchesSearch,
  views = webViews,
  preservePlaylistOrder = false,
  revealToken = 0,
  onRevealMissing
}: Props) {
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const tracksById = useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]);
  const albumsById = useMemo(() => new Map(albums.map((album) => [album.id, album])), [albums]);
  const albumsByIdentity = useMemo(() => indexAlbums(albums), [albums]);
  const [openCollection, setOpenCollection] = useState<OpenCollection | null>(null);
  const [folderFilter, setFolderFilter] = useState('all');
  const [genreFilter, setGenreFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('recent');
  const [reverseOrder, setReverseOrder] = useState(false);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const activeGenreFilter = active === 'tracks' ? 'all' : genreFilter;
  const trackListRef = useRef<HTMLDivElement | null>(null);
  const [mountedRange, setMountedRange] = useState({ start: 0, end: 40 });

  const folderOptions = useMemo(() => {
    const map = new Map<string, string>();
    tracks.forEach((track) => {
      map.set(track.libraryFolderId, track.libraryFolderName);
    });
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [tracks]);

  const genreOptions = useMemo(() => {
    const genres = new Set<string>();
    tracks.forEach((track) => {
      track.genre.forEach((item) => {
        if (item.trim()) genres.add(item.trim());
      });
    });
    return [...genres].sort((a, b) => a.localeCompare(b));
  }, [tracks]);

  const filteredTracks = useMemo(() => {
    const lowered = query.trim().toLocaleLowerCase();
    return tracks.filter((track) => {
      if (folderFilter !== 'all' && track.libraryFolderId !== folderFilter) return false;
      if (activeGenreFilter !== 'all' && !track.genre.includes(activeGenreFilter)) return false;
      if (!lowered) return true;
      if (matchesSearch) return matchesSearch(track, query);
      return [track.title, track.artist, track.album, track.albumArtist, track.genre.join(' '), track.relPath]
        .join(' ')
        .toLocaleLowerCase()
        .includes(lowered);
    });
  }, [activeGenreFilter, folderFilter, query, tracks, matchesSearch]);

  const sortedTracks = useMemo(
    () => preserveTrackOrder ? filteredTracks : sortTracks(filteredTracks, sortKey, listeningStats),
    [filteredTracks, listeningStats, sortKey, preserveTrackOrder]
  );

  const filteredTrackIds = useMemo(() => new Set(filteredTracks.map((track) => track.id)), [filteredTracks]);

  const visibleArtists = useMemo(() => {
    const counts = new Map<string, { trackCount: number; albumIds: Set<string> }>();
    filteredTracks.forEach((track) => {
      const current = counts.get(track.artist) ?? { trackCount: 0, albumIds: new Set<string>() };
      current.trackCount += 1;
      const albumId = albumsByIdentity.get(albumIdentity(track.albumArtist, track.album))?.id;
      if (albumId) current.albumIds.add(albumId);
      counts.set(track.artist, current);
    });
    return artists
      .filter((artist) => counts.has(artist.name))
      .map((artist) => ({
        ...artist,
        trackCount: counts.get(artist.name)?.trackCount ?? artist.trackCount,
        albumCount: counts.get(artist.name)?.albumIds.size ?? artist.albumCount
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [albumsByIdentity, artists, filteredTracks]);

  const visibleAlbums = useMemo(
    () => filterAlbums(albums, filteredTracks),
    [albums, filteredTracks]
  );

  const orderedTracks = useMemo(() => {
    if (active === 'most-played') {
      return sortTracks(filteredTracks.filter(track => (listeningStats[track.id]?.playCount ?? 0) > 0), 'plays', listeningStats);
    }
    if (openCollection) {
      return sortTracks(
        openCollection.trackIds.map((id) => tracksById.get(id)).filter((track): track is Track => Boolean(track)),
        sortKey,
        listeningStats
      );
    }
    if (active === 'favorites') {
      return sortedTracks.filter((track) => favoriteSet.has(track.id));
    }
    return sortedTracks;
  }, [active, favoriteSet, filteredTracks, listeningStats, openCollection, sortKey, sortedTracks, tracksById]);
  const visibleTracks = useMemo(() => allowReverseOrder && reverseOrder ? [...orderedTracks].reverse() : orderedTracks,
    [orderedTracks, allowReverseOrder, reverseOrder]);
  const selectedIds = useMemo(() => selection
    ? [...new Set(visibleTracks.filter(track => selection.has(track.id)).map(track => track.id))] : [],
  [visibleTracks, selection]);
  const virtual = visibleTracks.length > 200;
  useLayoutEffect(() => {
    if (!virtual) return;
    const list = trackListRef.current;
    if (!list) return;
    const container = list.closest('.offline-search-page');
    const target = container ?? window;
    let frame = 0;
    const update = () => {
      const rect = list.getBoundingClientRect();
      const viewport = container?.getBoundingClientRect();
      const next = virtualRange(visibleTracks.length,
        (viewport?.top ?? 0) - rect.top, (viewport?.bottom ?? window.innerHeight) - rect.top);
      setMountedRange(previous => previous.start === next.start && previous.end === next.end ? previous : next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    update();
    target.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(list);
    return () => {
      target.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [virtual, visibleTracks.length, active, openCollection]);

  useLayoutEffect(() => {
    if (!revealToken || !currentTrackId) return;
    const index = visibleTracks.findIndex(track => track.id === currentTrackId);
    const list = trackListRef.current;
    if (index < 0 || !list) {
      onRevealMissing?.(currentTrackId);
      return;
    }
    const container = list.closest<HTMLElement>('.offline-search-page');
    const viewportTop = container?.getBoundingClientRect().top ?? 0;
    const viewportHeight = container?.clientHeight ?? window.innerHeight;
    const listTop = list.getBoundingClientRect().top;
    const row = virtual ? null : list.querySelector<HTMLElement>('.track-row.current');
    const rowTop = row ? row.getBoundingClientRect().top - listTop : index * TRACK_ROW_HEIGHT;
    const rowHeight = row?.getBoundingClientRect().height ?? TRACK_ROW_HEIGHT;
    const scrollTop = container?.scrollTop ?? window.scrollY;
    const top = scrollTop + listTop - viewportTop + rowTop - (viewportHeight - rowHeight) / 2;
    if (container) container.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    else window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
  }, [revealToken, currentTrackId, virtual, visibleTracks, onRevealMissing]);

  const collectionAlbums = useMemo(() => {
    if (!openCollection?.albumIds?.length) return [];
    return openCollection.albumIds.map((id) => albumsById.get(id)).filter((album): album is Album => Boolean(album));
  }, [albumsById, openCollection]);

  const trackTouch = useRef<{ id: string; pointer: number; x: number; y: number } | null>(null);
  const lastTouchPlay = useRef<{ id: string; at: number } | null>(null);
  const playVisibleTrack = (track: Track) => {
    if (selection && !favoriteOnly) {
      const next = new Set(selection);
      if (next.has(track.id)) next.delete(track.id);
      else next.add(track.id);
      setSelection(next);
      return;
    }
    onPlay(track, visibleTracks.map((item) => item.id));
  };
  const playAfterTouch = (event: PointerEvent<HTMLButtonElement>, track: Track) => {
    const start = trackTouch.current;
    trackTouch.current = null;
    if (!favoriteOnly || start?.pointer !== event.pointerId || start.id !== track.id ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) return;
    lastTouchPlay.current = { id: track.id, at: performance.now() };
    playVisibleTrack(track);
  };

  const openPlaylist = (collection: OpenCollection) => {
    if (preservePlaylistOrder && active === 'playlists') setSortKey('library');
    setOpenCollection(collection);
  };

  const openArtist = (artist: Artist) => {
    const artistTracks = sortedTracks.filter((track) => track.artist === artist.name || track.albumArtist === artist.name);
    const albumIds = [...new Set(
      artistTracks
        .map((track) => albumsByIdentity.get(albumIdentity(track.albumArtist, track.album))?.id)
        .filter((id): id is string => Boolean(id))
    )];
    openPlaylist({
      id: artist.id,
      name: artist.name,
      description: `${artistTracks.length} titres • ${albumIds.length} albums`,
      trackIds: artistTracks.map((track) => track.id),
      albumIds
    });
  };

  const openAlbum = (album: Album) => {
    const albumTracks = sortedTracks.filter((track) => track.album === album.title && track.albumArtist === album.artist);
    openPlaylist({
      id: album.id,
      name: album.title,
      description: `${album.artist} • ${albumTracks.length} titres`,
      trackIds: albumTracks.map((track) => track.id)
    });
  };

  useEffect(() => {
    setOpenCollection(null);
    setSelection(null);
  }, [active]);

  useEffect(() => {
    setOpenCollection(null);
    setSelection(null);
  }, [folderFilter, genreFilter, query]);

  useEffect(() => {
    trackListRef.current?.scrollTo({ top: 0 });
  }, [active, openCollection, folderFilter, genreFilter, query, sortKey]);

  return (
    <section className="library">
      {showSearch && <div className="search-box">
        <Search size={18} />
        <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Rechercher titre, artiste, album..." />
      </div>}

      {views.length > 0 && <div className="tabs" role="tablist">
        {views.map((tab) => (
          <button key={tab} className={active === tab ? 'selected' : ''} onClick={() => onActive(tab)}>
            {tab === 'tracks' ? 'Titres' : tab === 'most-played' ? 'Les plus écoutés' : tab === 'artists' ? 'Artistes' : tab === 'albums' ? 'Albums' : tab === 'playlists' ? 'Playlists' : tab === 'smart' ? 'Mix' : 'Favoris'}
          </button>
        ))}
      </div>}

      {showFilters && <div className={active === 'tracks' ? 'library-filters titles-filters' : 'library-filters'}>
        {showFolderFilter && <label>
          <span>Dossier</span>
          <select value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
            <option value="all">Tous</option>
            {folderOptions.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </label>}
        {active !== 'tracks' && (
          <label>
            <span>Genre</span>
            <select value={genreFilter} onChange={(event) => setGenreFilter(event.target.value)}>
              <option value="all">Tous</option>
              {genreOptions.map((genre) => <option key={genre} value={genre}>{genre}</option>)}
            </select>
          </label>
        )}
        {!preserveTrackOrder && <label>
          <span>Tri</span>
          <select value={active === 'most-played' ? 'plays' : sortKey} disabled={active === 'most-played'} onChange={(event) => setSortKey(event.target.value as SortKey)}>
            {Object.entries(SORT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>}
      </div>}

      {openCollection && (
        <div className="section-heading">
          <div>
            <strong>{openCollection.name}</strong>
            <span>{openCollection.description ?? `${visibleTracks.length} titres`}</span>
          </div>
          <button onClick={() => setOpenCollection(null)}>Retour</button>
        </div>
      )}

      {collectionAlbums.length > 0 && (
        <div className="collection-subgrid">
          {collectionAlbums.map((album) => (
            <button key={album.id} className="mini-collection-card" onClick={() => openAlbum(album)}>
              <strong>{album.title}</strong>
              <span>{album.trackCount} titres</span>
            </button>
          ))}
        </div>
      )}

      {active === 'most-played' && !visibleTracks.length && <p className="up-next-empty">Aucune écoute enregistrée pour cette sélection. Le classement apparaîtra après vos premières écoutes.</p>}
      {(active === 'tracks' || active === 'favorites' || active === 'most-played' || openCollection) && (
        <>
        {visibleTracks.length > 0 && (showTrackTools || selection) && (allowReverseOrder || onAddSelection) && <div className="library-track-tools">
          {allowReverseOrder && <button type="button" aria-pressed={reverseOrder} onClick={() => setReverseOrder(!reverseOrder)}>
            Inverser le tri
          </button>}
          {onAddSelection && (selection ? <>
            <button type="button" onClick={() => setSelection(new Set(visibleTracks.map(track => track.id)))}>Tout sélectionner</button>
            <button type="button" onClick={() => setSelection(null)}>Annuler</button>
            <button type="button" disabled={!selectedIds.length} onClick={() => {
              onAddSelection(selectedIds);
              setSelection(null);
            }}>Ajouter à la file ({selectedIds.length})</button>
            {onPlaylistSelection && <button type="button" disabled={!selectedIds.length}
              onClick={() => onPlaylistSelection(selectedIds)}>Ajouter à une playlist ({selectedIds.length})</button>}
            {onDeleteSelection && <button type="button" disabled={!selectedIds.length}
              onClick={() => onDeleteSelection(selectedIds)}>Supprimer ({selectedIds.length})</button>}
          </> : <button type="button" onClick={() => setSelection(new Set())}>Sélectionner</button>)}
        </div>}
        <div ref={trackListRef} className={virtual ? 'track-list virtual' : visibleTracks.length > 80 ? 'track-list scrollable' : 'track-list'}
          style={virtual ? { height: visibleTracks.length * TRACK_ROW_HEIGHT } : undefined}>
          {(virtual ? visibleTracks.slice(mountedRange.start, mountedRange.end) : visibleTracks).map((track, localIndex) => {
            const index = virtual ? mountedRange.start + localIndex : localIndex;
            return (
            <article
              className={track.id === currentTrackId ? 'track-row current' : 'track-row'}
              key={track.id}
              style={virtual ? { transform: `translateY(${index * TRACK_ROW_HEIGHT}px)` } : undefined}
            >
              <button type="button" className="row-main" aria-pressed={selection && !favoriteOnly ? selection.has(track.id) : undefined}
                onPointerDown={favoriteOnly ? event => {
                  if (event.pointerType === 'touch' && event.isPrimary) {
                    trackTouch.current = { id: track.id, pointer: event.pointerId, x: event.clientX, y: event.clientY };
                  }
                } : undefined}
                onPointerCancel={favoriteOnly ? () => { trackTouch.current = null; } : undefined}
                onPointerUp={favoriteOnly ? event => playAfterTouch(event, track) : undefined}
                onClick={event => {
                  const touch = lastTouchPlay.current;
                  if (event.detail > 0 && touch?.id === track.id && performance.now() - touch.at < 450) return;
                  playVisibleTrack(track);
                }}>
                <span className="track-index">{String(index + 1).padStart(2, '0')}</span>
                <span className="thumb">
                  {track.coverUrl ? <img src={coverSource(track.coverUrl)} alt="" loading="lazy" decoding="async" /> : <ListMusic size={18} />}
                </span>
                <span className="track-copy">
                  <strong>{track.title}</strong>
                  <small>{track.artist}</small>
                  {track.unavailable && <small>Fichier indisponible</small>}
                  {active === 'most-played' && <small className="listening-count">{listeningStats[track.id]?.playCount ?? 0} écoute{(listeningStats[track.id]?.playCount ?? 0) > 1 ? 's' : ''}</small>}
                </span>
              </button>
              <span className="duration">{formatTime(track.duration)}</span>
              {selection ? favoriteOnly ? <button className="library-track-selection"
                aria-label={`Sélectionner ${track.title}`} aria-pressed={selection.has(track.id)}
                onClick={() => {
                  const next = new Set(selection);
                  if (next.has(track.id)) next.delete(track.id);
                  else next.add(track.id);
                  setSelection(next);
                }}>{selection.has(track.id) ? '✓' : '○'}</button>
                : <span className="library-track-selection" aria-hidden="true">{selection.has(track.id) ? '✓' : '○'}</span> : <div className="track-actions">
                {!favoriteOnly && <>
                <button className="queue-action" onClick={() => onPlayNext(track)} aria-label="Lire ensuite" title="Lire ensuite">
                  <ArrowRightToLine size={16} />
                </button>
                <button className="queue-action" onClick={() => onAddToQueue(track)} aria-label="Ajouter a la suite" title="Ajouter a la suite">
                  <ListMusic size={16} />
                </button>
                </>}
                <button className={favoriteSet.has(track.id) ? 'heart active' : 'heart'} onClick={() => onFavorite(track, !favoriteSet.has(track.id))} aria-label="Favori">
                  <Heart size={18} fill={favoriteSet.has(track.id) ? 'currentColor' : 'none'} />
                </button>
              </div>}
            </article>
          ); })}
        </div>
        </>
      )}

      {active === 'artists' && (
        <div className="grid-list">
          {visibleArtists.map((artist) => (
            <button key={artist.id} className="playlist-card collection-card" onClick={() => openArtist(artist)}>
              <strong>{artist.name}</strong>
              <span>{artist.albumCount} albums • {artist.trackCount} titres</span>
            </button>
          ))}
        </div>
      )}

      {active === 'albums' && (
        <div className="grid-list">
          {visibleAlbums.map((album) => (
            <button key={album.id} className="playlist-card collection-card" onClick={() => openAlbum(album)}>
              <strong>{album.title}</strong>
              <span>{album.artist} • {album.trackCount} titres</span>
            </button>
          ))}
        </div>
      )}

      {active === 'playlists' && (
        <div className="grid-list">
          {playlists.map((playlist) => (
            <button className="playlist-card" key={playlist.id} onClick={() => openPlaylist({ id: playlist.id, name: playlist.name, trackIds: playlist.trackIds.filter((id) => filteredTrackIds.has(id)) })}>
              <strong>{playlist.name}</strong>
              <span>{playlist.trackIds.filter((id) => filteredTrackIds.has(id)).length} titres</span>
            </button>
          ))}
          {!playlists.length && <article><strong>Aucune playlist</strong></article>}
        </div>
      )}

      {active === 'smart' && (
        <div className="grid-list smart-grid">
          {smartPlaylists.map((playlist) => {
            const filteredIds = playlist.trackIds.filter((id) => filteredTrackIds.has(id));
            return (
              <button
                className="playlist-card"
                key={playlist.id}
                onClick={() => openPlaylist({
                  id: playlist.id,
                  name: playlist.name,
                  description: playlist.description,
                  trackIds: filteredIds
                })}
              >
                <Sparkles size={20} />
                <strong>{playlist.name}</strong>
                <span>{playlist.description}</span>
                <em>{filteredIds.length} titres</em>
              </button>
            );
          })}
          <article>
            <strong>Statistiques</strong>
            <span>{Object.keys(listeningStats).length} titres deja suivis.</span>
          </article>
        </div>
      )}

      {showEmptyState && active !== 'playlists' && active !== 'smart' && !visibleTracks.length && !(active === 'artists' && visibleArtists.length) && !(active === 'albums' && visibleAlbums.length) && (
        <div className="empty-state">
          <FolderTree size={18} />
          <span>Aucun resultat avec ces filtres.</span>
        </div>
      )}

      {active === 'favorites' && !visibleTracks.length && (
        <div className="empty-state">
          <Heart size={18} />
          <span>Aucun favori pour l'instant.</span>
        </div>
      )}
    </section>
  );
});
