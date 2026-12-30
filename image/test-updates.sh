#!/usr/bin/env bash
# Tries the updates of an installed system: a small Debian on a disk in a file, with the real package
# and the real keeper. Servers on this computer play Debian, Universal OS and Brave, with keys that are
# thrown away. Usage: sudo ./test-updates.sh <package.deb> [folder for the work]
# Needs debootstrap, debian-archive-keyring, btrfs-progs, apt-utils, gpg, gpgv, curl and python3.
set -euo pipefail
umask 022
export LC_ALL=C.UTF-8

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# -ge 1 ] && [ "$(id -u)" = 0 ] || { sed -n '2,5s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }
package="$(realpath "$1")"
work="${2:-/var/tmp/universal-os-updates}"
root="$work/root"
ours=8141
debian=8142
brave=8143
bad=0

mkdir -p "$work"
cd "$work"
rm -rf keys parts ours debian brave log
mkdir -p root keys parts ours debian brave
chmod 700 keys
export GNUPGHOME="$work/keys" KEY_PASSWORD='only a test'

start_with() {
  umount --recursive "$root" 2> /dev/null || true
  mount -o "compress=zstd:1,subvol=$1" disk "$root"
  mount --rbind --make-rslave /dev "$root/dev"
  mount -t proc proc "$root/proc"
  mount --bind boot "$root/boot"
}

finish() {
  kill $(jobs -p) 2> /dev/null || true
  gpgconf --kill all 2> /dev/null || true
  umount --recursive "$root" 2> /dev/null || true
}
trap finish EXIT

check() {
  local what="$1"
  shift
  if "$@"; then echo "  ok      $what"; else echo "  NOT OK  $what"; bad=$((bad + 1)); fi
}

# ---------- The servers ----------

for name in ours second other debian brave; do
  gpg --batch --quiet --pinentry-mode loopback --passphrase "$KEY_PASSWORD" --quick-gen-key "$name@test" ed25519 sign never 2> /dev/null
done
# Two keys, as in a real system. The second one is only kept for a change.
gpg --armor --export ours@test second@test > keys.asc

# $1 folder, $2 key: signs all packages in it
sign() {
  local lists="$1/dists/stable/main/binary-all" label
  case "$1" in ours) label='Universal OS' ;; debian) label=Debian ;; brave) label=Brave ;; esac
  rm -rf "$1/dists"
  mkdir -p "$lists" "$1/dists/stable/main/binary-amd64"
  (cd "$1" && apt-ftparchive packages pool) > "$lists/Packages"
  cp "$lists/Packages" "$1/dists/stable/main/binary-amd64/"
  (cd "$1/dists/stable" && apt-ftparchive -o APT::FTPArchive::Release::Codename=stable -o APT::FTPArchive::Release::Suite=stable \
    -o APT::FTPArchive::Release::Components=main -o APT::FTPArchive::Release::Architectures=amd64 \
    -o APT::FTPArchive::Release::Origin="$label" -o APT::FTPArchive::Release::Label="$label" release .) > parts/Release
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase "$KEY_PASSWORD" --local-user "$2" --clearsign --output "$1/dists/stable/InRelease" parts/Release
}

# $1 folder, $2 name, $3 version: an empty package
empty_package() {
  rm -rf parts/empty
  mkdir -p parts/empty/DEBIAN "$1/pool"
  printf 'Package: %s\nVersion: %s\nArchitecture: amd64\nMaintainer: Test <test@test>\nDescription: Test\n' \
    "$2" "$3" > parts/empty/DEBIAN/control
  dpkg-deb --root-owner-group -Zgzip --build parts/empty "$1/pool/$2_${3#*:}.deb" > /dev/null
}

# $1 version: "news" is a package that Debian has a new version of
debian_brings() {
  empty_package debian news "$1"
  sign debian debian@test
}

# $1 version of Brave
brave_brings() {
  empty_package brave brave-browser "$1"
  sign brave brave@test
}

