#!/usr/bin/env sh
# 1.1 (Linux app): the pinned LiveKit media server for the Linux app's "This computer", checksum-verified like
# install.ps1 does for Windows. Usage: sh ops/livekit/install.sh [already-downloaded-archive.tar.gz]
set -eu

version=1.13.7
archive_name="livekit_${version}_linux_amd64.tar.gz"
archive_sha256=6634aeeb2fb1366b6723708ae4320b9d5408106a4c63457c5e845ae3979c90e2
executable_sha256=7827d8be422458b7dd9fe6302764232deabab7c0193b60357bcb4649df2dadc5
here=$(cd "$(dirname "$0")" && pwd)
destination="$here/vendor/linux-x64"
mkdir -p "$here/vendor"

archive=${1:-}
downloaded=0
if [ -z "$archive" ]; then
  archive="$here/vendor/$archive_name"
  downloaded=1
  curl -fsSL "https://github.com/livekit/livekit/releases/download/v${version}/${archive_name}" -o "$archive"
fi
cleanup() { if [ "$downloaded" = 1 ]; then rm -f "$archive"; fi; }
trap cleanup EXIT

actual=$(sha256sum "$archive" | cut -d ' ' -f 1)
[ "$actual" = "$archive_sha256" ] || { echo "LiveKit archive checksum mismatch: $actual" >&2; exit 1; }

rm -rf "$destination"
mkdir -p "$destination"
tar -xzf "$archive" -C "$destination" livekit-server LICENSE
actual=$(sha256sum "$destination/livekit-server" | cut -d ' ' -f 1)
[ "$actual" = "$executable_sha256" ] || { echo "LiveKit executable checksum mismatch: $actual" >&2; exit 1; }
chmod 755 "$destination/livekit-server"
echo "Installed verified LiveKit v$version for Linux x64 to $destination"
