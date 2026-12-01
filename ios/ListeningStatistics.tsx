import { useState } from 'react';
import type { Track } from '../src/types/music';

export type DailyListening = Record<string, Record<string, { seconds: number; plays: number }>>;

function durationLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds > 0 ? '< 1 min' : '0 min';
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

export function ListeningStatistics({ daily, tracks }: { daily?: DailyListening; tracks: Map<string, Track> }) {
  const [period, setPeriod] = useState(7);
  const start = new Date();
  start.setDate(start.getDate() - period + 1);
  const cutoff = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map(value => String(value).padStart(2, '0')).join('-');
  const titles = new Map<string, { name: string; plays: number; seconds: number }>();
  const artists = new Map<string, { name: string; plays: number; seconds: number }>();
  let seconds = 0;
  let plays = 0;
  for (const [day, entries] of Object.entries(daily ?? {})) {
    if (day < cutoff) continue;
    for (const [id, stats] of Object.entries(entries)) {
      seconds += stats.seconds;
      plays += stats.plays;
      const track = tracks.get(id);
      if (!track) continue;
      for (const [ranking, key, name] of [[titles, id, track.title], [artists, track.artist, track.artist]] as const) {
        const row = ranking.get(key) ?? { name, plays: 0, seconds: 0 };
        row.plays += stats.plays;
        row.seconds += stats.seconds;
        ranking.set(key, row);
      }
    }
  }
  return <section className="offline-settings offline-statistics" aria-label="Statistiques d’écoute">
    <div className="offline-folder-nav">
      {[7, 30].map(days => <button key={days} aria-pressed={period === days} onClick={() => setPeriod(days)}>{days} jours</button>)}
    </div>
    {!daily ? <p>Chargement…</p> : seconds > 0 ? <>
      <p><strong>{durationLabel(seconds)}</strong> d’écoute · {plays} lecture(s) comptée(s)</p>
      {([[titles, 'Titres'], [artists, 'Artistes']] as const).map(([ranking, heading]) => {
        const rows = [...ranking.entries()]
          .sort(([, a], [, b]) => b.plays - a.plays || b.seconds - a.seconds).slice(0, 5);
        return rows.length > 0 && <div key={heading}>
          <strong>{heading}</strong>
          <ol>{rows.map(([key, row]) => <li key={key}><span>{row.name}</span><small>{row.plays} · {durationLabel(row.seconds)}</small></li>)}</ol>
        </div>;
      })}
    </> : <p>Aucune écoute enregistrée sur cette période. Le suivi commence avec cette version.</p>}
  </section>;
}
