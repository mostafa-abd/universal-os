# How apps are tested

The Store says "Works" only about apps that were really installed and started. The workflow [Test apps](../.github/workflows/test-apps.yml) does that every Saturday, and whenever somebody starts it by hand. The results are in [`stores/tested.json`](../stores/tested.json). Every computer reads the newest ones from here once a day.

## What is tested

- The Linux apps of u store, and the 60 most popular apps of Flathub.
- The web apps of u store and of [`stores/web-apps.js`](../stores/web-apps.js), in a window of the Browser.
- Known Windows programs from [`stores/windows-apps.js`](../stores/windows-apps.js). The bridge loads and installs them through Wine, with the same code as on Universal OS.

## How

Each app is alone in a container of Debian 13 with labwc, the window manager of Universal OS. There is no graphics card, so everything is drawn by the processor. An app gets 2 GB of memory and 1 GB of swap. Then:

1. It is installed and started.
2. A window has to come within 150 seconds. 25 seconds later a picture is taken, and the memory of all its processes is added up.
3. It has to be open still, with something in its window.
4. It is removed with its data.

| Result                   | What the Store says                                                       |
| ------------------------ | ------------------------------------------------------------------------- |
| Works                    | "Works", and how much memory it needs when that is more than 700 MB       |
| Has problems             | What happened: no window, it closed by itself, an empty window, and so on |
| Not tested, or not clear | No word about it. Who made it and how many people get it is shown instead |

## Somebody has to look

A window can also show an error. So the pictures of a run are looked at, and what they show is written into [`stores/test-notes.json`](../stores/test-notes.json), which wins over the result of the machine. `unsure` takes an app out of the list, for example when it only shows a question.

```sh
gh run download <number of the run> --dir results
node scripts/test-apps/merge.mjs results
```

## What this does not tell

- Nobody signed in, played a film or saved a file. "Works" means that it starts and shows itself.
- An app that needs a graphics card can fail here and work on a real computer.
- Android apps are not tested, because Waydroid needs a kernel that these machines do not have.
