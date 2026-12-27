#!/usr/bin/env bash
# Gets one program at the commit in sources.txt, with our patches: fetch.sh PROGRAM FOLDER
# Needs git, and rsvg-convert for the icons.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# = 2 ] || { sed -n '2,3s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }

# One commit and nothing of its history. Git refuses content that does not fit the commit.
get() { # address, commit, folder
  mkdir -p "$3"
  git -C "$3" init -q
  git -C "$3" config core.autocrlf false
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" checkout -q --force FETCH_HEAD
  [ "$(git -C "$3" rev-parse HEAD)" = "$2" ] || { echo "$3 is not at $2" >&2; exit 1; }
}

read -r address commit ours < <(awk -v name="$1" '$1 == name { print $2, $3, $4 }' "$here/sources.txt")
[ -n "${commit:-}" ] || { echo "$1 is not in sources.txt" >&2; exit 1; }
echo "$1 $commit"
get "$address" "$commit" "$2"
if [ -f "$2/craft-i18n.rev" ]; then
  get https://github.com/storytold/craft-i18n "$(tr -d '[:space:]' < "$2/craft-i18n.rev")" "$2/craft-i18n"
fi
for patch in "$here/patches/$1"/*.patch; do
  [ -e "$patch" ] || continue
  echo "  ${patch##*/}"
  # In a folder below another repository, git apply would change nothing and say nothing.
  git -C "$2" apply --whitespace=nowarn "$patch"
done
# Letters that a PDF gets have to come from the program. We only bring the Arabic ones, 0.8 MB: the
# list of craft-fonts with everything has 100 MB. The line says where the font is and what it is.
if [ "$1" = pdfcraft ]; then
  fonts="$2/our-fonts" from=https://raw.githubusercontent.com/storytold/craft-fonts/$(tr -d '[:space:]' < "$here/fonts.rev")
  mkdir -p "$fonts/fonts/noto-sans-arabic"
  cp "$here/fonts.txt" "$fonts/fonts/manifest.txt"
  for file in NotoSansArabic.ttf OFL.txt; do
    curl -fsSL --retry 5 -o "$fonts/fonts/noto-sans-arabic/$file" "$from/fonts/noto-sans-arabic/$file"
  done
  echo "$(awk -F ' [|] ' '/^Noto/ { print $7 }' "$here/fonts.txt")  $fonts/fonts/noto-sans-arabic/NotoSansArabic.ttf" | sha256sum -c --quiet
fi
# What is lost when a file is saved is found the same way in all programs that need it.
if grep -qs '^pub mod kept;' "$2/crates/engine/src/lib.rs"; then
  cp "$here/kept/kept.rs" "$2/crates/engine/src/kept.rs"
fi
# One window for all documents, and the way to the page of Office and back.
if grep -qs '^pub mod one_window;' "$2/crates/ui-egui/src/lib.rs"; then
  cp "$here/window/one_window.rs" "$here/window/document_tabs.rs" "$2/crates/ui-egui/src/"
fi

# Their icons and the marks of ArtCraft stand for the original programs. A changed one has its own.
icon="$here/package/icons/universal-os-$ours.svg"
rm -rf "$2/docs/brand"
find "$2/assets/app-icon" -name '*.svg' -exec cp "$icon" {} ';'
find "$2/assets/app-icon" -name '*.png' | while read -r png; do
  # The width is in the bytes 16 to 19 of every PNG.
  rsvg-convert -w "$((16#$(xxd -s 16 -l 4 -p "$png")))" -o "$png" "$icon"
done
