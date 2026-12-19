#!/bin/sh
# Makes the app icon files for Android: old-style icons from mobile/assets/icon-only.svg (with @capacitor/assets),
# and the launcher icon from mobile/assets/android/*.xml (vectors).
# Run again after changing a drawing, then mobile/build.sh.
set -eu
cd "$(dirname "$0")"
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
docker run --rm -v "$PWD:/app" -w /app node:24-alpine sh -c "
  npm install --silent --no-audit --no-fund >/dev/null 2>&1
  node assets/render.mjs
  npx capacitor-assets generate --android \
    --iconBackgroundColor '#2547D0' --iconBackgroundColorDark '#2547D0' \
    2>&1 | tail -3
"
# The launcher icon itself is drawn as vectors (sharp at every size), copied over what the tool made.
RES=android/app/src/main/res
cp assets/android/ic_launcher_foreground.xml $RES/drawable-v24/ic_launcher_foreground.xml
cp assets/android/ic_launcher_background.xml $RES/drawable/ic_launcher_background.xml
cp assets/android/ic_launcher.xml $RES/mipmap-anydpi-v26/ic_launcher.xml
cp assets/android/ic_launcher.xml $RES/mipmap-anydpi-v26/ic_launcher_round.xml
rm -f $RES/mipmap-*/ic_launcher_foreground.png $RES/mipmap-*/ic_launcher_background.png
echo "icons and splash ready"
