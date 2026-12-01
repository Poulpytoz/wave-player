import { useState } from 'react';

export type EqualizerSettings = { enabled: boolean; preamp: number; gains: number[] };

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
    || draft.gains.some((gain, index) => gain !== settings.gains[index]);
  return (
    <section className="offline-equalizer" aria-label="Égaliseur">
      <label className="offline-eq-toggle">
        <span>Activer l’égaliseur</span>
        <input type="checkbox" checked={draft.enabled}
          onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />
      </label>
      <div className="offline-eq-presets" aria-label="Préréglages">
        {Object.entries(presets).map(([name, preset]) => (
          <button key={name} onClick={() => setDraft({ enabled: true, ...preset })}>{name}</button>
        ))}
      </div>
      <div className="offline-eq-grid">
        <label>
          <span>Préampli</span>
          <input type="range" min={-18} max={6} value={draft.preamp}
            onChange={event => setDraft({ ...draft, preamp: Number(event.target.value) })} />
          <output>{draft.preamp} dB</output>
        </label>
        {frequencies.map((frequency, index) => (
          <label key={frequency}>
            <span>{frequency} Hz</span>
            <input type="range" min={-12} max={12} value={draft.gains[index]}
              onChange={event => {
                const gains = [...draft.gains];
                gains[index] = Number(event.target.value);
                setDraft({ ...draft, gains });
              }} />
            <output>{draft.gains[index]} dB</output>
          </label>
        ))}
      </div>
      <button disabled={!changed} onClick={() => onApply(draft)}>Appliquer l’égaliseur</button>
    </section>
  );
}
