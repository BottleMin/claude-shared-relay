#!/bin/sh
# dist 의 vsix 가 지금 소스와 같은지, 체크섬이 맞는지 본다.
set -e
cd "$(dirname "$0")/.."
sha256sum -c SHA256SUMS
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
unzip -q dist/claude-shared-relay.vsix -d "$tmp"
for f in extension.js package.json relay/relay.js relay/terminal.js relay/tmux.js relay/switch.js relay/doctor.js relay/claude-relay media/icon.png media/relay.svg; do cmp "$f" "$tmp/extension/$f"; done
echo "dist matches the source"
