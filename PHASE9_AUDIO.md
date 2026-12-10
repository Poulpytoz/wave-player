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


## Experimental implementation on `phase9/unified-audio`

The two-deck `UnifiedAudioPlayer` shares a mixer, EQ and limiter. It is selected only when **Tester le moteur audio expérimental** is enabled in Audio settings; the setting is off by default. It queues the next local file on the same player node for Gapless, or uses the second player node with an overlap timer for Crossfade. The existing playback implementation remains the fallback if the experimental engine fails to open a file; the diagnostic log records the failure.

Switching the setting reopens the current track at its position with the selected backend. Turning it off is the immediate runtime rollback. Both branches retain the same bundle identifier and local library. No source audio file or library schema is changed by this experiment.

### Real iPhone gate before promoting the engine

- Install the test IPA over the existing app; export the library first. Keep the prior IPA.
- With the setting off, confirm playback, pause, lock screen, background, seek, shuffle history, EQ, ReplayGain and normal Gapless/Crossfade.
- Enable the experimental setting during playback. Confirm the track continues from approximately the same position; then repeat while paused.
- Test short and long MP3s, mono and stereo, varied sample rates, corrupted or unavailable files, 50 rapid skips and a 2-hour continuous session.
- Test EQ + ReplayGain + limiter with Gapless enabled. Listen at each boundary and check the displayed track, elapsed time and queue.
- Test EQ + ReplayGain + limiter with 2-second and 8-second Crossfade, manual Previous/Next fades and shuffle.
- Test wired and Bluetooth headphones, disconnect/reconnect, calls, Siri and lock-screen media controls. Confirm no unintended speaker resume.
- Export diagnostics after any failure. Turn the experimental setting off and verify the current track and position remain available with the old backend.

An IPA build validates syntax and packaging, not audio timing, audible gaps, battery use or route behavior. Keep the experimental backend off by default until the device checks and before/after timing measurements pass.
