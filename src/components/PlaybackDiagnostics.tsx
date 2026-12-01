import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { clearPlaybackEvents, getPlaybackEvents, subscribeToPlaybackEvents } from '../lib/playback-diagnostics';

interface Props {
  audio: HTMLAudioElement | null;
  title: string | undefined;
  error: string;
  equalizer: string;
  onClose: () => void;
}

export function PlaybackDiagnostics({ audio, title, error, equalizer, onClose }: Props) {
  const panel = useRef<HTMLElement>(null);
  const events = useSyncExternalStore(subscribeToPlaybackEvents, getPlaybackEvents, getPlaybackEvents);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'start' });
  }, []);
  const session = 'mediaSession' in navigator ? navigator.mediaSession : null;
  const report = {
    version: 'ios-music-session-5',
    https: window.isSecureContext,
    mediaSession: Boolean(session),
    mediaMetadata: typeof MediaMetadata !== 'undefined',
    audioSession: navigator.audioSession?.type ?? 'indisponible',
    audioSessionState: navigator.audioSession?.state ?? null,
    equalizer,
    visibility: document.visibilityState,
    track: title,
    systemTitle: session?.metadata?.title ?? null,
    systemArtwork: session?.metadata?.artwork?.length ?? 0,
    systemPlayback: session?.playbackState ?? null,
    loop: audio?.loop,
    paused: audio?.paused,
    ended: audio?.ended,
    position: audio ? Math.round(audio.currentTime) : null,
    mediaError: audio?.error?.code ?? null,
    error
  };
  async function copyReport() {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ ...report, events }, null, 2));
      setCopyStatus('Diagnostic copié.');
    } catch {
      setCopyStatus('Impossible de copier le diagnostic.');
    }
  }

  return <section ref={panel} tabIndex={-1} className="playback-diagnostics" aria-labelledby="playback-diagnostic-title">
    <h2 id="playback-diagnostic-title">Diagnostic de lecture</h2>
    <div className="diagnostic-actions">
      <button type="button" onClick={() => void copyReport()}>Copier le diagnostic</button>
      <button type="button" onClick={clearPlaybackEvents} disabled={!events.length}>Effacer le journal</button>
      <button type="button" onClick={onClose}>Fermer</button>
    </div>
    {copyStatus && <p role="status">{copyStatus}</p>}
    <p>Les commandes natives de l’iPhone se lisent dans les événements audio du journal.</p>
    <details>
      <summary>État du lecteur</summary>
      <pre>{JSON.stringify(report, null, 2)}</pre>
    </details>
    <ol className="diagnostic-events" aria-label="Événements récents">
      {[...events].reverse().map((entry, index) => (
        <li key={`${entry.at}-${events.length - index}`}>
          <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString('fr-FR')}</time>
          <strong>{entry.event}</strong>
          <span>{Object.entries(entry.detail ?? {}).map(([key, value]) => `${key}=${value ?? '–'}`).join(' · ')}</span>
        </li>
      ))}
    </ol>
  </section>;
}
