#!/bin/bash
# Asks the server of every maker for its program, with only the keys whose numbers are written in browsers.rs.
# When a maker begins to use another key, nothing of it can be installed any more, and only this tells it.
# Usage: ./test-makers.sh, as root in Debian 13 with curl, gpg and gpg-agent. It installs nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{sources,parts,lists/partial,cache/archives/partial,gpg}
chmod 755 "$work"
chmod 700 "$work/gpg"
makers=system/src/bin/universal-os-keeper/browsers.rs
places=image/config/includes.chroot/usr/share/universal-os
key() { gpg --homedir "$work/gpg" --batch --quiet "$@"; }

for name in $(grep -oP '(?<=key: "/etc/universal-os/)\w+' "$makers" | sort -u); do
  file="/etc/universal-os/$name.gpg"
  mapfile -t numbers < <(awk -v file="$file" 'index($0, file) { found = 1 } found && /numbers:/ { print; found = 0 }' "$makers" | grep -oE '[0-9A-F]{40}' | sort -u)
  for address in $(awk -v file="$file" '/ keys: / { keys = $0 } index($0, file) { print keys }' "$makers" | grep -oE 'https://[^"]+' | sort -u); do
    curl -sfL --retry 3 -m 60 "$address" | key --import
  done
  key --export "${numbers[@]}" > "$work/$name.gpg"
  sed "s#/etc/universal-os/#$work/#" "$places/$name.sources" > "$work/sources/$name.sources"
done
cp /etc/apt/sources.list.d/debian.sources "$work/sources/"
touch "$work/status"
chmod -R a+rX "$work/sources" "$work"/*.gpg
own=(-o Dir::Etc::sourcelist=/dev/null -o "Dir::Etc::sourceparts=$work/sources" -o "Dir::State::lists=$work/lists"
  -o "Dir::State::status=$work/status" -o "Dir::Cache=$work/cache" -o APT::Sandbox::User=root)

apt-get "${own[@]}" -o APT::Update::Error-Mode=any update -q
for package in $(grep -oP '(?<= package: ")[^"]+' "$makers"); do
  apt-get "${own[@]}" install --simulate --no-install-recommends "$package" > "$work/said" 2>&1 || { cat "$work/said"; echo "$package cannot be installed"; exit 1; }
  grep "^Inst $package " "$work/said"
done
