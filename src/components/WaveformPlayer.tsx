import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { Flag, Folder, Heart, Pause, Play, Repeat, Repeat1, RotateCcw, RotateCw, Scissors, Shuffle, SkipBack, SkipForward, Tags, X } from 'lucide-react';
import type { RepeatMode, ShuffleMode, Track } from '../types/music';
import { formatTime } from '../lib/format';
import { getCachedWaveformBars, getWaveformBars, withAuthUrl } from '../lib/api';
import type { EqualizerControls } from '../hooks/useEqualizer';
import { Equalizer } from './Equalizer';

interface Props {
  audioRef: RefObject<HTMLAudioElement | null>;
  equalizer: EqualizerControls;
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  shuffleMode: ShuffleMode;
  repeat: RepeatMode;
  isFavorite: boolean;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
  onNext: () => void;
  canAdvance: boolean;
  onPrevious: () => void;
  onShuffleMode: (value: ShuffleMode) => void;
  onRepeat: (value: RepeatMode) => void;
  onFavorite: () => void;
  onMarkersChange: (start?: number, end?: number) => void;
}

export function WaveformPlayer({
  audioRef,
  equalizer,
  track,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  shuffleMode,
  repeat,
  isFavorite,
  onToggle,
  onSeek,
  onNext,
  canAdvance,
  onPrevious,
  onShuffleMode,
  onRepeat,
  onFavorite,
  onMarkersChange
}: Props) {
  const seekOverlayRef = useRef<HTMLDivElement>(null);
  const isPointerSeekingRef = useRef(false);
  const shouldResumeAfterSeekRef = useRef(false);
  const pendingSeekTimeRef = useRef<number | null>(null);
  const [waveData, setWaveData] = useState<{ url: string; bars: number[] | null } | null>(null);
  const clipId = `wave-${useId().replace(/:/g, '')}`;
  const [previewSeekTime, setPreviewSeekTime] = useState<number | null>(null);

  const seekFromWaveform = useCallback((seconds: number) => {
    const safeSeconds = Math.max(0, Math.min(seconds, duration || seconds));
    onSeek(safeSeconds);
  }, [duration, onSeek]);

  const getPointerSeekTime = useCallback((clientX: number) => {
    const overlay = seekOverlayRef.current;
    if (!overlay || !duration) return null;
    const rect = overlay.getBoundingClientRect();
    if (!rect.width) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  }, [duration]);

  const getAudioElement = useCallback(() => audioRef.current, [audioRef]);

  const handleSeekPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!track || !duration) return;
    isPointerSeekingRef.current = true;
    shouldResumeAfterSeekRef.current = isPlaying || getAudioElement()?.paused === false;
    event.currentTarget.setPointerCapture(event.pointerId);
    const seekTime = getPointerSeekTime(event.clientX);
    pendingSeekTimeRef.current = seekTime;
    setPreviewSeekTime(seekTime);
  }, [duration, getAudioElement, getPointerSeekTime, isPlaying, track]);

  const handleSeekPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!isPointerSeekingRef.current) return;
    const seekTime = getPointerSeekTime(event.clientX);
    pendingSeekTimeRef.current = seekTime;
    setPreviewSeekTime(seekTime);
  }, [getPointerSeekTime]);

  const stopSeekPointer = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const pendingSeekTime = pendingSeekTimeRef.current;
    isPointerSeekingRef.current = false;
    pendingSeekTimeRef.current = null;
    setPreviewSeekTime(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pendingSeekTime != null) {
      seekFromWaveform(pendingSeekTime);
    }
    const playerAudio = getAudioElement();
    if (shouldResumeAfterSeekRef.current && playerAudio?.paused) {
      void playerAudio.play().catch(() => undefined);
      window.setTimeout(() => {
        if (shouldResumeAfterSeekRef.current && playerAudio.paused) {
          void playerAudio.play().catch(() => undefined);
        }
      }, 120);
    }
    window.setTimeout(() => {
      shouldResumeAfterSeekRef.current = false;
    }, 180);
  }, [getAudioElement, seekFromWaveform]);

  useEffect(() => {
    const url = track?.peaksUrl;
    if (!url) return;
    const request = new AbortController();
    void getWaveformBars(url).then(bars => {
      if (!request.signal.aborted) setWaveData({ url, bars });
    }).catch(() => {
      if (!request.signal.aborted) setWaveData({ url, bars: null });
    });
    return () => request.abort();
  }, [track?.peaksUrl]);

  const peaksUrl = track?.peaksUrl;
  const realBars = peaksUrl
    ? getCachedWaveformBars(peaksUrl) ?? (waveData?.url === peaksUrl ? waveData.bars : null)
    : null;
  const isWaveformLoading = Boolean(peaksUrl && !realBars && waveData?.url !== peaksUrl);
  const wavePath = useMemo(() => {
    if (!realBars?.length) return '';
    const values = realBars;
    const max = Math.max(0.01, ...values);
    return values.map((value, index) => {
      const height = Math.max(2, value / max * 128);
      const step = 400 / values.length;
      const width = step * 0.65;
      return `M${index * step},${(132 - height) / 2}h${width}v${height}h-${width}Z`;
    }).join('');
  }, [realBars]);

  const cycleRepeat = () => {
    onRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off');
  };

  const markerStart = track?.markers?.start;
  const markerEnd = track?.markers?.end;
  const markerStartPercent = duration && markerStart != null ? `${Math.max(0, Math.min(100, (markerStart / duration) * 100))}%` : null;
  const markerEndPercent = duration && markerEnd != null ? `${Math.max(0, Math.min(100, (markerEnd / duration) * 100))}%` : null;
  const displayedTime = previewSeekTime ?? currentTime;
  const progressX = duration ? Math.max(0, Math.min(400, displayedTime / duration * 400)) : 0;

  return (
    <section id="lecteur" className="player-surface" aria-label="Lecteur" tabIndex={-1}>
      <div className="now-playing">
        <div className="cover-art">
          {track?.coverUrl ? <img src={withAuthUrl(track.coverUrl)} alt="" /> : <span>{track?.title?.slice(0, 1) ?? 'W'}</span>}
        </div>
        <div className="now-playing-copy">
          <h1>{track?.title ?? 'Choisissez un morceau'}</h1>
          <p>{track ? `${track.artist} · ${track.album}` : 'La waveform se chargera ici'}</p>
        </div>
        <button className={isFavorite ? 'favorite-main active' : 'favorite-main'} onClick={onFavorite} disabled={!track} title={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} aria-label="Favori">
          <Heart size={20} fill={isFavorite ? 'currentColor' : 'none'} />
        </button>
      </div>

      <div className="wave-shell">
        <div className="wave-meta">
          <span>{formatTime(displayedTime)}</span>
          <span>{realBars ? 'Forme du morceau' : isWaveformLoading ? 'Chargement de la forme' : track ? 'Forme indisponible' : ''}</span>
          <span>{formatTime(duration)}</span>
        </div>
        <div className="waveform-frame">
          {track ? (
            <svg className="waveform" viewBox="0 0 400 132" preserveAspectRatio="none" aria-hidden="true">
              <defs><clipPath id={clipId}><rect width={progressX} height="132" /></clipPath></defs>
              {wavePath && <>
                <path d={wavePath} fill="#3a414c" />
                <path d={wavePath} fill="#ff6a2a" clipPath={`url(#${clipId})`} />
              </>}
              <line x1={progressX} x2={progressX} y1="0" y2="132" stroke="#36d1c4" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>
          ) : <div className="waveform-empty" />}
          {track && (
            <div
              ref={seekOverlayRef}
              className="wave-seek-overlay"
              role="slider"
              aria-label="Position de lecture"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration || 0)}
              aria-valuenow={Math.round(currentTime)}
              tabIndex={0}
              onPointerDown={handleSeekPointerDown}
              onPointerMove={handleSeekPointerMove}
              onPointerUp={stopSeekPointer}
              onPointerCancel={stopSeekPointer}
              onLostPointerCapture={() => {
                isPointerSeekingRef.current = false;
                pendingSeekTimeRef.current = null;
                setPreviewSeekTime(null);
              }}
              onKeyDown={(event) => {
                if (!duration) return;
                if (event.key === 'ArrowLeft') onSeek(Math.max(0, currentTime - 5));
                if (event.key === 'ArrowRight') onSeek(Math.min(duration, currentTime + 5));
              }}
            />
          )}
          {markerStartPercent && <span className="marker marker-start" style={{ left: markerStartPercent }} title="Début" />}
          {markerEndPercent && <span className="marker marker-end" style={{ left: markerEndPercent }} title="Fin" />}
        </div>
      </div>

      <details className="player-options">
        <summary>Options de lecture et marqueurs</summary>
        {track && (
          <div className="marker-tools">
            <button onClick={() => onMarkersChange(currentTime, markerEnd)} disabled={markerEnd != null && currentTime >= markerEnd} title="Définir le début à la position actuelle">
              <Flag size={16} /> Début {markerStart != null ? formatTime(markerStart) : '--:--'}
            </button>
            <button onClick={() => onMarkersChange(markerStart, currentTime)} disabled={markerStart != null && currentTime <= markerStart} title="Définir la fin à la position actuelle">
              <Scissors size={16} /> Fin {markerEnd != null ? formatTime(markerEnd) : '--:--'}
            </button>
            <button onClick={() => onMarkersChange(undefined, undefined)} disabled={markerStart == null && markerEnd == null} title="Effacer les marqueurs">
              <X size={16} />
            </button>
          </div>
        )}
      <div className="player-modes" aria-label="Modes de lecture">
        <button className={shuffleMode === 'tracks' ? 'active' : ''} onClick={() => onShuffleMode(shuffleMode === 'tracks' ? 'off' : 'tracks')} title="Random titres">
          <Shuffle size={15} /> Titres
        </button>
        <button className={shuffleMode === 'folder' ? 'active' : ''} onClick={() => onShuffleMode(shuffleMode === 'folder' ? 'off' : 'folder')} disabled={!track} title="Random dans le même dossier">
          <Folder size={15} /> Dossier
        </button>
        <button className={shuffleMode === 'genre' ? 'active' : ''} onClick={() => onShuffleMode(shuffleMode === 'genre' ? 'off' : 'genre')} disabled={!track || !track.genre.length} title="Random dans le même genre">
          <Tags size={15} /> Genre
        </button>
        <button className={repeat !== 'off' ? 'active' : ''} onClick={cycleRepeat} title={repeat === 'one' ? 'Boucle morceau' : repeat === 'all' ? 'Boucle file' : 'Boucle désactivée'}>
          {repeat === 'one' ? <Repeat1 size={15} /> : <Repeat size={15} />} {repeat === 'one' ? '1 titre' : repeat === 'all' ? 'File' : 'Boucle'}
        </button>
      </div>
        <Equalizer {...equalizer} />
      </details>

      <div className="transport">
        <button onClick={onPrevious} aria-label="Précédent">
          <SkipBack size={22} />
        </button>
        <button className="skip-seconds" onClick={() => onSeek((getAudioElement()?.currentTime ?? currentTime) - 10)} aria-label="Reculer de 10 secondes" disabled={!track}>
          <RotateCcw size={26} /><span>10</span>
        </button>
        <button className="play" onClick={onToggle} aria-label={isPlaying ? 'Pause' : 'Lecture'}>
          {isPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
        </button>
        <button className="skip-seconds" onClick={() => onSeek((getAudioElement()?.currentTime ?? currentTime) + 10)} aria-label="Avancer de 10 secondes" disabled={!track}>
          <RotateCw size={26} /><span>10</span>
        </button>
        <button onClick={onNext} aria-label="Suivant" disabled={!canAdvance}>
          <SkipForward size={22} />
        </button>
      </div>
    </section>
  );
}