# $1 version: our package, with the keys and the address of this test, and changes after the first
our_package() {
  local tree=parts/tree
  sed -i "s/^Version: .*/Version: $1/" $tree/DEBIAN/control
  echo "$1" > $tree/usr/share/universal-os/version
  if [ "$1" != 90.1 ]; then
    grep -q uos-new-part $tree/DEBIAN/control || sed -i 's/^Depends: /&uos-new-part, /' $tree/DEBIAN/control
    echo "<!-- $1 -->" >> $tree/etc/xdg/labwc/rc.xml
    echo "# $1" >> $tree/etc/universal-os/firewall.nft
  fi
  dpkg-deb --root-owner-group -Zgzip -z1 --build $tree "parts/universal-os_$1_amd64.deb" > /dev/null
}

# $1 version, and settings for repository.sh
we_bring() {
  local version="$1"
  shift
  our_package "$version"
  env KEYS="$work/keys.asc" "$@" "$here/repository.sh" make "parts/universal-os_${version}_amd64.deb" ours > /dev/null
}

serve() { python3 -m http.server --bind 127.0.0.1 --directory "$work/$1" "$2" > /dev/null 2>&1 & }

# ---------- The installed system ----------

inside() { chroot "$root" env -i PATH=/usr/sbin:/usr/bin HOME=/root DEBIAN_FRONTEND=noninteractive "$@"; }
version_of() { inside dpkg-query -W -f '${Version}' "$1" 2> /dev/null || true; }
has() { [ "$(version_of "$1")" = "$2" ]; }
isnt() { ! "$@"; }
note_has() { grep -qF "$1" "$root/var/lib/universal-os/update.json"; }

# What systemd does for universal-os-update.service.
look_for_updates() {
  echo "$1"
  mkdir -p "$root/run/universal-os-update"
  inside RUNTIME_DIRECTORY=/run/universal-os-update unshare --mount /usr/libexec/universal-os/keeper --update > log 2>&1 || true
  sed 's/^/          | /' log
}

if [ ! -f disk ]; then
  truncate -s 6G disk
  mkfs.btrfs -q disk
  mount -o compress=zstd:1 disk "$root"
  btrfs -q subvolume create "$root/@"
  btrfs -q subvolume create "$root/@snapshots"
  btrfs -q subvolume create "$root/fresh"
  debootstrap --variant=minbase --include=btrfs-progs,mount,grub-common \
    --keyring=/usr/share/keyrings/debian-archive-keyring.gpg trixie "$root/fresh" http://deb.debian.org/debian > debootstrap.log
  umount "$root"
