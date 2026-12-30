# Publish your app in u store

u store is the shop window of this project: our own apps, and good free apps that somebody tried and chose. It is one file in this repository, [`stores/uos/index.json`](../stores/uos/index.json). Every computer with Universal OS reads the newest version of it from here once a day, so an app appears without an update of the system.

Everybody can propose an app, also one that somebody else makes.

## What fits

- It does something useful, starts, and does not lose the work of people.
- It is free to use. Open source is preferred. Another license is possible when it is named.
- It says truthfully what it does with data. No hidden tracking, no other programs that come along.
- You may publish it: it is yours, or its license allows it.
- Its name and its pictures belong to it. No name or icon that people take for another product.

## Four kinds of apps

| `from.type` | What it is                       | What people get                                                                                                  |
| ----------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `flathub`   | An app at [Flathub][1]           | Flathub's own version, with its signatures and its updates. The best way for nearly every app                    |
| `bundle`    | A `.flatpak` file of a release   | Exactly that file: size and SHA-256 are checked before anything is unpacked. A new version is a new pull request |
| `web`       | A website that works like an app | A window, an icon and a sign-in of its own                                                                       |
| `builtin`   | A part of Universal OS itself    | It opens. Only for apps of this repository                                                                       |

There is no kind for scripts, `.deb` files or programs without a sandbox, and there will be none.

[1]: https://docs.flathub.org/docs/for-app-authors/submission

## Propose it

1. Add one file, `stores/uos/apps/<id>.json`:

   ```json
   {
     "$schema": "../schema.json",
     "id": "my-app",
     "name": "My App",
     "summary": "What it is, in a few words",
     "description": ["One paragraph of plain text.", "Another one."],
     "developer": "Your name or your project",
     "license": "GPL-3.0-or-later",
     "website": "https://example.com/",
     "category": "utilities",
     "from": { "type": "flathub", "app": "com.example.MyApp" },
     "memory": 2
   }
   ```

   [`schema.json`](../stores/uos/schema.json) knows every line, and editors that read `$schema` help while you type. An app that is made in this repository has its file next to its source instead, as `store-entry.json`.

2. Make the index and check it:

   ```sh
   npm ci
   npm run store
   npm test
   ```

3. Open a pull request with both files. Say on which computer you tried the app, and how much memory it had.

For a bundle, `from` has more lines. They come from the file itself:

```json
"from": {
  "type": "bundle",
  "app": "com.example.MyApp",
  "version": "1.2.0",
  "url": "https://github.com/you/my-app/releases/download/v1.2.0/my-app.x86_64.flatpak",
  "sha256": "…",
  "size": 41200312,
  "installed": 98000000,
  "runtime": "org.freedesktop.Platform/x86_64/25.08"
}
```

```sh
sha256sum my-app.x86_64.flatpak
stat -c %s my-app.x86_64.flatpak
```

Good to have:

- `permissions`: what a bundle may use. The Store says it in plain words. For apps from Flathub it is known already.
- `limits`: what does not work yet. People forgive what they know before.
- `words`: other words that people search for.
- `insteadOf`: well-known apps that yours can take the place of, and why. Whoever searches for one of them sees yours next to it.

## What happens then

- A test checks the file. A person looks at the app: what it does, what it may use, whether the words are true.
- The workflow "Test apps" installs the app, starts it with 2 GB of memory and without a graphics card, and takes a picture. The Store shows the result with its date. See [`stores/tested.json`](../stores/tested.json).
- After the merge the app is in the Store of every computer within an hour.

An app leaves when it stops working, changes for the worse, or its maker asks for it. Who has it keeps it.

## How it is kept safe

- The computer reads the index only from this repository, over HTTPS. Everything in it is checked against the schema again. An index that is broken, or bigger than 2 MB, is thrown away, and the last good one stays.
- The page of the Store only says which app is wanted, by its `id`. The bridge looks up the address and the checksum itself.
- A bundle is a file of a release at GitHub. The bridge loads at most as much as `size` says, compares the SHA-256, and only then gives it to Flatpak. Without a matching checksum nothing is unpacked and nothing runs.
- Apps run in the sandbox of Flatpak, as the user, never as root.

**Not there yet: a signature of the index.** Whoever can write to the branch `main` of this repository can change what u store offers. The keys for updates do not exist yet ([releasing](releasing.md)). When they do, the index gets a signature of that key as `index.json.asc`, and a computer that knows the key refuses an index without it. Until then the protection is the account on GitHub, HTTPS, and the review of every pull request.
