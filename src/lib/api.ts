import type { AccessContext, LibraryFolder, LibraryResponse, ListeningTrackStats, TaskStatus, Track, TrackMarkers } from '../types/music';
import { readLocal, writeLocal } from './storage';
import { waveformBars, WAVEFORM_BAR_COUNT } from './waveform';

const SESSION_KEY = 'wave.session.v1';
let sessionActive = readLocal(SESSION_KEY) === 'active';
// Discard the legacy permanent secret. A fresh login creates an HttpOnly session.
writeLocal('wave.authToken', null);

export class ApiError extends Error {
  constructor(public status: number, public body: string) {
    super(body);
    this.name = 'ApiError';
  }
}

export function getToken() {
  return sessionActive ? 'session' : '';
}

export function forgetSession() {
  sessionActive = false;
  writeLocal(SESSION_KEY, null);
}

export async function setToken(token: string) {
  const response = await fetch('/api/session', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { Authorization: `Bearer ${token}`, 'X-Wave-Request': '1' }
  });
  if (!response.ok) throw new ApiError(response.status, 'Connexion refusee');
  sessionActive = true;
  writeLocal(SESSION_KEY, 'active');
}

export async function clearToken() {
  const response = await fetch('/api/session', {
    method: 'DELETE', credentials: 'same-origin', headers: { 'X-Wave-Request': '1' }
  });
  if (!response.ok) throw new ApiError(response.status, 'Deconnexion impossible');
  forgetSession();
}

export function isUnauthorizedError(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('X-Wave-Request', '1');
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { ...init, headers, credentials: 'same-origin' });
  if (!response.ok) {
    throw new ApiError(response.status, await response.text());
  }
  return response.json() as Promise<T>;
}

export function getLibrary(query = '') {
  const search = query ? `?q=${encodeURIComponent(query)}` : '';
  return api<LibraryResponse>(`/api/library${search}`);
}

export function getTracks(query = '') {
  const search = query ? `?q=${encodeURIComponent(query)}` : '';
  return api<Track[]>(`/api/tracks${search}`);
}

export function getAccessContext() {
  return api<AccessContext>('/api/access-context');
}

export interface ConnectedDevice {
  id: string;
  name: string;
  createdAt: string | null;
  lastSeenAt: string | null;
  current: boolean;
}

export const getConnectedDevices = () => api<ConnectedDevice[]>('/api/devices');
export const revokeDevice = (id: string) => api<{ current: boolean }>(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });

export function rescanLibrary(options: { generatePeaks?: boolean; forcePeaks?: boolean } = {}) {
  return api<{ accepted: true; task: TaskStatus }>(`/api/scan${options.generatePeaks ? '?peaks=true' : ''}`, {
    method: 'POST',
    body: JSON.stringify({ generatePeaks: options.generatePeaks, forcePeaks: options.forcePeaks })
  });
}

export function generatePeaks(options: { force?: boolean } = {}) {
  return api<{ accepted: true; task: TaskStatus }>('/api/peaks', {
    method: 'POST',
    body: JSON.stringify({ force: options.force })
  });
}


export function getCurrentTask() {
  return api<TaskStatus>('/api/tasks/current');
}

export function setFavorite(trackId: string, favorite: boolean) {
  return api<string[]>(`/api/favorites/${trackId}`, {
    method: 'PUT',
    body: JSON.stringify({ favorite })
  });
}

export function addLibraryFolder(path: string, name?: string) {
  return api<LibraryFolder>('/api/library-folders', {
    method: 'POST',
    body: JSON.stringify({ path, name })
  });
}

export function updateLibraryFolder(id: string, patch: Partial<Pick<LibraryFolder, 'name' | 'enabled'>>) {
  return api<LibraryFolder>(`/api/library-folders/${id}`, {
    method: 'PUT',
    body: JSON.stringify(patch)
  });
}

export async function deleteLibraryFolder(id: string) {
  const headers = new Headers();
  headers.set('X-Wave-Request', '1');
  const response = await fetch(`/api/library-folders/${id}`, { method: 'DELETE', headers, credentials: 'same-origin' });
  if (!response.ok) throw new ApiError(response.status, await response.text());
}

export function recordListening(trackId: string, seconds: number) {
  return api<ListeningTrackStats>('/api/listening', {
    method: 'POST',
    body: JSON.stringify({ trackId, seconds })
  });
}

export function updateTrackMarkers(trackId: string, start?: number, end?: number) {
  return api<TrackMarkers | null>(`/api/tracks/${trackId}/markers`, {
    method: 'PUT',
    body: JSON.stringify({ start, end })
  });
}

const waveformCache = new Map<string, { bars: number[]; expires: number }>();
const waveformRequests = new Map<string, Promise<number[] | null>>();
const WAVEFORM_CACHE_LIMIT = 40;
const WAVEFORM_CACHE_MS = 5 * 60_000;

export function getCachedWaveformBars(url: string): number[] | undefined {
  const entry = waveformCache.get(url);
  if (entry && entry.expires > Date.now()) return entry.bars;
  waveformCache.delete(url);
}

export function getWaveformBars(url: string): Promise<number[] | null> {
  const cached = getCachedWaveformBars(url);
  if (cached) return Promise.resolve(cached);
  const pending = waveformRequests.get(url);
  if (pending) return pending;
  const request = fetchWaveformBars(url).then(bars => {
    if (bars) {
      waveformCache.set(url, { bars, expires: Date.now() + WAVEFORM_CACHE_MS });
      if (waveformCache.size > WAVEFORM_CACHE_LIMIT) {
        const oldest = waveformCache.keys().next();
        if (!oldest.done) waveformCache.delete(oldest.value);
      }
    }
    return bars;
  }).finally(() => waveformRequests.delete(url));
  waveformRequests.set(url, request);
  return request;
}

async function fetchWaveformBars(url: string): Promise<number[] | null> {
  const peaksUrl = new URL(url, window.location.origin);
  if (peaksUrl.origin !== window.location.origin) throw new Error('External peaks URL rejected');
  peaksUrl.searchParams.delete('token');
  peaksUrl.searchParams.set('v', 'rms-2');
  peaksUrl.searchParams.set('bars', String(WAVEFORM_BAR_COUNT));
  const response = await fetch(peaksUrl, {
    cache: 'no-cache',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) return null;
  const json = await response.json();
  if (Array.isArray(json?.bars) && json.bars.length === WAVEFORM_BAR_COUNT && json.bars.every(Number.isFinite)) return json.bars;
  const raw = Array.isArray(json) ? json : json?.peaks ?? json?.data;
  const samples = Array.isArray(raw?.[0]) ? raw[0] : raw;
  return Array.isArray(samples) && samples.some(Number.isFinite) ? waveformBars(samples) : null;
}

export function withAuthUrl(url: string) {
  const safe = new URL(url, window.location.origin);
  if (safe.origin !== window.location.origin) throw new Error('External media URL rejected');
  safe.searchParams.delete('token');
  return safe.pathname + safe.search + safe.hash;
}
