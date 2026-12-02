import { useState } from 'react';

export type EqualizerSettings = {
  enabled: boolean;
  preamp: number;
  gains: number[];
  toneEnabled?: boolean;
  bass?: number;
  treble?: number;
  limiter?: boolean;
};

const frequencies = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
const presets = {
  Plat: { preamp: 0, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  Basses: { preamp: -6, gains: [5, 6, 4, 2, 0, 0, 0, 0, 0, 0] },
  Voix: { preamp: -5, gains: [-4, -3, -2, 0, 2, 4, 5, 2, 0, -1] },
  Électronique: { preamp: -6, gains: [5, 5, 3, 0, -2, -1, 2, 3, 4, 4] },
};

export function EqualizerPanel({ settings, onApply }: {
  settings: EqualizerSettings;
  onApply: (value: EqualizerSettings) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const changed = draft.enabled !== settings.enabled || draft.preamp !== settings.preamp
    || draft.gains.some((gain, index) => gain !== settings.gains[index])
    || draft.toneEnabled !== settings.toneEnabled || draft.bass !== settings.bass
    || draft.treble !== settings.treble || draft.limiter !== settings.limiter;
  const curve = draft.gains.map((gain, index) =>
    `${index * 36},${30 - Math.max(-18, Math.min(18, draft.preamp + gain)) * 1.5}`).join(' ');
  return (
    <section className="offline-equalizer" aria-label="Égaliseur">
      <label className="offline-eq-toggle">
        <span>Activer l’égaliseur</span>
        <input type="checkbox" checked={draft.enabled}
          onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />
      </label>
      <div className="offline-eq-presets" aria-label="Préréglages">
        {Object.entries(presets).map(([name, preset]) => (
          <button key={name} type="button" onClick={() => setDraft({ ...draft, enabled: true, ...preset })}>{name}</button>
        ))}
      </div>
      <div className="offline-eq-grid">
        <label>
          <span>Préampli</span>
          <input type="range" min={-18} max={6} step={0.1} value={draft.preamp}
            onChange={event => setDraft({ ...draft, preamp: Number(event.target.value) })} />
          <output>{draft.preamp} dB</output>
        </label>
        {frequencies.map((frequency, index) => (
          <label key={frequency}>
            <span>{frequency} Hz</span>
            <input type="range" min={-12} max={12} step={0.1} value={draft.gains[index]}
              onChange={event => {
                const gains = [...draft.gains];
                gains[index] = Number(event.target.value);
                setDraft({ ...draft, gains });
              }} />
            <output>{draft.gains[index]} dB</output>
          </label>
        ))}
      </div>
      <svg className="offline-eq-curve" viewBox="0 0 324 60" preserveAspectRatio="none" role="img"
        aria-label="Aperçu des gains de l’égaliseur">
        <path d="M0 30H324" stroke="currentColor" opacity=".3" />
        <polyline points={curve} fill="none" stroke="#a7c7ff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <label className="offline-eq-toggle">
        <span>Contrôle de tonalité</span>
        <input type="checkbox" checked={draft.toneEnabled ?? false}
          onChange={event => setDraft({ ...draft, toneEnabled: event.target.checked, enabled: event.target.checked || draft.enabled })} />
      </label>
      <div className="offline-eq-tone">
        {([['bass', 'Basses'], ['treble', 'Aigus']] as const).map(([field, label]) => <label key={field}>
          <span>{label}</span>
          <input type="range" min={-12} max={12} step={0.1} disabled={!draft.toneEnabled} value={draft[field] ?? 0}
            onChange={event => setDraft({ ...draft, [field]: Number(event.target.value) })} />
          <output>{draft[field] ?? 0} dB</output>
        </label>)}
      </div>
      <label className="offline-eq-toggle">
        <span>Limiteur</span>
        <input type="checkbox" checked={draft.limiter ?? false}
          onChange={event => setDraft({ ...draft, limiter: event.target.checked, enabled: event.target.checked || draft.enabled })} />
      </label>
      <button type="button" disabled={!changed} onClick={() => onApply(draft)}>Appliquer l'égaliseur</button>
    </section>
  );
}
