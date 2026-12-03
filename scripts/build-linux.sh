#!/usr/bin/env bash
# Build static Linux binaries of jugglr, with the web app inside, for x86_64 and aarch64.
# The macOS app ships them and copies the right one to a remote host over ssh.
# Needs rustup, npm, zig and cargo-zigbuild; runs on Linux and macOS.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$(mkdir -p "${1:-$ROOT/target/dist}" && cd "${1:-$ROOT/target/dist}" && pwd)
cd "$ROOT"

[ -d web/node_modules ] || (cd web && npm ci --no-audit --no-fund)
(cd web && npm run build)
# Built once above; build.rs would build it again for each target.
export JUGGLR_SKIP_WEB=1

for arch in x86_64 aarch64; do
    target=$arch-unknown-linux-musl
    rustup target add "$target" >/dev/null
    cargo zigbuild --release --locked --target "$target"
    tar -czf "$OUT/jugglr-$arch-linux.tar.gz" -C "target/$target/release" jugglr
done

# The same string as `jugglr --version`, from build.rs.
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
commit=$(git rev-parse --short HEAD 2>/dev/null || true)
echo "$version${commit:++$commit}" > "$OUT/VERSION"

cd "$OUT"
if command -v sha256sum >/dev/null; then
    sha256sum jugglr-*-linux.tar.gz > SHA256SUMS
else
    shasum -a 256 jugglr-*-linux.tar.gz > SHA256SUMS
fi
cat SHA256SUMS
