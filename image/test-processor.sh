#!/usr/bin/env bash
# Tries whether the programs of a package run on the first processors with 64 bits. The computers
# that build and try everything are new, so they do not notice when a program needs a newer one.
# Usage: ./test-processor.sh <package.deb>   (needs gcc, binutils, file and qemu-user)
set -euo pipefail

[ $# = 1 ] || { sed -n '2,4s/^# //p' "${BASH_SOURCE[0]}"; exit 2; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
dpkg-deb -x "$1" "$work/files"
bad=0
count=0

# Whether the program gets on without an instruction that this processor does not know. What else it
# says about its start here does not matter, and one that goes on running is well.
runs() {
  local result=0
  env -i PATH=/usr/bin HOME="$work" timeout --signal=KILL 5 qemu-x86_64 -cpu qemu64 "$1" < /dev/null > "$work/said" 2>&1 || result=$?
  # 132 is the signal for an illegal instruction.
  [ "$result" != 132 ] && [ "$result" != 126 ] && [ "$result" != 127 ]
}

# The trial itself has to notice such a program.
echo 'int main(void) { unsigned long a = 1; __asm__ volatile("rorx $1, %0, %0" : "+r"(a)); return 0; }' > "$work/new.c"
echo 'int main(void) { return 0; }' > "$work/old.c"
gcc -static -o "$work/new" "$work/new.c"
gcc -static -o "$work/old" "$work/old.c"
runs "$work/old" || { echo 'A simple program does not run here.' >&2; exit 1; }
! runs "$work/new" || { echo 'This trial does not notice new instructions.' >&2; exit 1; }

while read -r path; do
  name="${path#"$work/files/"}"
  case "$(file -b "$path")" in
    *ELF*'shared object'*)
      # Libraries are not started. These have no parts that are chosen by the processor.
      count=$((count + 1))
      if objdump -d --no-show-raw-insn "$path" | grep -Eq '%[yz]mm|\b(shlx|sarx|shrx|rorx|mulx|andn|bextr)\b'; then
        echo "  NOT OK  $name"
        bad=$((bad + 1))
      else
        echo "  ok      $name"
      fi
      ;;
    *ELF*)
      count=$((count + 1))
      if runs "$path"; then
        echo "  ok      $name"
      else
        echo "  NOT OK  $name"
        tail -n 3 "$work/said"
        bad=$((bad + 1))
      fi
      ;;
  esac
done < <(find "$work/files" -type f | sort)

[ "$count" -ge 10 ] || { echo "Only $count programs were found." >&2; exit 1; }
[ "$bad" = 0 ] || { echo "$bad programs need a newer processor." >&2; exit 1; }
