#!/usr/bin/env bash
# Builds motion.c for labwc. Usage: ./build.sh /folder/for/it   (needs cc and libwlroots-0.18-dev)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"
# Only the headers are used. Nothing of wlroots is linked, see the top of motion.c.
read -r -a headers <<< "${MOTION_HEADERS:-$(pkg-config --cflags wlroots-0.18)}"
cc -shared -fPIC -O2 -fvisibility=hidden -D_FORTIFY_SOURCE=2 -fstack-protector-strong -Wall -Wextra -Werror \
  "${headers[@]}" -Wl,-z,relro,-z,now -Wl,--as-needed -s -o "$1/motion.so" "$here/motion.c" -lm -lwayland-server
chmod 644 "$1/motion.so"
