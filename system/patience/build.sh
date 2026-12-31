#!/usr/bin/env bash
# Builds patience.c for labwc. Usage: ./build.sh /folder/for/it   (needs cc)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"
cc -shared -fPIC -O2 -fvisibility=hidden -D_FORTIFY_SOURCE=2 -fstack-protector-strong -Wall -Wextra -Werror \
  -Wl,-z,relro,-z,now -Wl,--as-needed -s -o "$1/patience.so" "$here/patience.c"
chmod 644 "$1/patience.so"
