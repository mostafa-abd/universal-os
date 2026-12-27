# Office

Universal OS has programs of its own for documents, tables, slides and PDF files. The app **Office** starts new files, shows the newest ones, and leads to everything that these four programs do not do.

This is not all of Microsoft 365, and it does not want to look as if it were. The table says what works, what works in part and what is missing.

![A new document in the running system](images/office.jpg)

## What it is made of

| Part      | Made from                                           | Opens                                            | Saves                                 |
| --------- | --------------------------------------------------- | ------------------------------------------------ | ------------------------------------- |
| Documents | [WordCraft](https://github.com/storytold/wordcraft) | docx, docm, dotx, dotm, doc, odt, rtf            | docx, docm, dotx, dotm, odt, rtf, PDF |
| Tables    | [GridCraft](https://github.com/storytold/gridcraft) | xlsx, xlsm, xltx, xltm, xls, xlsb, ods, csv, tsv | xlsx, xlsm, ods, csv, PDF             |
| Slides    | [DeckCraft](https://github.com/storytold/deckcraft) | pptx, pptm, potx, ppsx, ppt                      | pptx, potx, ppsx, PDF                 |
| PDF       | [PdfCraft](https://github.com/storytold/pdfcraft)   | pdf                                              | pdf                                   |

They are by the ArtCraft team, under the MIT License or the Apache License 2.0, and written in Rust. The ArtCraft team does not make or support our version. [`office/`](../office/README.md) has our changes and builds the package `universal-os-office`.

What we changed:

- They have the window frame of the system, our icons, and follow light and dark.
- Their update check, community links and online services are off. New versions come with the updates of Universal OS.
- They use the fonts of the system. Before, each program brought the same 100 MB of fonts.
- **They ask before something gets lost.** Before a program writes over a Word, Excel or PowerPoint file, it opens and saves the file once in memory and compares. If a part would be missing, it says which one and offers to save a copy.

## One app in one window

Office is one icon in the dock and one window, although four programs are behind it.

![Two documents as tabs in the window of Office](images/office-tabs.jpg)

- A new document, table or presentation, and a file you open, take the place of the page of Office. This also works in full screen.
- **The house** at the top left leads back to the page. The document stays open, and "Open Now" on the page has it.
- Several documents of a kind are tabs in one window. `⌃⇥` shows the next one and `⌃W` closes one. After the last one the page comes back.
- A file from Files or the desktop opens in the window that is there.
- When you quit Office, every document with changes asks first.
- After a crash, the programs bring back what was not saved. Documents asks first. Tables keeps a copy in `~/.local/share/gridcraft/recovery` ten seconds after a change, and never one of a file with a password.

[What macOS and Windows offer for this](features/suite.md) is in a list of its own.

## Compared with Microsoft 365

"Works" means that we tried it with files made by Microsoft Office. No program here is made by Microsoft, and pages can break at another line.

| Feature                                            | State     | How                                                                      |
| -------------------------------------------------- | --------- | ------------------------------------------------------------------------ |
| Word files: text, lists, tables, pictures          | Works     | Documents                                                                |
| Tracked changes, comments, footnotes, fields       | Works     | Documents. They stay in the file                                         |
| Arabic: direction, joined letters, mixed text      | Works     | Documents, Tables and Slides, typed text too                             |
| Menus and buttons in Arabic                        | Partly    | Documents and PDF. Tables and Slides are in English                      |
| Excel files: formulas, tables, conditional formats | Works     | Tables                                                                   |
| Drawn shapes in Excel files                        | Partly    | They lose shades and links when the file is saved. Tables asks first     |
| Pivot tables, slicers                              | Partly    | They stay in the file. Making and changing them was not tried            |
| PowerPoint files: text, pictures, tables, charts   | Works     | Slides                                                                   |
| Animations                                         | Partly    | Some kinds are lost when the file is saved. Slides asks first            |
| Charts                                             | Partly    | Most kinds are shown. Stock charts are not, but stay in the file         |
| PDF: read, comment, sign, fill in                  | Works     | PDF. Tried in English and Arabic                                         |
| Old files: doc, xls, ppt                           | Partly    | They open, and are saved in the new formats                              |
| OpenDocument slides (odp)                          | Missing   | LibreOffice from the Store                                               |
| Macros (VBA)                                       | Missing   | They stay in docm and xlsm files and never run. LibreOffice runs some    |
| Password on a new file                             | Not tried |                                                                          |
| Printing on paper                                  | Works     | All four programs. Tried with a pretend printer, not with a real one     |
| Working on one file together, at the same time     | Missing   | The free web version of Microsoft 365, or Google Docs, as apps in Office |
| Outlook                                            | Partly    | Mail and Calendar are built in. They do not know Exchange                |
| OneNote                                            | Partly    | Notes is built in and simpler. OneNote itself is a web app in Office     |
| OneDrive                                           | Partly    | A web app in Office. Its files do not appear in Files                    |
| Teams                                              | Partly    | A web app in Office                                                      |
| Forms                                              | Partly    | A web app in Office                                                      |
| Access, Publisher, Visio                           | Missing   | LibreOffice has programs for similar work, with other files              |
| Copilot                                            | Missing   | On purpose                                                               |

## How we chose

We built and tried the candidates on Debian 13 without a graphics card and with 2 GB of memory, in December 2026. The files are 54: public test files from Apache POI and LibreOffice, and three Arabic ones of our own.

| Question                                     | The four programs                                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Files that opened and could be saved         | 54 of 54                                                                                                    |
| Files where saving loses a part              | 7. The program asks for each of them                                                                        |
| Pages in LibreOffice before and after saving | The same for 26 of 27 Word files and all 13 presentations. 5 of 14 tables print on a few pages more or less |
| The one Word file that changed               | A report with tables inside tables. Its layout breaks, its text stays                                       |
| Results of formulas, compared with Excel     | 9,356 of 9,359                                                                                              |
| First window                                 | 0.3 to 0.6 seconds, 0.9 for a document of 52 pages                                                          |
| Memory of one program with a small file      | 110 to 135 MB                                                                                               |
| Work for the processor while nothing happens | None. Only the blinking cursor of Documents took a fifth of one processor core, without a graphics card     |
| Connections to the internet                  | None in 11 starts                                                                                           |
| Size of all four together                    | 136 MB to download, 620 MB on the disk                                                                      |

- **One program for everything** exists too: [OfficeCraft](https://github.com/HarshaChittella/officecraft) puts the same four into tabs. We built it for Linux, and it runs. It has older versions of the four, brings the same fonts several times (450 MB), and its makers build it only for Windows and Mac. Another program with the same name has no license, so nobody may use its code.
- **LibreOffice** is older and knows more: macros, databases, odp, large and unusual files. It takes 335 MB to download and 811 MB on the disk. License: MPL-2.0.
- **ONLYOFFICE** looks and works most like Microsoft Office. 416 MB to download, 1.1 GB on the disk. License: AGPL-3.0.
- **Collabora Office** is LibreOffice with another interface. 474 MB to download, 1.3 GB on the disk. License: MPL-2.0.

So the small programs are there from the start, and LibreOffice and ONLYOFFICE are one click away under **Other Programs** in Office. Both can be the default for a kind of file. We did not compare them with each other by pictures: LibreOffice was the measure for our own programs.

## Good to know

- Files can be opened from Files or in the program. Dragging a file into the window of a program does not work.
- Aptos, the font of new Word files, belongs to Microsoft. Another font takes its place, so lines can break elsewhere. Calibri, Cambria, Arial and Times New Roman have free fonts with the same widths.
- "Save a Copy" suggests the name of the file with "copy" behind it. In Tables the file dialog does not start in the folder of the file.
- When the notes of a slide have a page number, a date or a footer, saving drops them. Slides asks only if words are lost.
