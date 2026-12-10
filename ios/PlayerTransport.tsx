import { Pause, Play, SkipBack, SkipForward } from 'lucide-react';

type Props = {
  full: boolean;
  hasTrack: boolean;
  playing: boolean;
  canAdvance: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onToggle: () => void;
  onSkip: (seconds: number) => void;
  onOpen: () => void;
};

export function PlayerTransport({ full, hasTrack, playing, canAdvance, onPrevious, onNext, onToggle, onSkip, onOpen }: Props) {
  return <div className={full ? 'offline-transport' : 'offline-mini-transport'}
    onClick={event => { if (!full && hasTrack && event.target === event.currentTarget) onOpen(); }}>
    <button aria-label="Précédent" disabled={!hasTrack} onClick={onPrevious}><SkipBack fill="currentColor" /></button>
    {full && <button className="offline-skip" aria-label="Reculer de 10 secondes" onClick={() => onSkip(-10)}>-10 s</button>}
    <button className="offline-transport-main" aria-label={playing ? 'Pause' : 'Lecture'} disabled={!hasTrack} onClick={onToggle}>
      {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
    </button>
    {full && <button className="offline-skip" aria-label="Avancer de 10 secondes" onClick={() => onSkip(10)}>+10 s</button>}
    <button aria-label="Suivant" disabled={!hasTrack || !canAdvance} onClick={onNext}><SkipForward fill="currentColor" /></button>
  </div>;
}
