#!/bin/zsh
# Builds Portfolio Tracker.app in this project's folder from tools/launcher.swift and the ingot image,
# and copies it to /Applications.   tools/build-app.sh [--no-install]
# Needs the Swift compiler (Xcode's command line tools) and uv (https://docs.astral.sh/uv/) for the icon.
set -e
cd "$(dirname "$0")/.."
APP="Portfolio Tracker.app"
TMP="$(mktemp -d)"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$TMP/ingot.iconset"

# the icon: the ingot, large, on a full square plate, at every size the Dock asks for
uv run --offline --python 3.12 --with pillow python -I - "$TMP/ingot.iconset" <<'PY'
import sys
from PIL import Image
out = sys.argv[1]
small = Image.open('ui/wada/ingot.png').convert('RGBA').resize((16, 16), Image.NEAREST)
small = small.crop(small.getbbox())                      # the ingot alone, without the empty pixels round it
side = max(small.size)
art16 = Image.new('RGBA', (side, side), (0, 0, 0, 0))    # squared, so it is not stretched
art16.paste(small, ((side - small.width) // 2, (side - small.height) // 2))
# Since macOS 26 the Dock shrinks any icon that is not a full square onto a grey plate of its own.
# So the icon is a full square of one dark colour (the Dock rounds its corners) with the ingot
# large on it: that is as big as the Dock will draw it.
PLATE = (24, 22, 30, 255)
for size in (16, 32, 128, 256, 512):
    for scale in (1, 2):
        px = size * scale
        inner = max(12, px * 26 // 32)
        im = Image.new('RGBA', (px, px), PLATE)
        art = art16.resize((inner, inner), Image.NEAREST)
        im.paste(art, ((px - inner) // 2, (px - inner) // 2), art)
        im.save(f"{out}/icon_{size}x{size}{'@2x' if scale == 2 else ''}.png")
PY
iconutil -c icns "$TMP/ingot.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Portfolio Tracker</string>
  <key>CFBundleDisplayName</key><string>Portfolio Tracker</string>
  <key>CFBundleIdentifier</key><string>local.portfolio-tracker.launcher</string>
  <key>CFBundleVersion</key><string>3</string>
  <key>CFBundleShortVersionString</key><string>1.2</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>portfolio-tracker</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# the launcher names this folder: the copy compiled has its path written in
ROOT_ESC="$(pwd | sed 's/[\\&|"]/\\&/g')"
sed "s|__ROOT__|$ROOT_ESC|" tools/launcher.swift > "$TMP/launcher.swift"
swiftc -O "$TMP/launcher.swift" -o "$APP/Contents/MacOS/portfolio-tracker"
codesign --force -s - "$APP"
rm -rf "$TMP"
echo "built $APP"
if [ "$1" != "--no-install" ]; then
  rm -rf "/Applications/$APP"
  cp -R "$APP" /Applications/
  touch "/Applications/$APP"
  echo "copied to /Applications"
fi
