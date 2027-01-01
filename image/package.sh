#!/usr/bin/env bash
# Packs everything that we make ourselves as the Debian package "universal-os". The image is built
# from this package, and installed systems get its next versions as updates: ../docs/releasing.md.
# Usage: ./package.sh /folder/for/the/package   (needs dist/universal-os.html, cargo,
# cc, ntfs-3g-dev, libfuse-dev, libwlroots-0.18-dev with pkg-config, and dpkg-deb)
set -euo pipefail
umask 022
export LC_ALL=C.UTF-8

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(dirname "$here")"
page="$repo/dist/universal-os.html"
# The public keys of updates. See ../docs/releasing.md.
keys="${KEYS:-$here/package/update-keys.asc}"
target=x86_64-unknown-linux-gnu

repo_git() { git -c safe.directory='*' -C "$repo" "$@"; }

# "0.2.0" for the commit with the tag v0.2.0. Later commits sort after it and before the next one.
find_version() {
  version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repo/package.json")"
  if ! repo_git diff --quiet HEAD 2> /dev/null; then
    SOURCE_DATE_EPOCH="$(date +%s)"
    version="$version+local$(date -u +%Y%m%d%H%M)"
    return
  fi
  SOURCE_DATE_EPOCH="$(repo_git log -1 --format=%ct)"
  if ! repo_git tag --points-at HEAD | grep -qxF "v$version"; then
    version="$version+git$(date -u -d "@$SOURCE_DATE_EPOCH" +%Y%m%d%H%M).$(repo_git log -1 --abbrev=7 --format=%h)"
  fi
}

# Our defaults lie in /usr, where updates may replace them. A file of the same name in /etc takes
# their place, and no update touches it.
move_defaults() {
  local from to
  while read -r from to; do
    [ -e "$root/$from" ] || continue
    mkdir -p "$root/$to"
    cp -r "$root/$from/." "$root/$to/"
    rm -r "${root:?}/$from"
  done << 'END'
etc/systemd/system usr/lib/systemd/system
etc/systemd/user usr/lib/systemd/user
etc/systemd/journald.conf.d usr/lib/systemd/journald.conf.d
etc/systemd/logind.conf.d usr/lib/systemd/logind.conf.d
etc/systemd/system.conf.d usr/lib/systemd/system.conf.d
etc/systemd/resolved.conf.d usr/lib/systemd/resolved.conf.d
etc/systemd/oomd.conf.d usr/lib/systemd/oomd.conf.d
etc/systemd/zram-generator.conf.d usr/lib/systemd/zram-generator.conf.d
etc/NetworkManager/conf.d usr/lib/NetworkManager/conf.d
etc/polkit-1/rules.d usr/share/polkit-1/rules.d
etc/sysctl.d usr/lib/sysctl.d
etc/tmpfiles.d usr/lib/tmpfiles.d
END
  find "$root/etc" -type d -empty -delete
}

main() {
  [ $# = 1 ] || { sed -n '2,5s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }
  [ -f "$page" ] || { echo 'dist/universal-os.html is missing. Run: npm ci && npm run build' >&2; exit 1; }
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  root="$(mktemp -d)"
  trap 'rm -rf "$root"' EXIT
  find_version
  export SOURCE_DATE_EPOCH

  # Linked without shared libraries, so the programs do not need those of the system they were built on.
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$out/cargo}"
  RUSTFLAGS='-C target-feature=+crt-static' \
    cargo build --release --locked --target "$target" --manifest-path "$repo/system/Cargo.toml"

  cp -r "$here/config/includes.chroot/." "$root"
  (cd "$root" && grep '^[^#]' "$here/package/only-in-image" | xargs rm -r)
  move_defaults
  for step in 2025-android 2030-apparmor 2035-start-menu; do
    install -D "$here/config/hooks/normal/$step.hook.chroot" "$root/usr/lib/universal-os/setup.d/$step"
  done
  install -D "$page" "$root/usr/share/universal-os/index.html"
  cp -r "$repo/shell/languages" "$root/usr/share/universal-os/languages"
  cp -r "$repo/shell/words" "$root/usr/share/universal-os/words"
  # A person adds it to a browser here, to bring its sign-ins to another one.
  [ ! -d "$repo/migration/extension" ] || cp -r "$repo/migration/extension" "$root/usr/share/universal-os/extension"
  # The lists of the Store, for the time before the first connection to the internet.
  install -D -m 644 "$repo/stores/uos/index.json" "$root/usr/share/universal-os/stores/uos/index.json"
  install -D -m 644 "$repo/stores/tested.json" "$root/usr/share/universal-os/stores/tested.json"
  cp -r "$repo/terminal" "$root/usr/share/universal-os/terminal"
  rm -r "$root/usr/share/universal-os/terminal/tests"
  cp -r "$repo/player" "$root/usr/share/universal-os/player"
  rm -r "$root/usr/share/universal-os/player/tests"
  install -D "$here/measure.sh" "$root/usr/bin/universal-os-measure"
  "$repo/system/ntfs/build.sh" "$root/usr/lib/x86_64-linux-gnu/ntfs-3g"
  "$repo/system/patience/build.sh" "$root/usr/lib/universal-os"
  "$repo/system/motion/build.sh" "$root/usr/lib/universal-os"
  install -D "$repo/LICENSE" "$root/usr/share/doc/universal-os/copyright"
  echo "$version" > "$root/usr/share/universal-os/version"
  # "What is new" in System Settings reads it.
  install -D "$repo/CHANGELOG.md" "$root/usr/share/universal-os/changelog.md"
  if [ -f "$keys" ]; then
    install -D "$keys" "$root/usr/share/keyrings/universal-os.asc"
    install "$here/package/update.sources" "$root/usr/share/universal-os/"
  fi

  # Files from a Windows disk can all look executable, so the rights are set again here.
  find "$root" -type d -exec chmod 755 {} +
  find "$root" -type f -exec chmod 644 {} +
  grep -rlIZ '^#!' "$root" | xargs -0 chmod 755
  for program in bridge keeper android lock overlay doors shares warden pointer; do
    install -m 755 "$CARGO_TARGET_DIR/$target/release/universal-os-$program" "$root/usr/libexec/universal-os/$program"
  done

  local size depends
  size="$(du -sk --apparent-size "$root" | cut -f 1)"
  depends="$(sed 's/#.*//' "$here/config/package-lists/universal-os.list.chroot" | xargs | sed 's/ /, /g')"
  install -d "$root/DEBIAN"
  sed -e "s/@VERSION@/$version/" -e "s/@SIZE@/$size/" -e "s/@DEPENDS@/$depends/" \
    "$here/package/control" > "$root/DEBIAN/control"
  # What is left in /etc: an update changes such a file only if nobody else has changed it.
  (cd "$root" && find etc -type f | sort | sed 's|^|/|') > "$root/DEBIAN/conffiles"
  chmod 644 "$root/DEBIAN"/*
  install -m 755 "$here/package/postinst" "$root/DEBIAN/postinst"

  rm -f "$out"/universal-os_*.deb
  dpkg-deb --root-owner-group -Zxz --build "$root" "$out/universal-os_${version}_amd64.deb"
  [ -f "$keys" ] || warn_no_keys
}

warn_no_keys() {
  cat >&2 << 'END'
**************************************************************************************************
WARNING: there are no keys for updates (image/package/update-keys.asc). A system installed from this
package gets the updates of Debian, but NO NEW VERSIONS OF UNIVERSAL OS ITSELF, also no security
fixes. Do not give it to others. docs/releasing.md says how to make the keys.
**************************************************************************************************
END
}

main "$@"; exit
