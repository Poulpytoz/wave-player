import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LibraryIndex, Track } from '../types.js';
import { paths, readLibrary, updateLibrary } from './store.js';
import { allowedTrackPath } from './music-paths.js';
import { getCompactWaveform, saveCompactWaveform, writeWaveformJson } from './compact-waveform.js';

export interface PeakGenerationResult {
  generated: number;
  skipped: number;
  failed: Array<{ trackId: string; title: string; error: string }>;
}

interface PeaksProgress {
  total: number;
  processed: number;
  generated: number;
  skipped: number;
  failed: number;
  currentTrackId?: string;
  currentTitle?: string;
}

// Decode incrementally: only a short PCM block is held in memory, never the full song.
function audioEnergy(source: string) {
  return new Promise<number[]>((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_COMMAND ?? 'ffmpeg', [
      '-v', 'error', '-i', source, '-vn', '-ac', '1', '-ar', '8000',
      '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const peaks: number[] = [];
    let remainder = Buffer.alloc(0);
    let energy = 0;
    let count = 0;
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const data = Buffer.concat([remainder, chunk]);
      const length = data.length - data.length % 4;
      for (let offset = 0; offset < length; offset += 4) {
        const sample = data.readFloatLE(offset);
        energy += sample * sample;
        count++;
        if (count === 400) {
          peaks.push(Math.sqrt(energy / count));
          energy = 0;
          count = 0;
        }
      }
      remainder = Buffer.from(data.subarray(length));
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(stderr || 'Audio analysis failed'));
      if (count) peaks.push(Math.sqrt(energy / count));
      if (!peaks.length) return reject(new Error('No decoded audio samples'));
      resolve(peaks);
    });
  });
}

async function writePeaks(track: Track, force: boolean) {
  const library = await readLibrary();
  const folder = library.libraryFolders.find(folder => folder.id === track.libraryFolderId);
  if (!folder) throw new Error('Unknown music folder');
  await allowedTrackPath(track.path, folder.path);
  await fs.mkdir(paths.peaksDir, { recursive: true });
  const out = path.join(paths.peaksDir, `${track.id}.json`);
  if (!force) {
    const existing = await fs.readFile(out, 'utf8').then(text => JSON.parse(text)).catch(() => null);
    if (existing?.version === 2 && existing?.analysis === 'rms-50ms' && existing.sourceMtimeMs === track.mtimeMs) {
      if (await getCompactWaveform(track, existing)) return 'skipped' as const;
    }
  }
  const peaks = await audioEnergy(track.path);
  await writeWaveformJson(out, { version: 2, analysis: 'rms-50ms', sourceMtimeMs: track.mtimeMs, duration: track.duration, peaks });
  await saveCompactWaveform(track, peaks);
  return 'generated' as const;
}

export async function generatePeaksForLibrary(options: {
  force?: boolean;
  library?: LibraryIndex;
  onProgress?: (progress: PeaksProgress) => void;
} = {}) {
  const library = options.library ?? await readLibrary();
  const result: PeakGenerationResult = { generated: 0, skipped: 0, failed: [] };
  const analyzedMtimes = new Map<string, number>();

  for (const [index, track] of library.tracks.entries()) {
    try {
      const status = await writePeaks(track, Boolean(options.force));
      if (status === 'generated') result.generated += 1;
      else result.skipped += 1;
      analyzedMtimes.set(track.id, track.mtimeMs);
    } catch (error) {
      result.failed.push({
        trackId: track.id,
        title: track.title,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    options.onProgress?.({
      total: library.tracks.length,
      processed: index + 1,
      generated: result.generated,
      skipped: result.skipped,
      failed: result.failed.length,
      currentTrackId: track.id,
      currentTitle: track.title
    });
  }

  const updatedLibrary = await updateLibrary(current => ({
    ...current,
    generatedAt: new Date().toISOString(),
    tracks: current.tracks.map(track => !track.hasPeaks && analyzedMtimes.get(track.id) === track.mtimeMs
      ? { ...track, hasPeaks: true }
      : track)
  }));
  return { ...result, library: updatedLibrary };
}
