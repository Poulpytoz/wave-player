import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Track } from '../types.js';
import { paths } from './store.js';
import { waveformBars, WAVEFORM_BAR_COUNT } from './waveform.js';

interface CompactWaveform {
  version: 1;
  sourceMtimeMs: number;
  bars: number[];
}

const compactPath = (id: string) => path.join(paths.peaksDir, `${id}.bars.json`);
const filling = new Map<string, Promise<CompactWaveform | null>>();

export async function writeWaveformJson(file: string, data: unknown) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data), 'utf8');
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function saveCompactWaveform(track: Track, samples: number[]) {
  const data: CompactWaveform = {
    version: 1,
    sourceMtimeMs: track.mtimeMs,
    bars: waveformBars(samples).map(value => Number(value.toPrecision(6)))
  };
  // The detailed peaks remain usable even when the compact cache cannot be written.
  await writeWaveformJson(compactPath(track.id), data).catch(() => undefined);
  return data;
}

async function readJson(file: string) {
  return fs.readFile(file, 'utf8').then(text => JSON.parse(text)).catch(() => null);
}

async function loadCompactWaveform(track: Track, detailed?: { sourceMtimeMs?: number; peaks?: unknown; data?: unknown }) {
  const cached = await readJson(compactPath(track.id)) as CompactWaveform | null;
  if (cached?.version === 1 && cached.sourceMtimeMs === track.mtimeMs
      && Array.isArray(cached.bars) && cached.bars.length === WAVEFORM_BAR_COUNT && cached.bars.every(Number.isFinite)) {
    return cached;
  }
  const raw = detailed ?? await readJson(path.join(paths.peaksDir, `${track.id}.json`));
  if (!raw || (raw.sourceMtimeMs != null && raw.sourceMtimeMs !== track.mtimeMs)) return null;
  const values = Array.isArray(raw) ? raw : raw.peaks ?? raw.data;
  const samples = Array.isArray(values?.[0]) ? values[0] : values;
  if (!Array.isArray(samples) || !samples.some(Number.isFinite)) return null;
  return saveCompactWaveform(track, samples);
}

export function getCompactWaveform(track: Track, detailed?: { sourceMtimeMs?: number; peaks?: unknown; data?: unknown }) {
  const key = `${track.id}:${track.mtimeMs}`;
  const existing = filling.get(key);
  if (existing) return existing;
  const pending = loadCompactWaveform(track, detailed).finally(() => filling.delete(key));
  filling.set(key, pending);
  return pending;
}
