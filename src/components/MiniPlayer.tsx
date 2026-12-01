import { Pause, Play, SkipForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Track } from '../types/music';
import { formatTime } from '../lib/format';

interface Props {
  track: Track | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  onToggle: () => void;
  onNext: () => void;
  canAdvance: boolean;
}

export function MiniPlayer({ track, currentTime, duration, isPlaying, onToggle, onNext, canAdvance }: Props) {
  const [mainControlsVisible, setMainControlsVisible] = useState(false);
  useEffect(() => {
    const controls = document.querySelector('.transport');
    if (!controls || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setMainControlsVisible(entry.isIntersecting), {
      rootMargin: '0px 0px -200px 0px'
    });
    observer.observe(controls);
    return () => observer.disconnect();
  }, [track?.id]);
  const progress = duration ? `${Math.min(100, (currentTime / duration) * 100)}%` : '0%';
  return (
    <aside className={`mini-player${mainControlsVisible ? ' main-controls-visible' : ''}`}>
      <div className="mini-progress" style={{ width: progress }} />
      <div className="mini-copy">
        <strong>{track?.title ?? 'Aucun morceau'}</strong>
        <span>{track ? `${track.artist} · ${formatTime(currentTime)} / ${formatTime(duration)}` : 'Prêt pour la lecture'}</span>
      </div>
      <button onClick={onToggle} aria-label={isPlaying ? 'Pause' : 'Lecture'}>
        {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <button onClick={onNext} aria-label="Suivant" disabled={!canAdvance}>
        <SkipForward size={18} />
      </button>
    </aside>
  );
}
