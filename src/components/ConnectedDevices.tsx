import { useEffect, useState } from 'react';
import { MonitorSmartphone, RefreshCcw } from 'lucide-react';
import { getConnectedDevices, revokeDevice, type ConnectedDevice } from '../lib/api';

export function ConnectedDevices({ onCurrentRevoked }: { onCurrentRevoked: () => Promise<void> }) {
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = async () => {
    setBusy(true); setError('');
    try { setDevices(await getConnectedDevices()); }
    catch { setError('Impossible de charger les appareils. Vérifie ta connexion.'); }
    finally { setBusy(false); }
  };
  useEffect(() => { void refresh(); }, []);
  const revoke = async (device: ConnectedDevice) => {
    setBusy(true); setError('');
    try {
      const result = await revokeDevice(device.id);
      if (result.current) await onCurrentRevoked();
      else setDevices(current => current.filter(item => item.id !== device.id));
    } catch { setError('Impossible de révoquer cet appareil. Réessaie.'); }
    finally { setBusy(false); }
  };
  const date = (value: string | null) => value ? new Date(value).toLocaleString('fr-FR') : 'Non renseignée';
  return (
    <section className="folder-manager devices-manager" aria-label="Appareils connectés">
      <div className="folder-form">
        <h2>Appareils connectés</h2>
        <button onClick={() => void refresh()} disabled={busy}><RefreshCcw size={17} /> Actualiser</button>
      </div>
      <p>Révoquer un appareil lui demandera de se reconnecter. Un appareil peut apparaître plusieurs fois s’il utilise plusieurs navigateurs.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {busy && !devices.length && <p>Chargement des appareils…</p>}
      <div className="folder-list">
        {devices.map(device => (
          <article className="folder-row device-row" key={device.id}>
            <MonitorSmartphone size={22} aria-hidden="true" />
            <div className="device-details">
              <strong>{device.name}{device.current ? ' · Cet appareil' : ''}</strong>
              <small>Connexion : {date(device.createdAt)}</small>
              <small>Dernière activité : {date(device.lastSeenAt)}</small>
            </div>
            <button onClick={() => void revoke(device)} disabled={busy}>Révoquer cet appareil</button>
          </article>
        ))}
      </div>
      <p>La dernière activité est mise à jour environ une fois par minute. Un morceau déjà chargé peut continuer à jouer après révocation ; les nouvelles requêtes sont refusées.</p>
    </section>
  );
}
