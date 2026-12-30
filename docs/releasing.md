# Releasing

How a new version of Universal OS reaches the computers where it is installed, and what the owner has to do for it.

## How it works

Everything that we make ourselves is one Debian package, `universal-os`: the page of the desktop, the bridge, the helpers that run as root, the settings, the start-up screen. `image/package.sh` makes it. The image is built from the same package, so what was tried is what is updated.

- **Depends** is the package list of the image. If a new version needs one more program from Debian, the update brings it.
- **Our defaults lie in `/usr`**, and an update replaces them. A file with the same name in `/etc` takes their place, and no update touches it. The few files that programs read only from `/etc` are marked as settings (conffiles): an update changes them only if nobody else has.
- **Nothing is restarted.** The desktop goes on, and the new version counts from the next start.
- `image/package/only-in-image` lists what is not in the package: files of the live system, and first choices in files that belong to packages of Debian. No update changes these.
- `2025-android` and `2030-apparmor` in `image/config/hooks/normal` are in the package and run again after each update. The other hooks run only while the image is built.

There is a second package, `universal-os-office`, with the word processor, the tables, the slides and the PDF program. It has its own version and changes seldom. [office](../office/README.md) says how it is built and published.

A third package, `universal-os-emoji`, has the font with the [emoji](../emoji/README.md). It is made anew for each release. Its version only goes up when the emoji change, so the computers load its 17 MB once.

The packages come from `https://mostafa-abd.github.io/universal-os/apt`, a signed place for apt on GitHub Pages. `image/repository.sh` makes it.

- The keeper asks this server in the same update as Debian and [Brave](brave.md), with one snapshot for all. If one of them fails, the others go on, and System Settings says what is missing.
- The computers trust only the keys in `image/package/update-keys.asc`, and only for this server. From this server they take only packages with the name `universal-os` or `universal-os-…`.
- What is online is valid for 90 days. After that the computers refuse it, so nobody can hold back a fix for ever by showing them an old state. A workflow signs it again on the first day of each month.

GitHub Pages was chosen because it puts a whole folder online in one step, costs nothing and needs no server. It allows 1 GB and about 100 GB of downloads a month. `universal-os` has a few MB, and only the newest one is kept, so that is enough for more than ten thousand computers with one version a month. `universal-os-office` is far larger (136 MB): a new version of it is enough for about 700 computers in a month. With more computers than that it needs another place. The address ends if the account or the repository gets another name. Before that, release a version with the new address in `image/package/update.sources` and `universal-os.pref`, and wait until the computers have it.

There is one channel, `stable`. A second one, `testing`, would be another folder below `dists/`, and another word in `update.sources`.

## Once: make the keys

Do this on a computer that you trust. Nobody else can do it for you, and the secret part must never be in the repository, in a chat or in a mail. You need GnuPG 2.4 and the GitHub program `gh`, signed in as the owner. On Windows, Git Bash has the first one.

```sh
./image/make-keys.sh
```

It asks for a password for each of two keys, makes them in `universal-os-keys` in your own folder (or in the folder that you name), signs something as a try, and gives GitHub what it needs. The first key signs. The second one stays in a drawer: all computers already trust it, so you can change to it if the first one is lost or stolen.

| File                | What it is                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `key-1/signing.asc` | Only the part that signs. GitHub gets it with its password, as secrets of `updates`           |
| `key-1/secret.asc`  | The whole key 1, which can make new signing parts. It never goes anywhere but your USB sticks |
| `key-2/`            | The key for the drawer. Move it to a USB stick and delete it from the computer                |
| `key-…/public.asc`  | The public parts. Both together are `image/package/update-keys.asc`                           |

Write the passwords on paper. Keep the two keys in two places, and a copy of each. Then commit `image/package/update-keys.asc`.

Images that were built before this file existed get no updates of Universal OS. Such a system needs one package by hand, which has the keys in it: `sudo apt install ./universal-os_<version>_amd64.deb`.

## Once: set up GitHub

1. **Settings → Pages**: choose "GitHub Actions" as the source.
2. **Settings → Environments → `updates`**, which `make-keys.sh` has made:
   - Required reviewers: you. Then no key is used before you have pressed Approve. The script sets this.
   - Deployment branches and tags: "Selected", with the branch `main` and the tags `v*`.
   - The secrets `UPDATE_SIGNING_KEY` and `UPDATE_SIGNING_PASSWORD`. If they are lost, `./image/make-keys.sh --github` sets them again.
