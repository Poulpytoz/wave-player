import { readLocal, writeLocal } from './storage';

type Detail = Record<string, string | number | boolean | null>;

interface PlaybackEvent {
  at: string;
  event: string;
  detail: Detail;
}

const KEY = 'wave.playbackDiagnostics.v1';
const LIMIT = 80;
const subscribers = new Set<() => void>();

function readEvents(): PlaybackEvent[] {
  try {
    const stored: unknown = JSON.parse(readLocal(KEY) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored.slice(-LIMIT).filter(item => item && typeof item.at === 'string' && typeof item.event === 'string');
  } catch {
    return [];
  }
}

let events = readEvents();

function updateEvents(next: PlaybackEvent[]) {
  events = next;
  writeLocal(KEY, JSON.stringify(next));
  subscribers.forEach(notify => notify());
}

export function recordPlaybackEvent(event: string, detail: Detail = {}) {
  updateEvents([...events.slice(1 - LIMIT), { at: new Date().toISOString(), event, detail }]);
}

export const getPlaybackEvents = () => events;
export const clearPlaybackEvents = () => updateEvents([]);
export function subscribeToPlaybackEvents(notify: () => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}
