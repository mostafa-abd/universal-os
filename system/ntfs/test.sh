#!/usr/bin/env bash
# Tries cloud.c on a small NTFS drive in a file. Needs root, ntfs-3g and what build.sh needs. The
# part is installed for ntfs-3g of this computer, so this only runs on one that is thrown away.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
drive="$work/drive"
trap 'umount "$drive" 2> /dev/null || true; rm -rf "$work"' EXIT
bad=0
check() { if [ "$2" = "$3" ]; then echo "  ok      $1"; else echo "  NOT OK  $1: \"$2\" instead of \"$3\""; bad=1; fi; }
kind() { stat -c %F "$drive/$1"; }

"$here/build.sh" /usr/lib/x86_64-linux-gnu/ntfs-3g
truncate -s 64M "$work/image"
mkntfs -F -q "$work/image" > /dev/null 2>&1
mkdir "$drive"
ntfs-3g "$work/image" "$drive"
mkdir -p "$drive/Cloud/Deep" "$drive/Never"
echo 'small text' > "$drive/Cloud/small.txt"
head -c 5000003 /dev/urandom > "$drive/Cloud/large.bin"
head -c 300000 /dev/urandom > "$drive/Cloud/online.bin"
truncate -s 900000 "$drive/Cloud/hollow.bin"
: > "$drive/Cloud/empty.txt"
echo deep > "$drive/Cloud/Deep/اسم عربي.txt"
cp "$drive/Cloud/large.bin" "$work/large.bin"
# As Windows marks them: the tag, and a few bytes that only OneDrive knows. The files first,
# because nothing can be added to a folder that has a mark.
python3 - "$drive" << 'END'
import os, struct, sys
def mark(path, tag, bits=0):
    path = os.path.join(sys.argv[1], path)
    os.setxattr(path, 'system.ntfs_reparse_data', struct.pack('<IHH', tag, 16, 0) + b'\1' * 16)
    if bits:
        now, = struct.unpack('>I', os.getxattr(path, 'system.ntfs_attrib_be'))
        os.setxattr(path, 'system.ntfs_attrib_be', struct.pack('>I', now | bits))
for name in 'small.txt', 'large.bin', 'hollow.bin', 'empty.txt', 'Deep/اسم عربي.txt':
    mark('Cloud/' + name, 0x9000601a)
mark('Cloud/online.bin', 0x9000601a, 0x1000)
mark('Never', 0x9000701a, 0x1000)
for name in 'Cloud/Deep', 'Cloud':
    try:
        mark(name, 0x9000701a)
    except OSError as error:
        print(f'  {name} got no mark: {error}')
END
umount "$drive"
for options in ro,uid=1000,gid=1000,umask=0077 rw; do
  echo "With $options"
  ntfs-3g -o "$options" "$work/image" "$drive"
  check 'a folder is a folder' "$(kind Cloud)" directory
  check 'everything in it is there' "$(ls "$drive/Cloud" | tr '\n' ' ')" 'Deep empty.txt hollow.bin large.bin online.bin small.txt '
  check 'a file is a file' "$(kind Cloud/large.bin)" 'regular file'
  check 'its content is right' "$(sha256sum < "$drive/Cloud/large.bin")" "$(sha256sum < "$work/large.bin")"
  check 'a part in the middle is right' "$(tail -c +4990001 "$drive/Cloud/large.bin" | sha256sum)" "$(tail -c +4990001 "$work/large.bin" | sha256sum)"
  check 'a small one is right' "$(cat "$drive/Cloud/small.txt")" 'small text'
  check 'an empty one is empty' "$(kind Cloud/empty.txt)" 'regular empty file'
  check 'a deep one is right' "$(cat "$drive/Cloud/Deep/اسم عربي.txt")" deep
  for name in Cloud/online.bin Cloud/hollow.bin Never; do
    check "$name is not taken for complete" "$(kind $name) $(readlink "$drive/$name" | cut -c1-23)" 'symbolic link unsupported reparse tag'
  done
  if echo more 2> /dev/null >> "$drive/Cloud/small.txt"; then check 'nothing is written into it' written refused; fi
  umount "$drive"
done
exit $bad
