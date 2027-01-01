#!/usr/bin/env bash
# Tries motion.c in labwc without a screen: a window opens, goes into the Dock, comes out and closes,
# and labwc says that it moved each time and ends well. Needs python3 and labwc, and what build.sh
# needs, unless a folder with a motion.so that was built already is given.
# Usage: ./test.sh [/folder/with/motion.so]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

built="${1:-$work}"
[ $# = 1 ] || "$here/build.sh" "$work"

# It only moves something while labwc tells wlroots these things, and the library of wlroots is the
# one whose parts it reads.
labwc="$(command -v labwc)"
for name in wlr_scene_node_set_enabled wlr_scene_node_raise_to_top wlr_foreign_toplevel_handle_v1_create \
  wlr_foreign_toplevel_handle_v1_set_minimized; do
  grep -qa "$name" "$labwc" || { echo "labwc does not call $name any more" >&2; exit 1; }
done

# The start does not depend on it: with it, labwc still says its version, and so does a program that
# has nothing of wlroots.
LD_PRELOAD="$built/motion.so" labwc --version
LD_PRELOAD="$built/motion.so" true

mkdir -m 700 "$work/run" "$work/home"
said="$work/said"
# Right before labwc, as the session does it: whatever loads the library takes it from what it starts.
if ! timeout 60 env -u WAYLAND_DISPLAY -u DISPLAY HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CONFIG_HOME="$work/home" \
  WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 UNIVERSAL_OS_MOTION_LOG=1 \
  LD_PRELOAD="$built/motion.so" labwc -s "python3 $here/test.py" 2> "$said"; then
  cat "$said" >&2
  echo 'labwc did not end well' >&2
  exit 1
fi
grep '^motion:' "$said" || true
wanted='ready for libwlroots-0.18.so
opening second
leaving second
returning second
closing second'
[ "$(grep '^motion:' "$said" | grep -v ' \(third\|fourth\)$' | cut -d' ' -f2-)" = "$wanted" ] || {
  cat "$said" >&2
  echo 'The windows did not move as they should' >&2
  exit 1
}
# A window that is gone before it moved leaves nothing behind, and the shell stays still.
if grep -q '^motion: .* first$' "$said"; then
  echo 'The first window moved, which is the shell' >&2
  exit 1
fi
echo 'The windows moved'
