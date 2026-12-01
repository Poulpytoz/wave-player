import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ListeningTrackStats, RepeatMode, ShuffleMode, Track } from '../types/music';
import { getWaveformBars, recordListening, withAuthUrl } from '../lib/api';
import { ListeningCycle } from '../lib/listening';
import { recordPlaybackEvent } from '../lib/playback-diagnostics';
import { useEqualizer } from './useEqualizer';
import { useLocalStorage } from './useLocalStorage';
import { usePlaybackDiagnostics } from './usePlaybackDiagnostics';

interface PersistedState {
  trackId: string | null;
  time: number;
  volume: number;
  shuffle: boolean;
  shuffleMode?: ShuffleMode;
  repeat: RepeatMode;
  queue?: string[];
  history?: PlaybackHistory;
}

interface PlaybackHistory {
  trackIds: string[];
  index: number;
}

const DEFAULT_COVER = '/icons/icon-512.png';
const HISTORY_LIMIT = 500;
const MEDIA_ACTIONS: MediaSessionAction[] = ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'];

function restoreHistory(history: PlaybackHistory | undefined, trackId: string | null): PlaybackHistory {
  if (trackId && history && Array.isArray(history.trackIds) && Number.isInteger(history.index)
    && history.trackIds[history.index] === trackId && history.trackIds.every(id => typeof id === 'string')) {
    return history;
  }
  return trackId ? { trackIds: [trackId], index: 0 } : { trackIds: [], index: -1 };
}

function isIOSDevice() {
  if (typeof navigator === 'undefined') return false;
  const { userAgent, maxTouchPoints } = navigator;
  return /iPad|iPhone|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1);
}