fi
mount -o compress=zstd:1 disk "$root"
btrfs -q subvolume delete "$root/@" "$root"/@snapshots/*/ > /dev/null 2>&1 || true
btrfs -q subvolume snapshot "$root/fresh" "$root/@" > /dev/null
umount "$root"
rm -rf boot
mkdir -p boot/grub
start_with @

mkdir -p "$root/etc/universal-os" "$root/usr/lib/modules/6.0-test"
touch "$root/boot/vmlinuz-6.0-test" "$root/boot/initrd.img-6.0-test"
echo '{"user":"mona","name":"Mona","encrypted":false,"luks":"","efi":null}' > "$root/etc/universal-os/installed.json"
printf '#!/bin/sh\necho "$0 $*" >> /called\n' | tee "$root/usr/sbin/update-grub" > "$root/usr/sbin/update-initramfs"
chmod +x "$root/usr/sbin/update-grub" "$root/usr/sbin/update-initramfs"
gpg --armor --export debian@test > "$root/usr/share/keyrings/debian-test.asc"
rm -f "$root"/etc/apt/sources.list.d/*
echo "deb [signed-by=/usr/share/keyrings/debian-test.asc] http://127.0.0.1:$debian stable main" > "$root/etc/apt/sources.list"

dpkg-deb -R "$package" parts/tree
install -D -m 644 keys.asc parts/tree/usr/share/keyrings/universal-os.asc
sed "s|^URIs: .*|URIs: http://localhost:$ours|" "$here/package/update.sources" > parts/tree/usr/share/universal-os/update.sources
sed -i -e 's/origin "mostafa-abd.*"/origin "localhost"/' -e 's/origin "brave.*"/origin "brave.localhost"/' parts/tree/etc/apt/preferences.d/universal-os.pref
sed -i -e "s|^URIs: .*|URIs: http://brave.localhost:$brave|" -e 's|^Signed-By: .*|Signed-By: /usr/share/keyrings/brave-test.asc|' parts/tree/usr/share/universal-os/brave.sources
gpg --armor --export brave@test > "$root/usr/share/keyrings/brave-test.asc"
echo '127.0.0.1 localhost brave.localhost' > "$root/etc/hosts"

echo 'The first version is installed'
for name in $(sed -n 's/^Depends: //p' parts/tree/DEBIAN/control | tr -d ,) uos-new-part; do
  [ "$name" != brave-browser ] || { empty_package debian "$name" 1; continue; }
  # The programs of the small Debian stay. A high version, or some of them refuse to be next to it.
  [ -n "$(version_of "$name")" ] || empty_package debian "$name" 9:1
done
debian_brings 1
brave_brings 1
serve debian $debian
serve brave $brave
other=$!
serve ours $ours
servers=$!
sleep 1
our_package 90.1
cp parts/universal-os_90.1_amd64.deb "$root/first.deb"
inside apt-get -q update > log 2>&1
inside apt-get -qy --no-install-recommends install /first.deb news > log 2>&1 || cat log
check 'it is there' has universal-os 90.1
check 'the start image was built' grep -q update-initramfs "$root/called"
echo '<!-- mine -->' >> "$root/etc/xdg/labwc/rc.xml"
rm "$root/called"

debian_brings 2
brave_brings 2
we_bring 90.2
look_for_updates 'All have something new'
check 'ours arrived' has universal-os 90.2
check 'the one of Debian arrived' has news 2
check 'Brave arrived' has brave-browser 2
check 'a new package that ours needs arrived with it' has uos-new-part 9:1
check 'a changed setting stayed' grep -q mine "$root/etc/xdg/labwc/rc.xml"
check 'an unchanged setting is the new one' grep -q 90.2 "$root/etc/universal-os/firewall.nft"
check 'the start image was not built again' test "$(grep -c initramfs "$root/called" || true)" = 0
check 'nothing was missed' note_has '"missed":null'
mount -o subvolid=5 disk "$work/parts/empty"
check 'the version from before is kept' grep -qx 90.1 "$work"/parts/empty/@snapshots/*/usr/share/universal-os/version
check 'its start files are kept' test "$(find "$root/boot/universal-os" -name initrd.img -links 2 | wc -l)" = 1
umount "$work/parts/empty"

kill "$servers"
debian_brings 3
look_for_updates 'Our server is away'
check 'the one of Debian arrived' has news 3
check 'it says what is missing' note_has 'Universal OS itself could not be updated'
serve ours $ours

mv debian/dists debian/away
we_bring 90.3
look_for_updates 'Debian is away'
check 'ours arrived' has universal-os 90.3
check 'it says what is missing' note_has 'The parts from Debian could not be updated'
rm -r debian/away

brave_brings 3
empty_package brave news 99
sign brave other@test
debian_brings 3.1
look_for_updates 'Brave sends something signed with another key'
check 'it is refused' has brave-browser 2
check 'the one of Debian arrived' has news 3.1
check 'it says what is missing' note_has 'Brave could not be updated'
sign brave brave@test
look_for_updates 'Brave also has packages that are not its own'
check 'Brave arrived' has brave-browser 3
check 'the others did not' has news 3.1
check 'nothing was missed' note_has '"missed":null'
kill "$other"
brave_brings 4
debian_brings 3.2
look_for_updates 'The server of Brave is away'
check 'the one of Debian arrived' has news 3.2
check 'it says what is missing' note_has 'Brave could not be updated'
serve brave $brave

