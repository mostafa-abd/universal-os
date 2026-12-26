#!/usr/bin/env bash
# Builds cloud.c for ntfs-3g. Usage: ./build.sh /folder/for/it   (needs cc, ntfs-3g-dev and libfuse-dev)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"
cc -shared -fPIC -O2 -D_FILE_OFFSET_BITS=64 -D_FORTIFY_SOURCE=2 -fstack-protector-strong -Wall -Wextra -Werror \
  -I/usr/include/fuse \
  -Wl,-z,relro,-z,now -Wl,--as-needed -o "$1/ntfs-plugin-9000001a.so" "$here/cloud.c" -lntfs-3g
chmod 644 "$1/ntfs-plugin-9000001a.so"
