export const TRACK_ROW_HEIGHT = 64;

export function virtualRange(total: number, startPixel: number, endPixel: number, overscan = 8) {
  const start = Math.max(0, Math.min(total, Math.floor(Math.max(0, startPixel) / TRACK_ROW_HEIGHT) - overscan));
  const end = Math.max(start, Math.min(total, Math.ceil(Math.max(0, endPixel) / TRACK_ROW_HEIGHT) + overscan));
  return { start, end };
}