# $1 version of "news", $2 what is wrong with our server
is_refused() {
  debian_brings "$1"
  look_for_updates "Our server sends $2"
  check 'it is refused' has universal-os 90.3
  check 'the one of Debian arrived' has news "$1"
  check 'it says what is missing' note_has 'Universal OS itself could not be updated'
}

our_package 90.4
rm ours/pool/*
cp parts/universal-os_90.4_amd64.deb ours/pool/
sign ours other@test
is_refused 4 'something signed with another key'
inside apt-get -o Dir::Etc::sourceparts=/usr/share/universal-os update > log 2>&1 || true
check 'and the key is the reason' grep -qi 'missing key\|NO_PUBKEY' log
KEYS=keys.asc "$here/repository.sh" make parts/universal-os_90.4_amd64.deb ours > /dev/null 2>&1 || true
we_bring 90.4 VALID=1
sleep 2
is_refused 5 'something that is too old'
we_bring 90.4
sed -i 's/^Version: 90.4/Version: 90.9/' ours/dists/stable/main/binary-amd64/Packages ours/dists/stable/main/binary-amd64/by-hash/SHA256/*
is_refused 6 'a changed list'
we_bring 90.4
printf 'x' | dd of=ours/pool/universal-os_90.4_amd64.deb bs=1 seek=100000 conv=notrunc status=none
is_refused 7 'a changed package'

we_bring 90.4
empty_package ours news 99
empty_package ours foreign 99
# The second key, which is kept for the day when the first one is lost.
sign ours second@test
debian_brings 8
look_for_updates 'Our server also has packages that are not ours'
check 'ours arrived' has universal-os 90.4
check 'the others did not' has news 8
check 'nor can they be asked for' test -z "$(inside apt-cache -o Dir::Etc::sourceparts=/usr/share/universal-os policy foreign | grep 'Candidate: 99')"

check 'no other Debian is offered' isnt grep -q '"offer":"' "$root/var/lib/universal-os/base.json"
sed -i 's/^Universal-OS-Bases: .*/& forky/' parts/tree/DEBIAN/control
we_bring 90.5
sleep 1
KEYS=keys.asc BASE="http://localhost:$ours" "$here/repository.sh" renew "$work/parts/renewed" > /dev/null
check 'a new date can be signed for what is online' cmp ours/pool/universal-os_90.5_amd64.deb parts/renewed/pool/universal-os_90.5_amd64.deb
# An old file that the web server still sends under this name must not matter.
echo 'old' > ours/dists/stable/main/binary-amd64/Packages
look_for_updates 'All is well again'
check 'ours arrived' has universal-os 90.5
check 'the setting is still there' grep -q mine "$root/etc/xdg/labwc/rc.xml"
check 'nothing was missed' note_has '"missed":null'
check 'the next Debian is offered, because the release says so' grep -q '"offer":"forky"' "$root/var/lib/universal-os/base.json"

# ---------- An update that cannot be finished ----------

menu_says() { grep -q "^$1\$" boot/grub/grubenv; }
# As if the computer had been started again since the update.
another_start() { sed -i 's/"boot":"[^"]*"/"boot":"another"/' boot/universal-os/trial; }
look_for_drivers() {
  mkdir -p "$root/run/universal-os-drivers"
  inside RUNTIME_DIRECTORY=/run/universal-os-drivers unshare --mount /usr/libexec/universal-os/keeper --drivers > log 2>&1 || true
  sed 's/^/          | /' log
}

echo 'After the update, the next start is watched'
check 'the menu counts two starts' menu_says uos_trial=0
before="$(sed -n 's/^uos_before=//p' boot/grub/grubenv)"
check 'it knows the version from before' grep -q "^$before " boot/universal-os/versions
check 'that is one from before all of these updates' test "$(wc -l < boot/universal-os/versions)" = 1
# The desktop was there.
rm boot/universal-os/trial
inside grub-editenv /boot/grub/grubenv unset uos_trial uos_before

