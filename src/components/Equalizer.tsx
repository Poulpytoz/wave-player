import { EQ_BANDS, EQ_LIMIT, EQ_PRESETS, type EqualizerControls } from '../hooks/useEqualizer';

export function Equalizer({ supported, status, error, gains, onToggle, onGains }: EqualizerControls) {
  const preset = EQ_PRESETS.find(item => item.gains.every((gain, index) => gain === gains[index]));

  return (
    <fieldset className="equalizer">
      <legend>Égaliseur</legend>
      {supported ? (
        <>
          <div className="equalizer-actions">
            <button type="button" aria-pressed={status === 'on'} aria-label="Activer ou désactiver l’égaliseur" onClick={onToggle} disabled={status === 'starting'}>
              {status === 'on' ? 'Désactiver' : status === 'starting' ? 'Activation…' : 'Activer'}
            </button>
            <label>
              Préréglage
              <select value={preset?.id ?? 'custom'} onChange={event => {
                const next = EQ_PRESETS.find(item => item.id === event.target.value);
                if (next) onGains(next.gains);
              }}>
                <option value="custom" disabled>Personnalisé</option>
                {EQ_PRESETS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          </div>
          {error && <p role="status">{error}</p>}
          <div className="equalizer-bands">
            {EQ_BANDS.map((band, index) => {
              const gain = gains[index];
              const value = `${gain > 0 ? '+' : ''}${gain} dB`;
              return (
                <label key={band.frequency} className="equalizer-band">
                  <span>{band.label}</span>
                  <input
                    type="range"
                    min={-EQ_LIMIT}
                    max={EQ_LIMIT}
                    step={1}
                    value={gain}
                    aria-label={`${band.name}, ${band.label}`}
                    aria-valuetext={value}
                    onChange={event => onGains(gains.map((item, i) => i === index ? event.target.valueAsNumber : item))}
                  />
                  <span className="equalizer-gain">{value}</span>
                </label>
              );
            })}
          </div>
        </>
      ) : <p>Égaliseur indisponible dans ce navigateur.</p>}
    </fieldset>
  );
}
