import { AudioWaveform, RefreshCcw, ScanSearch } from 'lucide-react';
import type { TaskStatus } from '../types/music';

interface Props {
  task: TaskStatus | null;
  onScan: () => void;
  onScanWithPeaks: () => void;
  onGeneratePeaks: () => void;
}

export function TaskCenter({ task, onScan, onScanWithPeaks, onGeneratePeaks }: Props) {
  const progress = task?.total ? Math.min(100, Math.round(((task.processed ?? 0) / task.total) * 100)) : 0;
  const busy = task?.state === 'running';

  return (
    <section className="task-center">
      <div className="task-actions-grid">
        <button className="task-card action" onClick={onScan} disabled={busy}>
          <ScanSearch size={20} />
          <strong>Scanner la bibliotheque</strong>
          <span>Met a jour les titres, artistes, albums et statistiques locales.</span>
        </button>
        <button className="task-card action" onClick={onScanWithPeaks} disabled={busy}>
          <RefreshCcw size={20} />
          <strong>Scan + peaks</strong>
          <span>Relance le scan puis la generation complete des waveforms.</span>
        </button>
        <button className="task-card action" onClick={onGeneratePeaks} disabled={busy}>
          <AudioWaveform size={20} />
          <strong>Generer les peaks</strong>
          <span>Ne traite que les formes d'onde, sans rescanner la bibliotheque.</span>
        </button>
      </div>

      <section className="task-panel" aria-label="Etat des taches">
        <div className="task-header">
          <div>
            <strong>{task?.message ?? 'Aucune tache en cours'}</strong>
            <span>
              {task?.kind ? `${task.kind} • ${task.state}` : 'Le dernier etat de scan apparaitra ici.'}
            </span>
          </div>
          <span>{task?.processed ?? 0} / {task?.total ?? 0}</span>
        </div>
        <div className="task-progress">
          <div style={{ width: `${progress}%` }} />
        </div>
        <div className="task-meta">
          <span>Traites : {task?.processed ?? 0}</span>
          {typeof task?.generated === 'number' && <span>Generes : {task.generated}</span>}
          {typeof task?.skipped === 'number' && <span>Ignores : {task.skipped}</span>}
          {typeof task?.failed === 'number' && <span>Erreurs: {task.failed}</span>}
          {task?.currentLabel && <span className="task-current">{task.currentLabel}</span>}
        </div>
        {task?.error && <p className="task-error">{task.error}</p>}
        {task?.result?.errors?.length ? (
          <div className="task-errors">
            {task.result.errors.map((item, index) => (
              <article key={`${item.title}-${index}`}>
                <strong>{item.title}</strong>
                <span>{item.error}</span>
              </article>
            ))}
          </div>
        ) : null}
      </section>
    </section>
  );
}
