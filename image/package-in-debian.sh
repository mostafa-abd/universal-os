#!/usr/bin/env bash
# Makes the package "universal-os" in Debian 13, the system that it is for, and tries its programs on
# an old processor. The programs contain parts of the C library of the system that they are built on,
# and those of other systems can require a newer processor.
# Usage: ./package-in-debian.sh /folder/for/the/package   (needs dist/universal-os.html and docker)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# = 1 ] || { sed -n '2,5s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }
mkdir -p "$1"
docker run --rm -v "$here/..:/repo" -v "$(cd "$1" && pwd):/out" -e "OWNER=$(id -u):$(id -g)" debian:13 bash -euc '
  apt-get update -q > /dev/null
  apt-get install -qy --no-install-recommends rustup gcc libc6-dev ntfs-3g-dev libfuse-dev libwlroots-0.18-dev pkgconf git ca-certificates \
    binutils file qemu-user > /dev/null
  rustup toolchain install stable --profile minimal
  CARGO_TARGET_DIR=/tmp/cargo /repo/image/package.sh /out
  /repo/image/test-processor.sh /out/universal-os_*.deb
  chown -R "$OWNER" /out'
