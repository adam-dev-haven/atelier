#!/bin/bash
# Builds Atelier.app — self-contained, ad-hoc signed. Needs the Command Line Tools and Bun (for the web tests).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
APP="$ROOT/Atelier.app"
# an untracked .bundle-id overrides the identifier (it also names the Keychain item and the settings domain)
BUNDLE_ID="$(cat .bundle-id 2>/dev/null || echo app.atelier.mac)"

echo "==> Building"
swift build -c release --arch arm64
BIN="$ROOT/.build/release/Atelier"

echo "==> Self-test"
"$BIN" --selftest
bun tools/test.js "${BOOK_DIR:-}"

echo "==> Icon"
rm -rf .build/AppIcon.iconset
"$BIN" --iconset .build/AppIcon.iconset
iconutil -c icns .build/AppIcon.iconset -o .build/AppIcon.icns

echo "==> Assembling bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Atelier"
# the interface ships inside the bundle; the preview sample (a copy of a real chapter) never does
cp .build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
rsync -a --exclude sample "$ROOT/web/" "$APP/Contents/Resources/web/"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>               <string>Atelier</string>
    <key>CFBundleDisplayName</key>        <string>Atelier</string>
    <key>CFBundleExecutable</key>         <string>Atelier</string>
    <key>CFBundleIdentifier</key>         <string>$BUNDLE_ID</string>
    <key>CFBundlePackageType</key>        <string>APPL</string>
    <key>CFBundleShortVersionString</key> <string>0.1</string>
    <key>CFBundleVersion</key>            <string>1</string>
    <key>CFBundleIconFile</key>         <string>AppIcon</string>
    <key>LSMinimumSystemVersion</key>     <string>14.0</string>
    <key>NSHighResolutionCapable</key>    <true/>
    <key>NSPrincipalClass</key>           <string>NSApplication</string>
</dict>
</plist>
PLIST
printf 'APPL????' > "$APP/Contents/PkgInfo"

echo "==> Signing (ad-hoc)"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP" && echo "    signature ok"
echo
echo "Built $APP"
echo "Run it with:  open '$APP'"
