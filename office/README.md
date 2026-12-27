# uos Office

The word processor, the tables, the slides and the PDF program of Universal OS, as one Debian package: `universal-os-office`. [docs/office.md](../docs/office.md) says what they can do, what is missing and why we chose them.

They are changed versions of [WordCraft](https://github.com/storytold/wordcraft), [GridCraft](https://github.com/storytold/gridcraft), [DeckCraft](https://github.com/storytold/deckcraft) and [PdfCraft](https://github.com/storytold/pdfcraft) by the ArtCraft team, under the MIT License or the Apache License 2.0. The ArtCraft team does not make or support them. There is no copy of their code here, only our changes.

| File                     | What it is                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sources.txt`            | The four programs, each at one fixed commit                                                                                                                                                                                                                                                                                                                                               |
| `patches/`               | Our changes. `10-system` fits a program into the system, `20-keep` asks before something gets lost, `30-one-window` makes one app of the four, `40-basics` sets what a beginner expects, `50-arabic` draws Arabic on the pages of a PDF, `60-mirrored` keeps the bar of tools beside the page from right to left. `craft-libs/` has what we change in the library that the programs share |
| `kept/kept.rs`           | Finds what a file would lose when it is saved. All programs get this file                                                                                                                                                                                                                                                                                                                 |
| `window/`                | One window for all documents, their tabs, and the button to the page of Office. All programs get these files                                                                                                                                                                                                                                                                              |
| `profile.toml`           | Builds the programs for a small size                                                                                                                                                                                                                                                                                                                                                      |
| `fetch.sh`               | Gets one program, puts our changes in, and takes the marks and icons of the ArtCraft team out                                                                                                                                                                                                                                                                                             |
| `fonts.txt`, `fonts.rev` | The only font that a program brings, for the Arabic letters that a PDF gets, and where it comes from                                                                                                                                                                                                                                                                                      |
| `names.py`               | Lets a program call itself by its name here, in its messages and their translations                                                                                                                                                                                                                                                                                                       |
| `build.sh`               | Builds one program, and collects the licences of everything in it                                                                                                                                                                                                                                                                                                                         |
| `package.sh`             | Packs the four programs as a Debian package with a checksum                                                                                                                                                                                                                                                                                                                               |
| `package/`               | What else is in the package: version, icons, starters for the kinds of files, copyright                                                                                                                                                                                                                                                                                                   |
| `package/released`       | The checksum and the name of the package that the image and the updates use. Missing until the first one                                                                                                                                                                                                                                                                                  |
| `get.sh`                 | Gets that package from GitHub and checks it                                                                                                                                                                                                                                                                                                                                               |
| `store-entry.json`       | Office in the uos Store                                                                                                                                                                                                                                                                                                                                                                   |

## Build

The workflow "Office" builds everything on GitHub when something in this folder changes, installs the package and starts each program once. The first build takes about half an hour, later ones less. The result is the artifact `package`. The same sources give the same package: no dates and no folders of the computer are in it. In December 2026 two builds gave the same file, bit for bit.

On your own computer, with Debian 13, about 16 GB of memory and 30 GB of disk:

```sh
for name in wordcraft gridcraft deckcraft pdfcraft; do
  ./office/fetch.sh "$name" "/tmp/office/$name" && ./office/build.sh "$name" "/tmp/office/$name" "/tmp/programs/$name"
done
./office/package.sh /tmp/programs /tmp/out
```

## Publish

The package is too large for git, so it is kept with a release on GitHub.

1. Put a higher number into `package/version`, commit, and wait for the workflow "Office".
2. Take the artifact `package` of that run and try it on a computer. With the package in `office/out/`, `image/build.sh` makes an image with it. The workflow "Image" does that by itself until the first package is published.
3. Make a release for it. It must not become the "latest" one, because it is not a version of Universal OS:
   `gh release create office-2026.12.2 universal-os-office_2026.12.2_amd64.deb --latest=false --title "uos Office 2026.12.2"`
4. Save the `.sha256` file from the artifact as `office/package/released`, and commit it.

From then on the image has the package, and the next version of Universal OS brings it to all computers. Without `package/released` the image is built without the four programs, and Office offers LibreOffice instead.

## Take a newer version of a program

1. Put the new commit into `sources.txt`. Read what changed there first.
2. Run `fetch.sh`. If a patch does not fit any more, make the same change by hand and write the patch again with `git diff`.
3. Look for new things that talk to the internet. The programs should make no connection when they start.
4. Go on as above.
