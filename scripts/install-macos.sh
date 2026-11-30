#!/bin/sh
# Install or update the jugglr desktop app on macOS:
#   curl -fsSL https://raw.githubusercontent.com/johe37/jugglr/master/scripts/install-macos.sh | sh
# Add "-s desktop-preview" after sh for the newest test build, or "-s <version>" for a release.
#
# The app is not notarized. macOS stops such an app when a browser downloaded it, but not when
# curl did, so this needs no exception in System Settings.
set -eu

tag=${1:-latest}
repo=https://github.com/johe37/jugglr/releases
case $tag in
    latest) url=$repo/latest/download/jugglr-macos.zip ;;
    *) url=$repo/download/$tag/jugglr-macos.zip ;;
esac

dest=/Applications
[ -w "$dest" ] || dest=$HOME/Applications
mkdir -p "$dest"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $url"
if ! curl -fL --progress-bar -o "$tmp/jugglr.zip" "$url"; then
    echo "error: release \"$tag\" has no jugglr-macos.zip. For the newest test build: ... | sh -s desktop-preview" >&2
    exit 1
fi
ditto -x -k "$tmp/jugglr.zip" "$tmp"

osascript -e 'quit app "jugglr"' >/dev/null 2>&1 || true
rm -rf "$dest/jugglr.app"
ditto "$tmp/jugglr.app" "$dest/jugglr.app"
xattr -dr com.apple.quarantine "$dest/jugglr.app" 2>/dev/null || true

echo "Installed $dest/jugglr.app"
open "$dest/jugglr.app"