export function usePlayer(tracks: Track[], listening?: { enabled: boolean; onRecorded: (stats: ListeningTrackStats) => void }) {
  const isIOS = isIOSDevice();
  const listeningOptionsRef = useRef(listening);
  listeningOptionsRef.current = listening;
  const listeningCycleRef = useRef(new ListeningCycle());
  const audioRef = useRef<HTMLAudioElement>(null);
  const [audioVersion, setAudioVersion] = useState(0);
  usePlaybackDiagnostics(audioRef, audioVersion);
  const equalizer = useEqualizer();
  const resumeEqualizer = equalizer.resume;
  const lastNativeTimeRef = useRef(0);
  const mediaCommandsRef = useRef<Partial<Record<MediaSessionAction, MediaSessionActionHandler>>>({});
  const pendingStartRef = useRef<number | null>(null);
  const resumeAfterSeekRef = useRef(false);
  const playRequestRef = useRef<AbortController | null>(null);
  const iosTrackStartRef = useRef<AbortSignal | null>(null);
  const [upcomingIds, setUpcomingIds] = useState<string[]>([]);
  const upcomingIdsRef = useRef<string[]>([]);
  const [persisted, setPersisted] = useLocalStorage<PersistedState>('wave.player', {
    trackId: null,
    time: 0,
    volume: 0.9,
    shuffle: false,
    shuffleMode: 'off',
    repeat: 'off'
  });
  const [queue, setQueue] = useState<string[]>(persisted.queue ?? []);
  const [currentId, setCurrentId] = useState<string | null>(persisted.trackId);
  const [history, setHistory] = useState(() => restoreHistory(persisted.history, persisted.trackId));
  const historyRef = useRef(history);
  const initialPositionRef = useRef(persisted.time);
  const persistedRef = useRef(persisted);
  persistedRef.current = persisted;
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(persisted.time);
  const currentTimeRef = useRef(persisted.time);
  const [duration, setDuration] = useState(0);
  const segmentEndHandledRef = useRef(false);
  const previousShuffleModeRef = useRef<ShuffleMode>(persisted.shuffleMode ?? (persisted.shuffle ? 'tracks' : 'off'));
  const restoredRef = useRef(false);
  const [playbackError, setPlaybackError] = useState('');

  const byId = useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]);
  const upcomingTracks = useMemo(
    () => upcomingIds.map(id => byId.get(id)).filter((track): track is Track => Boolean(track)),
    [byId, upcomingIds]
  );
  const currentTrack = currentId ? byId.get(currentId) ?? null : null;
  const allTrackIds = useMemo(() => tracks.map((track) => track.id), [tracks]);
  const effectiveQueue = useMemo(() => queue.length ? queue : allTrackIds, [allTrackIds, queue]);
  const playableQueue = useMemo(() => effectiveQueue.filter(id => byId.has(id)), [byId, effectiveQueue]);
  const segmentStart = currentTrack?.markers?.start ?? 0;
  const segmentEnd = currentTrack?.markers?.end;
  const shuffleMode: ShuffleMode = persisted.shuffleMode ?? (persisted.shuffle ? 'tracks' : 'off');
  const repeat = persisted.repeat;

  const sequentialNeighbor = useCallback((id: string, direction: 1 | -1) => {
    const index = playableQueue.indexOf(id);
    if (index === -1) return direction === 1 ? playableQueue[0] : undefined;
    const target = index + direction;
    if (target >= 0 && target < playableQueue.length) return playableQueue[target];
    if (repeat === 'all') return playableQueue[direction === 1 ? 0 : playableQueue.length - 1];
    return undefined;
  }, [playableQueue, repeat]);

  const updateHistory = useCallback((next: PlaybackHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const clearForwardHistory = useCallback((trackId?: string) => {
    const { trackIds, index } = historyRef.current;
    const forward = trackIds.slice(index + 1);
    const kept = trackId ? forward.filter(id => id !== trackId) : [];
    if (kept.length !== forward.length) updateHistory({ trackIds: [...trackIds.slice(0, index + 1), ...kept], index });
  }, [updateHistory]);

  const buildScopedShuffleIds = useCallback((activeId: string) => {
    const activeTrack = byId.get(activeId);
    const candidates = effectiveQueue.filter(id => id !== activeId && byId.has(id));
    if (!activeTrack) return candidates;
    if (shuffleMode === 'folder') {
      return candidates.filter(id => byId.get(id)?.libraryFolderId === activeTrack.libraryFolderId);
    }
    if (shuffleMode === 'genre') {
      const genres = new Set(activeTrack.genre.map(item => item.toLocaleLowerCase()));
      if (!genres.size) return candidates;
      return candidates.filter(id => byId.get(id)?.genre.some(genre => genres.has(genre.toLocaleLowerCase())));
    }
    return candidates;
  }, [byId, effectiveQueue, shuffleMode]);

  const canAdvance = useMemo(() => {
    if (!currentId) return false;
    if (shuffleMode === 'off') return sequentialNeighbor(currentId, 1) !== undefined;
    return history.trackIds.slice(history.index + 1).some(id => id !== currentId && byId.has(id))
      || buildScopedShuffleIds(currentId).length > 0;
  }, [buildScopedShuffleIds, byId, currentId, history, sequentialNeighbor, shuffleMode]);

  const shuffleIds = useCallback((ids: string[]) => {
    const next = [...ids];
    for (let index = next.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
    }
    return next;
  }, []);

  const setMediaPlaybackState = useCallback((playbackState: MediaSessionPlaybackState) => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = playbackState;
  }, []);

  const registerMediaCommands = useCallback((clear = false) => {
    if (!('mediaSession' in navigator)) return;
    for (const action of MEDIA_ACTIONS) {
      const skipAction = action === 'seekbackward' || action === 'seekforward';
      try {
        navigator.mediaSession.setActionHandler(action, clear || skipAction
          ? null : details => {
            recordPlaybackEvent('system.command', { action });
            mediaCommandsRef.current[action]?.(details);
          });
      } catch { /* An individual action may be unsupported. */ }
    }
  }, []);

  const updateMediaSession = useCallback((track: Track | null, playbackState: MediaSessionPlaybackState = 'none') => {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    if (!track) {
      navigator.mediaSession.metadata = null;
      setMediaPlaybackState(playbackState);
      return;
    }

    // The OS artwork loader needs a reachable URL, not a short-lived blob URL.
    const artworkUrl = new URL(track.coverUrl ? withAuthUrl(track.coverUrl) : DEFAULT_COVER, window.location.href).href;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: [{ src: artworkUrl }]
    });
    setMediaPlaybackState(playbackState);
  }, [setMediaPlaybackState]);

  const load = useCallback((track: Track, ids?: string[], historyIndex?: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const history = historyRef.current;
    if (historyIndex != null) {
      updateHistory({ trackIds: history.trackIds, index: historyIndex });
    } else if (history.trackIds[history.index] !== track.id) {
      const trackIds = [...history.trackIds.slice(0, history.index + 1), track.id].slice(-HISTORY_LIMIT);
      updateHistory({ trackIds, index: trackIds.length - 1 });
    }
    if (ids) setQueue(ids);
    setPlaybackError('');
    setCurrentId(track.id);
    segmentEndHandledRef.current = false;
    lastNativeTimeRef.current = 0;
    listeningCycleRef.current.start(track.markers?.start ?? 0, performance.now());
    pendingStartRef.current = track.markers?.start ?? null;
    audio.title = `${track.title} — ${track.artist}`;
    resumeAfterSeekRef.current = false;
    audio.src = withAuthUrl(track.streamUrl);
    audio.load();
    setDuration(track.duration || 0);
    setCurrentTime(track.markers?.start ?? 0);
    currentTimeRef.current = track.markers?.start ?? 0;
    void updateMediaSession(track, 'paused');
  }, [updateHistory, updateMediaSession]);

  const pause = useCallback(() => {
    playRequestRef.current?.abort();
    audioRef.current?.pause();
    setIsPlaying(false);
  }, []);

  useEffect(() => () => playRequestRef.current?.abort(), []);

  const play = useCallback((trackChanged = false) => {
    const audio = audioRef.current;
    if (!audio) return;
    playRequestRef.current?.abort();
    const request = new AbortController();
    playRequestRef.current = request;
    const { signal } = request;
    iosTrackStartRef.current = isIOS && trackChanged ? signal : null;

    recordPlaybackEvent('player.play-request', { trackChanged });
    resumeEqualizer();
    setPlaybackError('');
    if (audio.error) {
      pendingStartRef.current = audio.currentTime || currentTimeRef.current;
      audio.load();
    }
    const source = audio.src;
    const isCurrent = () => !signal.aborted && audioRef.current === audio && audio.src === source;
    const reportFailure = (error: unknown) => {
      if (!isCurrent()) return;
      request.abort();
      recordPlaybackEvent('player.play-rejected', { error: error instanceof Error ? error.name : 'unknown' });
      setIsPlaying(false);
      setMediaPlaybackState('paused');
      setPlaybackError('Lecture interrompue. Vérifiez la connexion puis touchez Lecture pour reprendre.');
    };
    let retried = false;
    const retry = () => {
      if (!isCurrent() || retried || !audio.paused) return;
      retried = true;
      recordPlaybackEvent('player.track-start-retry');
      void audio.play().then(() => request.abort(), reportFailure);
    };
    if (isIOS && trackChanged) {
      // Keep the first play() inside the user gesture. If WebKit resets playback
      // while opening the new source, retry once when media data is ready.
      audio.addEventListener('canplay', retry, { once: true, signal });
      audio.addEventListener('error', () => request.abort(), { once: true, signal });
    }
    void audio.play().then(() => {
      if (!retried && !audio.paused) request.abort();
    }, (error: unknown) => {
      if (!isCurrent() || retried) return;
      if (isIOS && trackChanged && error instanceof DOMException && error.name === 'AbortError') {
        if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) retry();
        return;
      }
      if (!trackChanged && error instanceof DOMException && error.name === 'AbortError') {
        request.abort();
        return;
      }
      reportFailure(error);
    });
  }, [isIOS, resumeEqualizer, setMediaPlaybackState]);

  const toggleEqualizer = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (equalizer.status === 'off') {
      void equalizer.enable(audio);
      return;
    }
    if (equalizer.status !== 'on') return;

    // Web Audio cannot reliably return a connected element to native playback.
    // Replace it within the click so the new element can play on iOS.
    const source = audio.getAttribute('src');
    const position = pendingStartRef.current ?? audio.currentTime;
    const wasPlaying = !audio.paused && !audio.ended;
    const playbackRate = audio.playbackRate;
    pause();
    audio.removeAttribute('src');
    audio.load();
    equalizer.disable();
    pendingStartRef.current = source ? position : null;
    resumeAfterSeekRef.current = false;
    lastNativeTimeRef.current = position;
    listeningCycleRef.current.rebase(position, performance.now());
    flushSync(() => {
      setIsPlaying(false);
      setAudioVersion(version => version + 1);
    });

    const nativeAudio = audioRef.current;
    if (!nativeAudio || !source) return;
    nativeAudio.src = source;
    nativeAudio.load();
    nativeAudio.playbackRate = playbackRate;
    if (wasPlaying) play();
  };

  useEffect(() => {
    if (restoredRef.current || !currentTrack || audioRef.current?.src) return;
    restoredRef.current = true;
    load(currentTrack);
    pendingStartRef.current = Math.max(currentTrack.markers?.start ?? 0, initialPositionRef.current);
    setCurrentTime(pendingStartRef.current);
    currentTimeRef.current = pendingStartRef.current;
  }, [currentTrack, load]);

  const playTrack = useCallback((track: Track, ids?: string[], historyIndex?: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    load(track, ids, historyIndex);
    play(true);
  }, [load, play]);

  const reorderQueue = useCallback((nextIds: string[]) => {
    const deduped = Array.from(new Set(nextIds)).filter((id) => byId.has(id));
    setQueue(deduped);
    return deduped;
  }, [byId]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.src && tracks[0]) load(tracks[0], tracks.map((track) => track.id));
    if (audio.paused) play();
    else pause();
  }, [load, pause, play, tracks]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const min = currentTrack?.markers?.start ?? 0;
    const max = currentTrack?.markers?.end ?? (Number.isFinite(audio.duration) ? audio.duration : seconds);
    const wasPlaying = !audio.paused;
    segmentEndHandledRef.current = false;
    const nextTime = Math.max(min, Math.min(seconds, max));
    listeningCycleRef.current.rebase(nextTime, performance.now());
    lastNativeTimeRef.current = nextTime;
    pendingStartRef.current = audio.paused ? nextTime : null;
    resumeAfterSeekRef.current = wasPlaying;
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  }, [currentTrack?.markers?.end, currentTrack?.markers?.start]);

  const step = useCallback((direction: 1 | -1) => {
    const { trackIds, index } = historyRef.current;
    const activeId = trackIds[index];
    if (!activeId || !effectiveQueue.length) return false;
    if (shuffleMode !== 'off') {
      for (let cursor = index + direction; cursor >= 0 && cursor < trackIds.length; cursor += direction) {
        const track = byId.get(trackIds[cursor]);
        if (track && track.id !== activeId) {
          playTrack(track, effectiveQueue, cursor);
          return true;
        }
      }
      if (direction === -1) return false;

      const scopedIds = buildScopedShuffleIds(activeId);
      const plannedId = upcomingIdsRef.current.find(id => scopedIds.includes(id)) ?? shuffleIds(scopedIds)[0];
      const nextTrack = byId.get(plannedId);
      if (!nextTrack) return false;
      playTrack(nextTrack, effectiveQueue);
      return true;
    }
    const nextId = sequentialNeighbor(activeId, direction);
    const next = nextId === undefined ? undefined : byId.get(nextId);
    if (!next) return false;
    playTrack(next, effectiveQueue);
    return true;
  }, [buildScopedShuffleIds, byId, effectiveQueue, playTrack, sequentialNeighbor, shuffleIds, shuffleMode]);

  const next = useCallback(() => step(1), [step]);
  const previous = useCallback(() => {
    if (!step(-1) && currentId) seek(segmentStart);
  }, [currentId, seek, segmentStart, step]);

  const previousId = currentId && (shuffleMode === 'off'
    ? sequentialNeighbor(currentId, -1)
    : history.trackIds.slice(0, history.index).reverse().find(id => id !== currentId && byId.has(id)));
  const nextId = currentId && (shuffleMode === 'off'
    ? sequentialNeighbor(currentId, 1)
    : upcomingIds[0]);
  const previousStream = previousId ? byId.get(previousId)?.streamUrl : undefined;
  const nextStream = nextId ? byId.get(nextId)?.streamUrl : undefined;

  const previousPeaks = previousId ? byId.get(previousId)?.peaksUrl : undefined;
  const nextPeaks = nextId ? byId.get(nextId)?.peaksUrl : undefined;
  useEffect(() => {
    for (const url of new Set([nextPeaks, previousPeaks])) {
      if (url) void getWaveformBars(url).catch(() => undefined);
    }
  }, [nextPeaks, previousPeaks]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentId) return;
    const controller = new AbortController();
    const warmNeighbors = () => {
      const streams = new Set([nextStream, previousStream]);
      for (const stream of streams) {
        if (!stream) continue;
        void fetch(withAuthUrl(stream), {
          credentials: 'same-origin',
          headers: { Range: 'bytes=0-262143' },
          signal: controller.signal
        }).then(async response => {
          if (response.status === 206) await response.arrayBuffer();
          else await response.body?.cancel();
        }).catch(() => undefined);
      }
    };
    // Give the active stream first use of the connection.
    if (!audio.paused && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) warmNeighbors();
    else audio.addEventListener('playing', warmNeighbors, { once: true });
    return () => {
      audio.removeEventListener('playing', warmNeighbors);
      controller.abort();
    };
  }, [audioVersion, currentId, nextStream, previousStream]);

  const setShuffleMode = useCallback((mode: ShuffleMode) => {
    if (mode !== shuffleMode) clearForwardHistory();
    setPersisted((state) => ({ ...state, shuffle: mode !== 'off', shuffleMode: mode }));
  }, [clearForwardHistory, setPersisted, shuffleMode]);

  const setShuffle = useCallback((shuffle: boolean) => {
    setShuffleMode(shuffle ? 'tracks' : 'off');
  }, [setShuffleMode]);

  const setRepeat = useCallback((repeat: RepeatMode) => {
    setPersisted((state) => ({ ...state, repeat }));
  }, [setPersisted]);

  const playNextNow = useCallback((track: Track) => {
    if (!currentId) {
      playTrack(track, [track.id, ...effectiveQueue.filter((id) => id !== track.id)]);
      return;
    }
    const base = effectiveQueue.length ? effectiveQueue : allTrackIds;
    const withoutTrack = base.filter((id) => id !== track.id);
    const currentIndex = withoutTrack.indexOf(currentId);
    const insertAt = currentIndex === -1 ? 0 : currentIndex + 1;
    const nextQueue = [...withoutTrack.slice(0, insertAt), track.id, ...withoutTrack.slice(insertAt)];
    reorderQueue(nextQueue);
    clearForwardHistory();
    setUpcomingIds((current) => [track.id, ...current.filter((id) => id !== track.id)]);
  }, [allTrackIds, clearForwardHistory, currentId, effectiveQueue, playTrack, reorderQueue]);

  const appendToQueue = useCallback((track: Track) => {
    const base = effectiveQueue.length ? effectiveQueue : allTrackIds;
    const nextQueue = [...base.filter((id) => id !== track.id), track.id];
    reorderQueue(nextQueue);
    clearForwardHistory(track.id);
    setUpcomingIds((current) => [...current.filter((id) => id !== track.id), track.id]);
  }, [allTrackIds, clearForwardHistory, effectiveQueue, reorderQueue]);

  const removeFromQueue = useCallback((trackId: string) => {
    if (!trackId || trackId === currentId) return;
    const base = effectiveQueue.length ? effectiveQueue : allTrackIds;
    reorderQueue(base.filter((id) => id !== trackId));
    clearForwardHistory(trackId);
    setUpcomingIds((current) => current.filter((id) => id !== trackId));
  }, [allTrackIds, clearForwardHistory, currentId, effectiveQueue, reorderQueue]);

  const moveQueueTrackTo = useCallback((trackId: string, targetIndex: number) => {
    if (!trackId || trackId === currentId) return;
    const current = upcomingIdsRef.current;
    const index = current.indexOf(trackId);
    if (index === -1) return;
    const target = Math.max(0, Math.min(current.length - 1, targetIndex));
    if (target === index) return;
    const nextUpcoming = [...current];
    const [item] = nextUpcoming.splice(index, 1);
    nextUpcoming.splice(target, 0, item);
    clearForwardHistory();
    setUpcomingIds(nextUpcoming);

    const base = effectiveQueue.length ? effectiveQueue : allTrackIds;
    if (currentId) {
      const currentIndex = base.indexOf(currentId);
      const before = currentIndex === -1 ? [] : base.slice(0, currentIndex + 1);
      const trailingBase = base.filter((id) => !before.includes(id) && !nextUpcoming.includes(id));
      reorderQueue([...before, ...nextUpcoming, ...trailingBase]);
    }
  }, [allTrackIds, clearForwardHistory, currentId, effectiveQueue, reorderQueue]);

  const moveQueueTrack = useCallback((trackId: string, direction: -1 | 1) => {
    moveQueueTrackTo(trackId, upcomingIdsRef.current.indexOf(trackId) + direction);
  }, [moveQueueTrackTo]);

  const clearQueue = useCallback(() => {
    setQueue(currentId ? [currentId] : []);
    clearForwardHistory();
    setUpcomingIds([]);
  }, [clearForwardHistory, currentId]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.audioSession) return;
    try {
      // Helps Safari/iOS treat the page as a playback session when supported.
      navigator.audioSession.type = 'playback';
    } catch {
      // Ignore unsupported or restricted environments.
    }
  }, []);

  useEffect(() => {
    upcomingIdsRef.current = upcomingIds;
  }, [upcomingIds]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    if (!currentId || !effectiveQueue.length) {
      setUpcomingIds([]);
      previousShuffleModeRef.current = shuffleMode;
      return;
    }
    if (shuffleMode === 'off') {
      const index = playableQueue.indexOf(currentId);
      const following = playableQueue.slice(index + 1);
      setUpcomingIds(index >= 0 && repeat === 'all' ? [...following, ...playableQueue.slice(0, index)] : following);
      previousShuffleModeRef.current = shuffleMode;
      return;
    }

    const scopedIds = buildScopedShuffleIds(currentId);
    const scopedSet = new Set(scopedIds);
    const playedNext = history.trackIds.slice(history.index + 1).filter(id => id !== currentId && byId.has(id));
    const shouldReshuffle = previousShuffleModeRef.current !== shuffleMode;
    setUpcomingIds((current) => {
      const kept = shouldReshuffle ? [] : current.filter((id) => scopedSet.has(id));
      const planned = new Set([...playedNext, ...kept]);
      const missing = scopedIds.filter(id => !planned.has(id));
      return [...planned, ...shuffleIds(missing)];
    });
    previousShuffleModeRef.current = shuffleMode;
  }, [buildScopedShuffleIds, byId, currentId, effectiveQueue, history, playableQueue, repeat, shuffleIds, shuffleMode]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = persisted.volume;
    // Native looping keeps the iOS media session alive across a natural end.
    // A wrap advances synchronously on the same audio element; no timer or React
    // effect has to wake up to start the next source.
    audio.loop = segmentEnd == null && (persisted.repeat === 'one' && segmentStart === 0 || isIOS && canAdvance && persisted.repeat !== 'one');
    const finishTrack = () => {
      if (persisted.repeat === 'one') {
        listeningCycleRef.current.start(segmentStart, performance.now());
        audio.currentTime = segmentStart;
        lastNativeTimeRef.current = segmentStart;
        play();
      } else if (canAdvance) next();
      else {
        audio.pause();
        setIsPlaying(false);
        setMediaPlaybackState('paused');
      }
    };
    const onTime = () => {
      if (audio.seeking || pendingStartRef.current != null && audio.paused) return;
      const previousTime = lastNativeTimeRef.current;
      lastNativeTimeRef.current = audio.currentTime;
      if (audio.loop && Number.isFinite(audio.duration)
        && previousTime > audio.duration / 2 && audio.currentTime < 1 && previousTime - audio.currentTime > audio.duration / 2) {
        if (persisted.repeat === 'one') listeningCycleRef.current.start(audio.currentTime, performance.now());
        else if (isIOS) { finishTrack(); return; }
      }
      const cycle = listeningCycleRef.current;
      cycle.tick(audio.currentTime, performance.now(), !audio.paused, audio.playbackRate);
      const listeningDuration = (segmentEnd ?? (Number.isFinite(audio.duration) ? audio.duration : currentTrack?.duration ?? 0)) - segmentStart;
      if (currentTrack && listeningOptionsRef.current?.enabled && cycle.qualify(listeningDuration)) {
        // Record from the native audio event, not a React effect that iOS may defer.
        void recordListening(currentTrack.id, Math.round(cycle.seconds))
          .then(stats => listeningOptionsRef.current?.onRecorded(stats)).catch(() => undefined);
      }
      currentTimeRef.current = audio.currentTime;
      setCurrentTime(audio.currentTime);
      if (segmentEnd == null || audio.currentTime < segmentEnd - 0.08) {
        segmentEndHandledRef.current = false;
        return;
      }
      if (!segmentEndHandledRef.current) {
        segmentEndHandledRef.current = true;
        finishTrack();
      }
    };
    const onDuration = () => {
      setDuration(audio.duration || currentTrack?.duration || 0);
      // WebKit can emit durationchange before metadata is ready; a seek there
      // may be discarded when loadedmetadata arrives.
      if (pendingStartRef.current != null && audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
        const end = Number.isFinite(audio.duration) ? audio.duration : currentTrack?.duration;
        const target = Math.max(segmentStart, Math.min(pendingStartRef.current, end || pendingStartRef.current));
        pendingStartRef.current = target;
        setCurrentTime(target);
        if (!audio.seeking && Math.abs(audio.currentTime - target) < 0.25) pendingStartRef.current = null;
        else if (!audio.seeking) audio.currentTime = target;
      }
    };
    const onSeeked = () => {
      listeningCycleRef.current.rebase(audio.currentTime, performance.now());
      if (pendingStartRef.current != null && Math.abs(audio.currentTime - pendingStartRef.current) < 0.5) {
        pendingStartRef.current = null;
      }
      if (segmentEnd == null || audio.currentTime < segmentEnd - 0.08) {
        segmentEndHandledRef.current = false;
      }
      if (resumeAfterSeekRef.current) {
        resumeAfterSeekRef.current = false;
        if (audio.paused) void audio.play().catch(() => undefined);
      }
    };
    const onPlay = () => {
      resumeEqualizer();
      setPlaybackError('');
      setIsPlaying(true);
      setMediaPlaybackState('playing');
    };
    const onPlaying = () => {
      listeningCycleRef.current.rebase(audio.currentTime, performance.now());
      // Some WebKit decoders discard seeks while paused for certain MP3s.
      // Retain the requested position and apply it once actual playback starts.
      if (pendingStartRef.current != null) audio.currentTime = pendingStartRef.current;
      setIsPlaying(true);
      updateMediaSession(currentTrack, 'playing');
      registerMediaCommands();
    };
    const onPause = () => {
      listeningCycleRef.current.rebase(audio.currentTime, performance.now());
      setIsPlaying(false);
      setMediaPlaybackState('paused');
    };
    const onEnded = finishTrack;
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onDuration);
    audio.addEventListener('loadedmetadata', onDuration);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('seeked', onSeeked);
    const onError = () => {
      setIsPlaying(false);
      setMediaPlaybackState('paused');
      setPlaybackError('Le morceau ne peut pas être lu. Vérifiez la connexion puis réessayez.');
    };
    audio.addEventListener('error', onError);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDuration);
      audio.removeEventListener('loadedmetadata', onDuration);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('error', onError);
    };
  }, [audioVersion, canAdvance, currentTrack, isIOS, next, persisted.repeat, persisted.volume, segmentEnd, segmentStart, setMediaPlaybackState, play, resumeEqualizer, updateMediaSession, registerMediaCommands]);

  useEffect(() => {
    document.title = currentTrack ? `${currentTrack.title} — ${currentTrack.artist} · Wave` : 'Wave Player';
    void updateMediaSession(currentTrack, audioRef.current?.paused === false ? 'playing' : currentTrack ? 'paused' : 'none');
  }, [currentTrack, updateMediaSession]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!('mediaSession' in navigator) || !currentTrack || !audio) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    const syncPosition = () => {
      try {
        const playbackRate = audio.playbackRate;
        const boundedDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : currentTrack.duration;
        if (!boundedDuration || !Number.isFinite(boundedDuration)) return;
        navigator.mediaSession.setPositionState({
          duration: boundedDuration,
          playbackRate,
          position: Math.max(0, Math.min(audio.currentTime, boundedDuration))
        });
      } catch {
        // Some Safari versions expose MediaSession partially and may throw.
      }
    };
    const refresh = () => {
      setCurrentTime(pendingStartRef.current ?? audio.currentTime);
      setIsPlaying(!audio.paused && !audio.ended);
      setMediaPlaybackState(!audio.paused && !audio.ended ? 'playing' : 'paused');
      syncPosition();
    };
    const events = ['timeupdate', 'durationchange', 'seeked', 'ratechange', 'playing', 'pause'];
    for (const event of events) audio.addEventListener(event, syncPosition);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    syncPosition();
    return () => {
      for (const event of events) audio.removeEventListener(event, syncPosition);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [audioVersion, currentTrack, setMediaPlaybackState]);

  useEffect(() => {
    setPersisted((state) => ({
      ...state,
      trackId: currentId,
      history,
      queue,
      volume: audioRef.current?.volume ?? state.volume
    }));
  }, [currentId, history, queue, setPersisted]);

  useEffect(() => {
    const persist = () => {
      if (!audioRef.current?.src || pendingStartRef.current != null) return;
      const snapshot = {
        ...persistedRef.current,
        history: historyRef.current,
        trackId: historyRef.current.trackIds[historyRef.current.index] ?? currentId,
        queue,
        time: audioRef.current?.currentTime ?? currentTimeRef.current,
        volume: audioRef.current?.volume ?? persistedRef.current.volume
      };
      // Save synchronously before iOS can suspend React at pagehide.
      try { localStorage.setItem('wave.player', JSON.stringify(snapshot)); } catch { /* Storage may be unavailable. */ }
      setPersisted(snapshot);
    };

    persist();
    const interval = isPlaying ? window.setInterval(persist, 5000) : undefined;
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', persist);
    return () => {
      if (interval !== undefined) window.clearInterval(interval);
      window.removeEventListener('pagehide', persist);
      document.removeEventListener('visibilitychange', persist);
      persist();
    };
  }, [currentId, isPlaying, queue, setPersisted]);

  mediaCommandsRef.current = {
    play: () => play(),
    pause: () => {
      const audio = audioRef.current;
      const transition = iosTrackStartRef.current;
      // iOS can send Pause while replacing the source, before it has metadata.
      if (transition && !transition.aborted && audio && audio.readyState < HTMLMediaElement.HAVE_METADATA) {
        recordPlaybackEvent('system.pause-during-track-load');
        return;
      }
      pause();
    },
    stop: pause,
    previoustrack: previous,
    nexttrack: next,
    seekto: details => { if (details.seekTime != null) seek(details.seekTime); }
  };

  useEffect(() => {
    registerMediaCommands();
    return () => registerMediaCommands(true);
  }, [registerMediaCommands]);

  return {
    audioRef,
    audioVersion,
    equalizer: {
      supported: equalizer.supported,
      status: equalizer.status,
      error: equalizer.error,
      gains: equalizer.gains,
      onToggle: toggleEqualizer,
      onGains: equalizer.setGains
    },
    currentTrack,
    currentId,
    currentTime,
    duration: duration || currentTrack?.duration || 0,
    segmentStart,
    segmentEnd,
    isPlaying,
    playbackError,
    queue: effectiveQueue,
    upcomingTracks,
    shuffle: shuffleMode !== 'off',
    shuffleMode,
    repeat: persisted.repeat,
    playTrack,
    playNextNow,
    appendToQueue,
    removeFromQueue,
    moveQueueTrack,
    moveQueueTrackTo,
    clearQueue,
    toggle,
    pause,
    seek,
    next,
    canAdvance,
    previous,
    setShuffle,
    setShuffleMode,
    setRepeat
  };
}
