import { useEffect, type RefObject } from 'react';
import { recordPlaybackEvent } from '../lib/playback-diagnostics';

const AUDIO_EVENTS = ['loadstart', 'play', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'error'];

export function usePlaybackDiagnostics(audioRef: RefObject<HTMLAudioElement | null>, audioVersion: number) {
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const logAudio = (event: Event) => {
      recordPlaybackEvent(`audio.${event.type}`, {
        position: Math.round(audio.currentTime * 10) / 10,
        readyState: audio.readyState,
        errorCode: audio.error?.code ?? null
      });
    };
    for (const event of AUDIO_EVENTS) audio.addEventListener(event, logAudio);
    return () => {
      for (const event of AUDIO_EVENTS) audio.removeEventListener(event, logAudio);
    };
  }, [audioRef, audioVersion]);

  useEffect(() => {
    const logVisibility = () => recordPlaybackEvent('app.visibility', { state: document.visibilityState });
    const session = navigator.audioSession;
    const logSession = () => recordPlaybackEvent('system.audio-session', { state: session?.state ?? 'unknown' });
    document.addEventListener('visibilitychange', logVisibility);
    session?.addEventListener?.('statechange', logSession);
    return () => {
      document.removeEventListener('visibilitychange', logVisibility);
      session?.removeEventListener?.('statechange', logSession);
    };
  }, []);
}