3. The same page, environment `github-pages`: under deployment branches and tags, allow the tags `v*` next to `main`.
4. **Settings → Rules**: only you may make tags with `v*`, and nobody can move or delete them.
5. After the first release: **Settings → Secrets and variables → Actions → Variables**, a variable `UPDATES` with the value `on`. Until then the monthly run does nothing.
6. Turn on two-factor sign-in for the account. Whoever has the account and your approval can send programs to all computers.

## Each version

1. Give `package.json` and `system/Cargo.toml` the new number, with `Cargo.lock` and `package-lock.json`. Write it into `CHANGELOG.md`, and commit.
2. Try the update: `./image/package-in-debian.sh /tmp/out && sudo ./image/test-updates.sh /tmp/out/universal-os_*.deb`
3. Build an image and try it: [image](../image/README.md).
4. `git tag v0.2.0 && git push origin v0.2.0`
5. The workflow "Release" tests, makes the package, and proves on a virtual computer that an update from the last version loses nothing ([where data lives](data.md)). This takes about an hour. Then it waits. Look at the run, and approve it.

The same proof can be started at any time: **Actions → Updates keep everything → Run workflow**, also with an older version to begin with.

## When a new Debian is out

`image/package/control` names the versions of Debian that a release runs on, in `Universal-OS-Bases`. Installed computers offer the upgrade to the next one only when it is named there.

1. See whether the new Debian still has every package in `image/config/package-lists` (`jmtpfs` was missing in December 2026), and find another one for those that are gone. On computers that have such a package it stays after the upgrade, as long as the new Debian allows it. A release has to work on both versions until all computers are over.
2. Make the tables for the drivers again: `scripts/driver-tables.mjs`.
3. Run **Updates keep everything** with "Try the upgrade to the next Debian instead". It takes a computer there and back.
4. Add the name, such as `trixie forky`, and release. Take it out again, and no computer that has not begun yet is offered it any more.

A computer goes only one step at a time, so do not skip a version of Debian.

A computer that is on has the new version within six hours, and uses it after the next restart.

Versions only go up. To take a bad one back, release the older state with a higher number. Users can also go back by themselves in System Settings or in the start menu.

Between two versions the desktop of before runs next to the new helpers until the restart. So a helper has to understand the questions of the version before it.

## Each month

Approve the run that signs again. If you miss two in a row, the 90 days end: the computers keep what they have and go on with Debian, and System Settings says that Universal OS could not be updated. Run the workflow "Release" by hand from the branch `main` to end that. GitHub turns off monthly runs in a repository without any change for 60 days, and sends a mail about it.

## Each year

The signing part of key 1 ends after two years. After one year, make it longer or make a new one, so that all computers hear about it in time:

1. In an empty `GNUPGHOME`, import `key-1/secret.asc` from the USB stick, then: `gpg --quick-set-expire <fingerprint of key 1> 2y '*'`
2. Export the public part again, make `update-keys.asc` again with both keys, and release a version. The new date must be in the computers before the old one is over.
3. Export its signing part again with `gpg --armor --export-secret-subkeys`, and put it into the secret.

A computer that was off for all that time refuses the new signatures. It has to be installed again, or get the package by hand.

## When a key is lost or stolen

**The signing part was stolen**, or somebody else was in the GitHub account. Whoever has it can send programs to computers if they also control the page or the network. Be quick:

1. Delete the secret in GitHub, sign out all devices, and change the password of the account.
2. Get key 2 from the drawer. Put its `signing.asc` and its password into the two secrets.
3. Make a key 3 as the new one for the drawer.
4. Commit `update-keys.asc` with key 2 and key 3, **without key 1**, and release a version with a higher number than anything the thief has sent. The computers accept it, because they know key 2, and from then on they refuse key 1.
5. Tell the users what happened and from which day on.

**The signing part was lost**: make a new one from key 1 with `gpg --quick-add-key`, release a version signed with key 2 that has the new `update-keys.asc`, then go on with key 1.

**Key 1 was lost completely**: the same as stolen, without the hurry.

**Both are lost or stolen**: installed computers cannot be reached any more. They go on with the updates of Debian. Make new keys and a new image, and say so on the front page.
