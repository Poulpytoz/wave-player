# Wave Player for iPhone

Wave Player is an offline iPhone music player. React and TypeScript render in WKWebView; Swift provides the local library, file import, backup, waveforms and AVFoundation playback. The UI loads from `wave://local`, without a playback server. Existing imported audio and references remain in their current locations.

## Windows development

Install Node.js 24 and run `npm ci`, `npm run test`, `npm run typecheck`, `npm run build`. `npm run dev` starts the iOS UI preview with Vite; native operations require the iPhone app and are unavailable in a normal browser. No Mac is needed locally.

## IPA

The macOS GitHub Actions runner runs `ios/build-ipa.sh`: TypeScript check, Vite bundle, Swift ARM64 compilation, bundle checks, ad hoc signature and `WavePlayer.ipa`. The current workflow builds on `main` and allows manual dispatch; publication uses a GitHub Release. Install or update the IPA with SideStore. Keep the same signing identity and bundle identifier to update the existing app.

## Data and recovery

Use the app's local import and backup/restore controls. Export the library and retain a known working IPA before installing a changed build. A previous commit is `3b761ae`; the phase 1 changes are intended for a separate branch. Reverting code alone does not recover data changed on a phone. Keep the current app and its data until the new IPA has passed iPhone checks.

## Phase 1 checks

Run `npm ci`, `npm run typecheck`, `npm run build`; trigger the GitHub Actions IPA workflow on the development branch when available. On iPhone, update the existing app, launch in airplane mode, play local tracks, import a folder, inspect artwork and waveforms, add a favorite, export a backup and relaunch to verify persistence. Collect build logs and reproduce any failure before changing library or playback code.

The TypeScript tests cover search, sorting and differential bridge updates. GitHub Actions also compiles and runs a macOS Foundation test of the bounded diagnostic log. These checks do not replace testing the native library and playback on an iPhone.

In **Paramètres → Diagnostic**, use Afficher, Exporter or Effacer le journal. The journal is stored locally with a size limit and records event categories, error domain/code, app version and selected timings. It is not sent to a server and does not include source MP3 paths. Export it when reporting an import, playback or WebView failure.

Existing untracked NAS data, documentation and Docker files in a local checkout are intentionally left untouched; exclude them when staging an iOS-only commit.
