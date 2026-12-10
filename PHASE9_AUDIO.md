# Phase 9 - audio engine migration plan

## Current behavior

- `LocalPlayer` owns the queue, playback state, Now Playing, remote commands, audio session and statistics.
- Ordinary playback uses `AVAudioPlayer`; EQ playback uses `EqualizedAudioPlayer` (`AVAudioEngine`, one `AVAudioPlayerNode`, EQ and limiter).
- Gapless scheduling and crossfade use two `AVAudioPlayer` instances and are disabled with EQ. ReplayGain currently sets playback volume through the active backend.
- Selection preparation runs off the main thread. The UI bridge accepts a request number; stale selection completions are ignored. Artwork must not gate audio readiness.
- iOS route and interruption notifications pause playback; optional headset reconnection can resume only for a matching device UID.

## Proposed isolated engine

1. Define a narrow backend interface for prepare, play, pause, seek, position, volume and finish notifications. Keep queue and listening statistics in `LocalPlayer`.
2. Introduce a separate experimental `AVAudioEngine` backend with two `AVAudioPlayerNode` instances feeding individual gain mixers, a shared EQ, limiter and output mixer. Decode and prepare the next local file off the main thread. Each scheduled segment carries a generation token so obsolete completions cannot advance the queue.
3. Use file sample frames and the node render clock for position. Apply ReplayGain per input before mixing and a limiter after mixing. Crossfade changes per input gains; Gapless schedules the next node at the outgoing render boundary. Preserve seek, segment repeat, remote controls and interruption behavior.
4. Choose the backend only at a track boundary, initially behind a local, opt-in setting. On preparation or engine failure, stop the experimental backend and reopen the same track and position with the existing backend. Do not change the library schema or audio files.
5. Keep the existing backend as the default until macOS compilation and real iPhone checks cover EQ, ReplayGain, Gapless and Crossfade together, long playback, rapid skips, Bluetooth disconnect/reconnect, calls, Siri and background playback. Compare startup delay, glitch count, battery and memory before changing the default.

## Rollback

Switch the experimental setting off and reopen the current track in the existing backend. The setting must not alter library data. Retain the previous IPA and a library export; an IPA downgrade is not assumed to reverse data changes.

## Current validation boundary

Windows checks cover TypeScript and the web bundle. GitHub Actions compiles the native IPA on macOS. Listening, route changes, timing and concurrent audio features require the iPhone. A successful build alone does not validate this engine design.
