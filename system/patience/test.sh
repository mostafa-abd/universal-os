#!/usr/bin/env bash
# Tries patience.c with the library of Wayland that labwc uses. Needs what build.sh needs, python3
# and labwc.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

"$here/build.sh" "$work"
echo 'Without it'
python3 "$here/test.py" cut
echo 'With it'
LD_PRELOAD="$work/patience.so" python3 "$here/test.py" patient

# It only helps a compositor that takes the function from the library, and one that sets the room
# itself does not need it any more.
labwc="$(command -v labwc)"
grep -qa 'wl_display_create' "$labwc" || { echo 'labwc does not ask the library any more' >&2; exit 1; }
if grep -qa 'wl_display_set_default_max_buffer_size' "$labwc"; then
  echo 'labwc sets the room itself now: system/patience can go' >&2
  exit 1
fi
# The start does not depend on it: with it, labwc still says its version.
LD_PRELOAD="$work/patience.so" labwc --version
