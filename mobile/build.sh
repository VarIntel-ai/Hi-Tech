#!/bin/sh
# Builds the Android app (.apk) from the web app, and installs it on a running virtual or real phone.
#
#   mobile/build.sh dev       test build that may also use the server on this Mac (http://10.0.2.2:8081)
#   mobile/build.sh           normal test build (https servers only)
#   mobile/build.sh release   the build to share with staff: https only, signed with the release key
#                             (~/VarIntel-keys, see mobile/README.md), saved as mobile/dist/VarIntel-<version>.apk
#
# Steps: 1. build the web app (Docker)  2. copy it into the Android project (Docker)
#        3. build the .apk (Android Studio's own Java and Gradle, on the Mac)  4. install it if a phone is connected
set -eu
cd "$(dirname "$0")/.."
ROOT=$PWD
MODE=${1:-}
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"

echo "1/4 Building the web app…"
docker run --rm -v "$ROOT/frontend:/app" -v erp_mobile_fe_nm:/app/node_modules -w /app node:22-alpine \
  sh -c "[ -d node_modules/@capacitor/core ] || npm ci --silent --no-audit --no-fund; npx tsc -b && npx vite build --logLevel warn"
rm -rf mobile/www && cp -R frontend/dist mobile/www

echo "2/4 Copying it into the Android project…"
CAP_DEV=0
[ "$MODE" = "dev" ] && CAP_DEV=1
docker run --rm -e CAP_DEV=$CAP_DEV -v "$ROOT/mobile:/app" -w /app node:24-alpine \
  sh -c "[ -d node_modules ] || npm ci --silent --no-audit --no-fund; npx cap sync android" | grep -E "✔|error|warn" || true

echo "3/4 Building the .apk…"
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
mkdir -p mobile/dist
if [ "$MODE" = "release" ]; then
  # The app's version is written in two places; a mismatch would confuse the server's update check.
  VERSION=$(sed -n "s/^export const APP_VERSION = '\(.*\)'/\1/p" frontend/src/platform/version.ts)
  GRADLE_VERSION=$(sed -n 's/^ *versionName "\(.*\)"/\1/p' mobile/android/app/build.gradle)
  case "$GRADLE_VERSION" in
    "$VERSION"|"${VERSION%.0}") ;;
    *) echo "    APP_VERSION ($VERSION) in frontend/src/platform/version.ts and versionName ($GRADLE_VERSION) in mobile/android/app/build.gradle differ: make them the same"; exit 1 ;;
  esac
  (cd mobile/android && ./gradlew --quiet assembleRelease)
  APK=mobile/android/app/build/outputs/apk/release/app-release.apk
  OUT=mobile/dist/VarIntel-$VERSION.apk
else
  (cd mobile/android && ./gradlew --quiet assembleDebug)
  APK=mobile/android/app/build/outputs/apk/debug/app-debug.apk
  OUT=mobile/dist/erp-test.apk
fi
cp "$APK" "$OUT"
echo "    ready: $OUT"
if [ "$MODE" = "release" ]; then
  echo "    Share this file with staff. It is signed with the release key; keep ~/VarIntel-keys backed up."
  exit 0
fi

echo "4/4 Installing on a running phone…"
ADB="$ANDROID_HOME/platform-tools/adb"
if "$ADB" get-state >/dev/null 2>&1; then
  # A release build on the phone has a different signing key: remove it first (this clears the app's sign-in on that phone).
  "$ADB" install -r "$APK" >/dev/null 2>&1 || { "$ADB" uninstall ai.varintel.erp >/dev/null; "$ADB" install "$APK" >/dev/null; }
  # Test builds may reach the server on this Mac (Android 17 asks for this permission; see src/debug/AndroidManifest.xml).
  "$ADB" shell pm grant ai.varintel.erp android.permission.ACCESS_LOCAL_NETWORK 2>/dev/null || true
  "$ADB" shell am start -n ai.varintel.erp/.MainActivity >/dev/null && echo "    installed and opened"
else
  echo "    no phone running: start one in Android Studio (Device Manager → ▶) and run this again"
fi
