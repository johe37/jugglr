#!/usr/bin/env bash
# Build a universal macOS binary of jugglr, with the web app inside, for Apple silicon and Intel.
# The macOS app ships it and runs it on the Mac itself, or copies it to a Mac host over ssh.
# Needs rustup, npm and Xcode's command line tools; runs on macOS.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$(mkdir -p "${1:-$ROOT/target/dist}" && cd "${1:-$ROOT/target/dist}" && pwd)
cd "$ROOT"

[ -d web/node_modules ] || (cd web && npm ci --no-audit --no-fund)
(cd web && npm run build)
export JUGGLR_SKIP_WEB=1

for arch in aarch64 x86_64; do
    rustup target add "$arch-apple-darwin" >/dev/null
    cargo build --release --locked --target "$arch-apple-darwin"
done

mkdir -p target/universal-apple-darwin/release
lipo -create -output target/universal-apple-darwin/release/jugglr \
    target/aarch64-apple-darwin/release/jugglr target/x86_64-apple-darwin/release/jugglr
tar -czf "$OUT/jugglr-macos.tar.gz" -C target/universal-apple-darwin/release jugglr

# The same string as `jugglr --version`, from build.rs.
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
commit=$(git rev-parse --short HEAD 2>/dev/null || true)
echo "$version${commit:++$commit}" > "$OUT/VERSION"
