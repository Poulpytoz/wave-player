#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npx --no-install tsc -p ios/tsconfig.json
npx --no-install vite build --config vite.ios.config.ts

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/Payload/WavePlayer.app"
mkdir -p "$app/Web"
cp ios/Info.plist "$app/Info.plist"
cp -R dist/ios/. "$app/Web/"
sips -z 120 120 public/icons/icon-512.png --out "$app/WaveIcon60@2x.png" >/dev/null
sips -z 180 180 public/icons/icon-512.png --out "$app/WaveIcon60@3x.png" >/dev/null

if [[ -n "${GITHUB_RUN_NUMBER:-}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $GITHUB_RUN_NUMBER" "$app/Info.plist"
fi

sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
xcrun --sdk iphoneos swiftc -swift-version 5 -parse-as-library -O \
  -sdk "$sdk" -target arm64-apple-ios16.0 \
  -lsqlite3 -o "$app/WavePlayer" ios/DiagnosticLog.swift ios/SQLiteLibrary.swift ios/LocalLibrary.swift ios/ReplayGain.swift ios/EqualizedAudioPlayer.swift ios/UnifiedAudioPlayer.swift ios/LocalPlayer.swift ios/WaveApp.swift

plutil -lint "$app/Info.plist"
test "$(xcrun lipo -archs "$app/WavePlayer")" = "arm64"
xcrun vtool -show-build "$app/WavePlayer" | grep -Eq 'platform[[:space:]]+IOS$'
test -s "$app/Web/index.html"
grep -q '<script defer src=' "$app/Web/index.html"
grep -q '<link rel="stylesheet"' "$app/Web/index.html"
test ! -e "$app/embedded.mobileprovision"

# Give the bundle an ad-hoc signature that SideStore can replace.
codesign --force --sign - "$app"
codesign --verify --strict "$app"

output="$PWD/dist/ipa/WavePlayer.ipa"
mkdir -p "$(dirname "$output")"
rm -f "$output"
(cd "$stage" && zip -q -r "$output" Payload)
unzip -tq "$output"
unzip -Z1 "$output" | grep -Fx 'Payload/WavePlayer.app/WavePlayer'