inside useradd --uid 1000 --create-home mona
echo 'mona:one' | inside chpasswd
we_bring 90.6
debian_brings 9
# This one ends dpkg in the middle, as a power cut would.
mkdir -p parts/empty/DEBIAN
printf 'Package: uos-new-part\nVersion: 9:2\nArchitecture: amd64\nMaintainer: Test <test@test>\nDescription: Test\n' > parts/empty/DEBIAN/control
printf '#!/bin/sh\n[ -e /good ] || kill -9 $PPID\n' > parts/empty/DEBIAN/postinst
chmod 755 parts/empty/DEBIAN/postinst
dpkg-deb --root-owner-group -Zgzip --build parts/empty debian/pool/uos-new-part_2.deb > /dev/null
sign debian debian@test
look_for_updates 'An update stops in the middle'
check 'it says so' note_has 'the previous version runs again'
check 'the menu takes the version from before' menu_says uos_trial=2
before="$(sed -n 's/^uos_before=//p' boot/grub/grubenv)"

another_start
start_with "@snapshots/$before"
check 'that version is whole' test -z "$(inside dpkg --audit)"
echo 'mona:two' | inside chpasswd
echo 'written meanwhile' > "$root/home/mona/note"
look_for_drivers
check 'the menu forgets it' isnt grep -q '^uos_' boot/grub/grubenv
check 'the user hears about it' note_has 'The last update was interrupted'
check 'updates go on' isnt grep -q '"wait":[0-9]' "$root/var/lib/universal-os/update.json"
check 'nothing of the half is left' isnt grep -q "$before" boot/universal-os/versions
start_with @
check 'it is the normal version without a restart' has universal-os 90.5
check 'what was done meanwhile is there' test "$(cat "$root/home/mona/note")" = 'written meanwhile'
touch "$root/good"
look_for_updates 'It is tried again'
check 'ours arrived' has universal-os 90.6
check 'the other one arrived' has uos-new-part 9:2
check 'nothing is half installed' test -z "$(inside dpkg --audit)"

echo 'The watch of the first start ends'
printf '#!/bin/sh\necho "$0 $*" >> /called\n' > "$root/usr/local/bin/systemctl"
chmod +x "$root/usr/local/bin/systemctl"
echo 'root=UUID=1 ro rootflags=subvol=@' > "$root/now"
echo 'root=UUID=1 ro rootflags=subvol=@snapshots/before' > "$root/older"
watch_ends() {
  rm -f "$root/called"
  inside PATH=/usr/local/bin:/usr/sbin:/usr/bin SERVICE_RESULT="$1" CMDLINE="$2" /usr/libexec/universal-os/watch-ended 2> /dev/null
}
restarts() { grep -q 'systemctl reboot' "$root/called" 2> /dev/null; }
watch_ends success /now
check 'when all is well, nothing happens' isnt restarts
watch_ends signal /older
check 'the version from before does not restart itself' isnt restarts
check 'and the menu is as it was' menu_says uos_trial=0
watch_ends signal /now
check 'without a keeper, the computer restarts' restarts
check 'and the menu takes the version from before' menu_says uos_trial=2

echo 'It does not show the desktop'
before="$(sed -n 's/^uos_before=//p' boot/grub/grubenv)"
another_start
start_with "@snapshots/$before"
look_for_drivers
start_with @
check 'the version from before is the normal one' has universal-os 90.5
check 'and updates wait' grep -q '"why":"failed"' "$root/var/lib/universal-os/update.json"
look_for_updates 'The timer comes'
check 'nothing happened' has universal-os 90.5

[ "$bad" = 0 ] || { echo "$bad checks failed." >&2; exit 1; }
echo 'All checks passed.'
