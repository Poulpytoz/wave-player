# Wave Player: permanent constraints

- This repository targets the iPhone app only. Playback and library management must work offline with local files.
- Preserve the existing React/TypeScript, WKWebView, Swift and AVFoundation architecture, UI, bundle identifier `fr.waveplayer.offline`, minimum iOS version, SideStore upgrade path and GitHub Actions macOS IPA build.
- Keep `wave://local` assets and the WKWebView network restrictions. Never add a server dependency for playback.
- Preserve existing library data, imported file references, favorites, playlists, statistics, backups, artwork and waveforms. Do not silently modify or delete source MP3s or introduce global duplicate scanning.
- Do not change the audio engine and library storage together. Separate later migration and performance work from the iOS-only cleanup.
- Before edits, inspect Git status and dependencies. Preserve user changes. Use a dedicated branch and reversible commits where Git write access permits. Never reset, clean or force push automatically.
- On Windows, run npm checks and Vite build. The native IPA requires a macOS GitHub Actions runner; actual playback and upgrade checks require an iPhone. Report exactly what was tested.
- Phase 1 covers only the removal of the obsolete server/PWA and its exclusive dependencies. Subsequent phases require a separate validation.
