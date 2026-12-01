// Average the energy in each time window instead of keeping its loudest transient.
// Max pooling makes heavily mastered music look like a solid rectangle.
export const WAVEFORM_BAR_COUNT = 240;

export function waveformBars(samples: number[], count = WAVEFORM_BAR_COUNT): number[] {
  return Array.from({ length: count }, (_, index) => {
    const start = index * samples.length / count;
    const end = (index + 1) * samples.length / count;
    let energy = 0;
    let weight = 0;
    for (let i = Math.floor(start); i < Math.ceil(end); i++) {
      const sample = samples[i];
      if (!Number.isFinite(sample)) continue;
      const overlap = Math.min(end, i + 1) - Math.max(start, i);
      energy += sample * sample * overlap;
      weight += overlap;
    }
    return weight ? Math.sqrt(energy / weight) : 0;
  });
}
