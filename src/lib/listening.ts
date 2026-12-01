/** Accumulate playback, excluding pauses and seeks. One qualification per cycle. */
export class ListeningCycle {
  seconds = 0;
  private position = 0;
  private timestamp = 0;
  private recorded = false;

  start(position: number, timestamp: number) {
    this.seconds = 0;
    this.recorded = false;
    this.rebase(position, timestamp);
  }

  rebase(position: number, timestamp: number) {
    this.position = position;
    this.timestamp = timestamp;
  }

  tick(position: number, timestamp: number, playing: boolean, rate = 1) {
    const progress = position - this.position;
    const elapsed = Math.max(0, (timestamp - this.timestamp) / 1000);
    if (playing && progress > 0 && progress <= elapsed * rate + 0.5) {
      this.seconds += Math.min(progress, elapsed * rate);
    }
    this.rebase(position, timestamp);
  }

  qualify(duration: number) {
    const threshold = Math.min(30, Math.max(1, duration * 0.35));
    if (this.recorded || this.seconds < threshold) return false;
    this.recorded = true;
    return true;
  }
}
