#!/usr/bin/env bash
# Builds one program of uos Office: build.sh PROGRAM SOURCES OUT
# SOURCES is a folder made by fetch.sh. The program goes to OUT, with its licences, and the version
# for the command line, which is only for tests. Needs cargo and python3.
set -euo pipefail
[ $# = 3 ] || { sed -n '2,4s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }
name=$1 out=$(realpath -m "$3")
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$2"

# What it says about itself has the name that it has here.
python3 -I "$here/names.py" "$1" .
# Fonts come from the system, so CRAFT_FONTS_DIR stays empty: each program would bring about 100 MB.
# Only the Arabic letters that a PDF gets are in the program, see fetch.sh.
unset CRAFT_FONTS_DIR
[ ! -d our-fonts ] || export CRAFT_FONTS_DIR="$PWD/our-fonts"
if [ -d craft-i18n ]; then
  export CRAFT_I18N_DIR="$PWD/craft-i18n" CRAFT_I18N_REQUIRED=1
fi

# The same sources give the same program: no dates and no folders of this computer in it.
SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)"
export SOURCE_DATE_EPOCH
date="$(date -u -d "@$SOURCE_DATE_EPOCH" +%F)"
export "${name^^}_BUILD_DATE=$date" "${name^^}_BUILD_SHA=$(git rev-parse HEAD)"
export RUSTFLAGS="--remap-path-prefix=$PWD=/office --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"

# A change in the library that the four programs share. Cargo got it by itself, at the commit in
# Cargo.lock, and does not notice that it changed.
if [ -f "$here/patches/craft-libs/$name.patch" ]; then
  cargo fetch --locked
  library="$(cargo metadata --locked --offline --format-version 1 | python3 -c 'import json, os, sys; print(next(os.path.dirname(p["manifest_path"]) for p in json.load(sys.stdin)["packages"] if p["name"] == "craft-review"))')"
  library="$(git -c safe.directory='*' -C "$library" rev-parse --show-toplevel)"
  git -c safe.directory='*' -C "$library" checkout -q -- .
  git -c safe.directory='*' -C "$library" apply --whitespace=nowarn "$here/patches/craft-libs/$name.patch"
  cargo clean --config "$here/profile.toml" --release --locked --offline -p craft-review
fi

cargo build --config "$here/profile.toml" --release --locked -p "$name" -p "$name-cli"
mkdir -p "$out"
strip -o "$out/$name" "target/release/$name"
strip -o "$out/$name-cli" "target/release/$name-cli"

# What the licences ask for: their texts, and who made what.
mkdir -p "$out/licences"
cp LICENSE-MIT LICENSE-APACHE NOTICE ATTRIBUTION.md "$out/licences/"
[ ! -d licenses ] || cp -r licenses "$out/licences/parts"
if [ -d craft-i18n ]; then
  mkdir "$out/licences/craft-i18n"
  cp craft-i18n/LICENSE-MIT craft-i18n/ATTRIBUTION.md "$out/licences/craft-i18n/"
  cp -r craft-i18n/language-data/licences "$out/licences/craft-i18n/language-data"
fi
[ ! -d our-fonts ] || cp our-fonts/fonts/noto-sans-arabic/OFL.txt "$out/licences/noto-sans-arabic.txt"
python3 "$here/licences.py" . > "$out/licences/libraries.txt"
