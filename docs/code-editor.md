# The code editor: RSCode and ucode

[RSCode](https://github.com/rokartur/rscode) is VS Code written anew in Rust, by people who are not connected with Microsoft. **ucode** is our changed build of it. It puts right what kept RSCode from taking the place of VS Code here: lines that begin with Arabic, the work without a graphics card, and what was missing for JavaScript and TypeScript.

u store offers ucode as the lighter choice for whoever looks for VS Code ([`store-entry.json`](../apps/code/store-entry.json)). VS Code and VSCodium stay in the Store too.

## What we change

Each change is one file in [`apps/code/patches`](../apps/code/patches), for one exact commit of RSCode. Its first lines say what it does, why, and where it comes from. The files bring their own tests.

| Patch                   | What it does                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `vendored-renderer`     | Takes the part that draws into the source, unchanged, so that it can be changed                        |
| `left-to-right-base`    | Lines of code and labels keep their direction when they begin with Arabic                              |
| `bidi-lines`            | Order, wrapping, cursor, clicks, selection and search hits in lines with Arabic, as in VS Code         |
| `product-name`          | Name, data folder and first settings come from one file                                                |
| `flatpak-settings`      | Takes over settings, keys, snippets and extensions of VS Code and VSCodium from Flathub                |
| `processor-renderer`    | Without a graphics card the processor draws, and only the parts of the window that have changed        |
| `rows-above-the-parts`  | The status bar stays in the window when it has our frame and the search row                            |
| `light-typescript`      | More projects stay on the light service, and Rename finds the uses in other files of CommonJS projects |
| `less-to-draw`          | A key draws the editor, not the whole window, and the outline waits until the letters stop             |
| `quiet-before-webviews` | Nothing runs while the editor waits                                                                    |
| `preview-lists`         | Arabic items of a list stand beside their bullets in the preview of Markdown                           |

With a graphics card, drawing goes the same way as in RSCode.

## How it is built

```sh
node apps/code/build/prepare.mjs <empty folder>          # RSCode at our commit, the patches, the name, the notices
apps/code/build/tree.sh <folder>                         # the parts of VS Code around the program
cargo build --release -p app --locked                    # in <folder>/native
apps/code/build/flatpak.sh <folder> <folder for the result>
```

The workflow [Code editor](../.github/workflows/code-editor.yml) does this on GitHub and keeps the Flatpak as a file of the run. It also runs the tests of RSCode with ours among them. The Flatpak is packed by the scripts of RSCode. The commits of the sources and the hashes of the extensions that come with it are in [`product.json`](../apps/code/product.json).

**Name and icon** are in one place: `product.json` (name, id, command, data folder), `icon.svg` and `letterpress.svg` in [`apps/code`](../apps/code). `node apps/code/build/icon.mjs` draws the icon anew. When the id changes, `EDITORS` in the bridge has to follow; a test says so.

To change a patch: `node apps/code/build/patches.mjs <folder>` writes the commits of the folder back as patches, each commit that ends in `Patch: <name>`.

## Settings

Our first settings are in [`apps/code/settings.json`](../apps/code/settings.json): the frame of the system with the red, yellow and green buttons, light and dark with the system, the fonts of the system, no usage data, no search for updates. In ucode they are the defaults, so there is no settings file until the user changes something; `settings` in `product.json` holds what differs there. On its first start it copies the settings of an installed RSCode once, or offers to import those of VS Code.

For RSCode the bridge ([`code_editor.rs`](../system/src/code_editor.rs)) writes them to `~/.rscode/User/settings.json` when there is no such file. For both editors it also does two things:

- **Open With.** The apps only say that they open folders. They are added for text and source code, behind the other apps, and never as the default.
- **Tools.** They find compilers that are installed as parts of Flatpak.

## Compilers and other tools

The terminal runs next to the app, in its sandbox. Git, C, C++, Python, CMake and GDB are there from the start. More comes from Flathub:

```sh
flatpak install --user flathub org.freedesktop.Sdk.Extension.node24//25.08
```

| For                | Name instead of `node24` | Download |
| ------------------ | ------------------------ | -------- |
| JavaScript         | `node24`                 | 30 MB    |
| Go                 | `golang`                 | 76 MB    |
| C and C++ (clangd) | `llvm21`                 | 126 MB   |
| Rust               | `rust-stable`            | 599 MB   |
| Java               | `openjdk21`              | 593 MB   |

They are found when the app is started again from the dock or the launcher. For a shell on the computer itself, outside the sandbox, run `flatpak-spawn --host bash` in the terminal of the editor.

The sandbox protects little here: like VS Code, the app may read all files of the user and start programs.

## Compared with VS Code

Flatpaks, each row on one virtual machine of GitHub, limited to 2 processor cores and 2 GB of memory, **without a graphics card**, Debian 13, labwc 0.8.3, the middle of three runs, December 2026. Different rows may come from different machines, so compare inside a row. Memory is the proportional set size of all processes of the app. For the processor, 100 % is one core.

|                                           | RSCode 1.151.0.5 | ucode 1.151.0.1 | VS Code 1.151.1 | VSCodium 1.143 |
| ----------------------------------------- | ---------------- | --------------- | --------------- | -------------- |
| Memory, no project                        | 377 MB           | 258 MB          | 813 MB          | 593 MB         |
| Memory, TanStack Query 5.90               | 585 MB           | 422 MB          | 1,183 MB        | 953 MB         |
| Memory, Vue 3.5 (own TypeScript)          | 999 MB           | 467 MB          | 1,275 MB        | 1,048 MB       |
| Text of the file visible after            | 3.2 s            | 1.9 s           | 4.8 s           | 6.4 s          |
| Extensions ready after                    | 3.7 s            | 2.4 s           | 8.6 s           | 9.4 s          |
| Processor, waiting                        | 0.9 %            | 0.1 %           | 0.3 %           | 0.5 %          |
| Processor, waiting with a blinking cursor | 6.2 %            | 1.0 %           | 1.1 %           | 1.2 %          |
| Processor, holding the key Down           | 150 %            | 16 %            | 37 %            | 35 %           |
| Processor, typing ten letters a second    | 170 %            | 18 %            | 33 %            | 33 %           |
| Download of the app                       | 115 MB           | 117 MB          | 271 MB          | 221 MB         |
| Download of its runtime, when needed      | 0.9 GB           | 0.9 GB          | 0.7 GB          | 0.7 GB         |

ucode draws without a graphics card by itself, and only what has changed. RSCode draws the whole window with Vulkan, which is slow on a processor. A project that names a TypeScript of its own stays on the light service, until you choose "Use Workspace Version". It is counted here without that choice, as in VS Code. Drawing with a graphics card has not been measured.

Tried in the Flatpak with extensions from Open VSX: definitions, completions, hints and mistakes in JavaScript, TypeScript, Python, C++ and Rust, debugging in JavaScript, Python and C++, Git, tasks, the terminal, formatting with Prettier. "Rename Symbol" changed the same lines as in VS Code in a TypeScript project, a CommonJS project and TanStack Query.

## Arabic

In ucode, a line of code keeps its direction when it begins with Arabic: `//`, `#`, quotes and the space in front stay in their place, and a long line goes on in the next row in the right order. Cursor, selection, clicks and search hits are on the letters that you see, with diacritics, the zero-width non-joiner, Persian and Hebrew too. In the preview of Markdown, Arabic items stand beside their bullets. The shortcuts work with the Arabic layout.

This was compared with VSCodium by picture, with the same texts: in all 285 places that the cursor took on eight mixed lines, it stood where VSCodium has it.

What differs still: long Arabic paragraphs inside a hover box may wrap in the wrong order, and lines of more than 10,000 characters are placed as in RSCode.

RSCode itself turns such a line around as a whole, which is [known to its makers](https://github.com/rokartur/rscode/issues/910).

## License and name

- RSCode is under Apache-2.0, © 2026 Artur Rok. The parts from VS Code are under MIT, © Microsoft Corporation. The part that draws is from gpui-fast by Longbridge, under Apache-2.0. `LICENSE.txt`, `NOTICE.txt` and `ThirdPartyNotices.txt` are inside the app.
- Our changes are under Apache-2.0 too. As section 4 of the license asks, each changed source file says at its top that it was changed, and `NOTICE.txt` lists the changes.
- The license gives no right to the name RSCode. So the changed build has its own name, icon, id and data folder, and only says that it is based on RSCode.
- "Visual Studio Code" is a trademark of Microsoft. We only name it to compare.
- Extensions come from Open VSX. The marketplace of Microsoft, and some of its extensions such as C/C++, may only be used with its own products.

## A new version

1. Write the new commit of RSCode into `product.json`, raise `release`, make the folder anew and repair the patches that no longer fit.
2. Push to a branch `work/code-…`: the workflow builds and tests.
3. Install the Flatpak, open a project, and look at the window buttons and the terminal.
4. Make a release for it, which must not become the "latest" one: `gh release create ucode-1.151.0.1 ucode-1.151.0.1-linux-x64.flatpak --latest=false --title "ucode 1.151.0.1"`
5. Write version, address, SHA-256 and size into [`store-entry.json`](../apps/code/store-entry.json), and make the catalogue anew: `npm run store`.
