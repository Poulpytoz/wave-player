import { ArrowDown, ArrowUp, GripVertical, ListMusic, X } from 'lucide-react';
import { memo, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Track } from '../types/music';
import { formatTime } from '../lib/format';
import { withAuthUrl } from '../lib/api';

interface Props {
  tracks: Track[];
  onPlay: (track: Track) => void;
  onMove: (trackId: string, direction: -1 | 1) => void;
  onRemove: (trackId: string) => void;
  onMoveTo: (trackId: string, targetIndex: number) => void;
  onClear: () => void;
}

const ROW_HEIGHT = 62;
const ROW_GAP = 5;
const ROW_STRIDE = ROW_HEIGHT + ROW_GAP;
const VISIBLE_ROWS = Math.ceil(360 / ROW_STRIDE) + 1;
const OVERSCAN = 4;
const DRAG_EDGE = 36;

export const UpNext = memo(function UpNext({ tracks, onPlay, onMove, onRemove, onMoveTo, onClear }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; target: number; clientY: number } | null>(null);
  const dragFrame = useRef<number | null>(null);
  const [drag, setDrag] = useState<{ id: string; target: number } | null>(null);
  const [firstVisible, setFirstVisible] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const first = Math.max(0, Math.min(firstVisible, tracks.length - VISIBLE_ROWS) - OVERSCAN);
  const end = Math.min(tracks.length, first + VISIBLE_ROWS + OVERSCAN * 2);
  const indexes = new Set(Array.from({ length: end - first }, (_, offset) => first + offset));
  for (const id of [drag?.id, focusedId]) {
    if (!id) continue;
    const index = tracks.findIndex(track => track.id === id);
    if (index >= 0) indexes.add(index);
  }

  useEffect(() => () => {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
  }, []);

  const updateDrag = () => {
    dragFrame.current = null;
    const active = dragRef.current;
    const list = listRef.current;
    if (!active || !list) return;
    const bounds = list.getBoundingClientRect();
    const offset = active.clientY - bounds.top;
    const height = list.clientHeight;
    const before = list.scrollTop;
    const edge = Math.min(DRAG_EDGE, height / 2);
    if (offset < edge) list.scrollTop -= 18;
    else if (offset > height - edge) list.scrollTop += 18;

    const position = Math.min(height - 1, Math.max(0, offset)) + list.scrollTop;
    const target = Math.max(0, Math.min(tracks.length - 1, Math.floor((position + ROW_GAP / 2) / ROW_STRIDE)));
    if (target !== active.target) {
      active.target = target;
      setDrag({ id: active.id, target });
    }
    if (before !== list.scrollTop) dragFrame.current = requestAnimationFrame(updateDrag);
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const active = dragRef.current;
    if (!active) return;
    active.clientY = event.clientY;
    if (dragFrame.current === null) dragFrame.current = requestAnimationFrame(updateDrag);
  };

  const stopDrag = () => {
    dragRef.current = null;
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    dragFrame.current = null;
    setDrag(null);
  };

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const active = dragRef.current;
    stopDrag();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (active && !cancelled) onMoveTo(active.id, active.target);
  };
  return (
    <section className="up-next-panel" aria-label="A suivre">
      <div className="up-next-header">
        <div><strong>À suivre</strong><span className="queue-count">{tracks.length} titre{tracks.length > 1 ? 's' : ''}</span></div>
        <button className="queue-clear" onClick={onClear} disabled={!tracks.length}>Vider la file</button>
      </div>
      {!tracks.length && <p className="up-next-empty">Aucun morceau à suivre. Ajoutez des titres depuis la bibliothèque.</p>}
      <div className="up-next-list" ref={listRef} onScroll={event => setFirstVisible(Math.floor(event.currentTarget.scrollTop / ROW_STRIDE))}>
        <div className="up-next-viewport" role="list" aria-label="File d'attente" style={{ height: Math.max(0, tracks.length * ROW_STRIDE - ROW_GAP) }}>
        {[...indexes].sort((a, b) => a - b).map(index => {
          const track = tracks[index];
          return (
          <article
            key={track.id}
            role="listitem"
            aria-posinset={index + 1}
            aria-setsize={tracks.length}
            data-queue-id={track.id}
            className={`up-next-row${drag?.id === track.id ? ' dragging' : ''}${drag && drag.target === index ? ' drop-target' : ''}`}
            style={{ height: ROW_HEIGHT, top: index * ROW_STRIDE }}
            onFocusCapture={() => setFocusedId(track.id)}
            onBlurCapture={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
            }}
          >
            <button className="queue-drag" aria-label={`Déplacer ${track.title}`} title="Glisser pour réorganiser ; flèches du clavier pour déplacer"
              onPointerDown={event => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                dragRef.current = { id: track.id, target: index, clientY: event.clientY };
                setDrag({ id: track.id, target: index });
              }}
              onPointerMove={moveDrag} onPointerUp={event => finishDrag(event)} onPointerCancel={event => finishDrag(event, true)}
              onLostPointerCapture={stopDrag}
              onKeyDown={event => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); onMove(track.id, event.key === 'ArrowUp' ? -1 : 1); }
              }}><GripVertical size={18} /></button>
            <button className="row-main" onClick={() => onPlay(track)}>
              <span className="track-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="thumb">
                {track.coverUrl ? <img src={withAuthUrl(track.coverUrl)} alt="" loading="lazy" decoding="async" /> : <ListMusic size={18} />}
              </span>
              <span className="track-copy">
                <strong>{track.title}</strong>
                <small>{track.artist} • {track.album}</small>
              </span>
            </button>
            <span className="duration">{formatTime(track.duration)}</span>
            <div className="queue-controls">
              <button className="queue-action" onClick={() => onMove(track.id, -1)} disabled={index === 0} aria-label="Monter" title="Monter">
                <ArrowUp size={15} />
              </button>
              <button className="queue-action" onClick={() => onMove(track.id, 1)} disabled={index === tracks.length - 1} aria-label="Descendre" title="Descendre">
                <ArrowDown size={15} />
              </button>
              <button className="queue-action danger" onClick={() => onRemove(track.id)} aria-label="Retirer de la file" title="Retirer de la file">
                <X size={15} />
              </button>
            </div>
          </article>
          );
        })}
        </div>
      </div>
    </section>
  );
});
