# Moving from Windows

The goal is that nobody loses a file, and that every program has a way back. Files can move completely, and programs move together with their data.

Windows programs are harder than files, because they are tied to the registry, services, drivers and licences of one Windows installation. So there are three ways, from the lightest to the most complete: the Linux version with the old data, the Windows program itself with its data, or the whole old Windows.

**The short way:** start the computer from the USB drive with Universal OS. The installation opens by itself. Choose "Replace Windows", and then the files and programs that stay, each program with or without its data. Nothing has to be prepared in Windows. See [Choose during the installation](#choose-during-the-installation).

> **Status:** the whole way works in virtual computers: the window "Move to Universal OS" in Windows, the installation in the place of Windows, the transfer of files, programs and sign-ins, the comparison of every file, and the removal of Windows. It is tried again with every change, on a disk with a copy of Windows Server and made-up personal files. It has not been tried on a real computer yet, and only small Windows programs have been started afterwards.

## Choose during the installation

The installer opens the partition of Windows read-only and finds everything itself:

- **Files.** Every folder of every person, and what lies outside of them, with its size. Everything is kept unless you turn it off.
- **Programs.** The desktop programs and those of the Microsoft Store, from the registry of Windows. For each one you choose whether it stays, and whether its data stays. The page says whether the Linux version is installed or the Windows version is used, and whether you sign in once.
- **Data.** Settings, chats, projects, saved games and the like, from the folders in which each program keeps them. For programs in the [list](../migration/app-map.json) these places are known. For others, folders and registry keys with the name of the program are taken. Caches are left behind, because programs create them again.

After the first start, "Bring Your Things" copies the files and the data from the old partition, installs the programs, and compares every file. Windows remains on the disk until you remove it yourself.

**What stays signed in:** programs that keep their sign-in in open files, such as Firefox, Thunderbird, Telegram, FileZilla, Claude Code and your SSH keys. **What asks once:** programs whose sign-in Windows has locked for one computer, such as Chrome, Edge, Brave and Visual Studio Code. Nobody can open those outside of that Windows, so Universal OS does not try. The same is true for passwords that are saved in Chrome, Edge and Brave: synchronise them with your account, or export them, before you install.

If you want to take these sign-ins and passwords along too, use the next section before the installation. It is optional.

The programs are those of the person who was signed in to Windows last. The files of everybody else are kept too. Before you start, shut Windows down completely, not into sleep, so that its files are complete.

## Move to Universal OS (optional)

Double-click `migration/windows/Move to Universal OS.cmd` in Windows 10 or 11. Nothing is installed and nothing is downloaded. The window is available in English and Arabic.

1. **Files.** It shows the files on every drive with their sizes, also those outside the personal folders, such as a video directly on the Windows drive. You choose for each folder or file whether it is kept or left behind. Everything you do not decide about is kept and listed as undecided. Files outside your personal folders go to `From Windows`, into a folder for their drive, such as `From Windows/Drive C/Old photos`. Temporary files of programs are one decision and are left behind at first, because programs create them again. The contents of the Recycle Bin on the Windows drive are not kept. Only folders with certain names belong to them; the list is `$TemporaryFolders` in `migration/windows/Programs.ps1`. The folders in which programs keep their settings are shown one by one with their size, in three groups: folders of programs that you transfer, folders of programs that you do not transfer, which are left behind as well, and folders that belong to no listed program, which are kept.
2. **Programs.** For each program you choose whether it is transferred, and whether its data is included. The window shows which version you receive and whether the program is expected to be ready, requires one step from you, or cannot be transferred, with the reason. A program without a Linux version is tried with its Windows version, and a possible replacement is named next to it.
3. **Sign-ins.** You choose one password for the move. It locks everything that gives access to an account. The sign-ins of Edge, Chrome and Brave are saved by a small extension that you add to the browser yourself, for each profile.
4. **Summary.** It shows every choice, the required and the available space, and the location of the package. It also names the largest folders of your programs, and you can leave them out. What a program can download again is left out at first. For a real move, it also says whether the Windows drive has enough space for the replacement (see [Space on the Windows drive](#space-on-the-windows-drive)).

Nothing is written until you select "Create the package". Windows is not changed, and nothing is sent anywhere. Programs whose data is copied must be closed first, and the window names them. Every copy is read again and compared with its original. If you stop the process, the incomplete package is removed.

### Space on the Windows drive

The installer makes the Windows partition smaller and places Universal OS behind it. Until you confirm the move, everything that you transfer therefore exists twice. The summary and the last page show the calculation of the installer, in units of 1,000,000,000 bytes:

- **Required:** 12 GB for the system, all files that you keep on the Windows drive, all parts of the programs that you transfer, and 2 percent. At least 16 GB are required. A part of a program that lies in a kept folder on the Windows drive does not count again, because both copies share their space. Parts on another drive that cannot be pulled out do not count now, also when that drive is another partition on the disk of Windows. The replacement does not touch it, so they are transferred last, when there is enough space. Parts on a drive that can be pulled out count in full, and what is in the package counts wherever it came from.
- **Can be made available:** the free space and the page and sleep files of Windows, without 2 GB that Windows needs. A package on the Windows drive requires space there too.

If space is missing, the window states how much. It opens the storage page of Windows, where you can delete temporary files, and lists the largest folders, so that you can leave them behind or move them to another drive. Below them, it shows how much space the other built-in drives have. Universal OS deletes nothing itself. When you return to the window, it calculates the available space, the temporary files and the largest folders again; "Calculate again" does so for the whole drive. You can create the package before there is enough space, but the replacement cannot start.

### The package

The package is one folder with the name `Universal OS Move`:

| Part           | Content                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `move.json`    | Your choices, and what was left out with the reason                      |
| `files.sha256` | A checksum for every file                                                |
| `data/`        | The data of the programs, and the programs whose Windows version is used |
| `signin/`      | The encrypted files of the browser extension                             |
| `locked/`      | Files that give access to an account, encrypted with your password       |
| `files/`       | Only in a trial: copies of the files that you chose to keep              |

In the actual move your files remain in place and are transferred from there. For a trial, the window can create a virtual disk (`.vhdx`) for a virtual machine. Windows asks for your permission, because only an administrator can create a virtual disk.

### Sign-ins of the browsers

Choose a password in the window first. It then shows these steps for each browser. Repeat them in each profile that you use:

1. Open `edge://extensions`, `chrome://extensions` or `brave://extensions` in the address bar.
2. Turn on **Developer mode**.
3. Select **Load unpacked** and choose the folder `migration/extension`.
4. A page opens automatically. Enter the name of the profile, which the window shows, and the password of the window, and select **Save the file**. The file is in the Downloads folder.
5. Return to the window and choose the file. The window checks that your password opens it. Then remove the extension.

The file contains the cookies, bookmarks, history and the names of the extensions of one profile. It is encrypted with your password (AES-256-GCM, with a key from PBKDF2-HMAC-SHA256 and 600,000 rounds). The extension has no access to the network, and nothing is stored without encryption. Passwords are not included, because a browser does not give them to an extension.

Some websites bind a sign-in to one computer. They ask you to sign in again. Do not sign out of a website in Windows before the move is complete, because signing out also ends the sign-in in the file.

### Saved passwords

A browser hands over its passwords only through its own export. The window shows the steps for Edge, Chrome and Brave, and you choose the exported file for each profile. It is stored only in a locked form. **Anyone who opens the exported file can read your passwords**, so the window offers to delete it at the end, and deletes it only when you select the button.

### Files that give access to an account

Some programs keep their sign-in in files that lie open for you, for example Telegram, Firefox, Claude Code, FileZilla and your SSH keys. These files are only in the folder `locked/`, encrypted with your password (AES-256-CBC with HMAC-SHA256, and a key from PBKDF2-HMAC-SHA256 with 600,000 rounds). A list of their names is encrypted as well. GitHub CLI is asked for its sign-in with its own command, and only if you agree.

What Windows has locked for one computer is not copied, and the window says so. If you do not choose a password, you decide in the summary to continue without these files, and you sign in again.

## The journey

1. **Install in the place of Windows.** In the installer, choose "Replace Windows", and then the files and programs that stay. If you created a package with "Move to Universal OS", its choices are shown there. The installer makes the Windows partition smaller, installs Universal OS in the space behind it, and leaves all other partitions as they are. Before the last button you see how much space is required and what takes the most of it. Windows and all its files remain, and you can go back to it. The installer refuses, with the reason, when it cannot do this safely, for example with BitLocker or Fast Startup.
2. **Copy the files.** Windows is opened read-only. Every file is copied, compared by checksum, and listed in a report. A file that fails is named, never skipped in silence. Files outside the personal folders are shown too, so you can choose them.
3. **Bring over the rest.** Bookmarks, wallpaper, language, keyboard layout and Wi-Fi networks. Wi-Fi passwords are copied only if you agree.
4. **Bring the programs with their data**, from the plan. You see each choice first and can change it:
   - **Linux version, with the old data.** The data is put where the new version looks for it.
   - **The Windows program itself, with its data.** The program, its data and its registry keys keep their folders in a private Wine space. If it does not start, the maker's installer is used, and the data stays.
   - **The whole old Windows**, on a strong computer: it starts inside the Windows space, with every program and login as it was.
   - **Steam games** are copied and then checked by Steam, so most of a game is not downloaded again.
5. **Confirm.** The Windows partition stays until you remove it yourself with "Remove Windows". This window first compares every file that you keep with its copy and names everything that is missing, different or cannot be read. Windows can only be removed when nothing is open. Then its space joins the system. This cannot be undone.

**To go back**, choose "Go Back to Windows" in "Remove Windows", or in the installer on the USB drive when Universal OS does not start. This is possible until you remove Windows. Everything that was created in Universal OS is deleted. The installer also gives Windows its full space again. After going back from "Remove Windows", the drive of Windows works but remains smaller, until you choose "Go Back to Windows" in the installer as well, because Universal OS cannot change the space that it runs from. On a computer with UEFI, you can also only choose Windows in the start menu, and both systems remain. A computer that starts with a BIOS cannot do that, because the partition table is a different one: there, Windows starts again only after you go back.

## Run the scanner

In Windows PowerShell, from the project folder:

```powershell
powershell -ExecutionPolicy RemoteSigned -File migration\windows\Get-MigrationPlan.ps1 -OutFile "$HOME\plan.json"
```

It needs no administrator rights and no network, and writes only the file you name. Counting files stops after 45 seconds unless you change `-MaxSeconds`. `-SkipSizes` leaves the counting out.

It never reads passwords, Wi-Fi keys, cookies, browser databases, product keys, or the contents of your files, and it does not save file names. The plan does list your programs, so keep it private. For each one it says which data was found, whether you have to sign in again, and whether a copy of the program is worth trying. That is a guess from the outside, not a promise.

Programs are matched with [`migration/app-map.json`](../migration/app-map.json). Each entry says where its claims come from. A program that is not in the list is reported as "not known yet", never guessed.

## Copy programs with their data

First see what would be copied. This copies nothing:

```powershell
powershell -ExecutionPolicy RemoteSigned -File migration\windows\Copy-Programs.ps1 -List
```

Then close the programs and copy the ones you want to a new folder, best on another drive:

```powershell
powershell -ExecutionPolicy RemoteSigned -Command "migration\windows\Copy-Programs.ps1 -Program 'Telegram*','VLC*' -To E:\move"
```

- For known programs the list says where the data is. For others the tool looks for folders with the name of the program and marks them as a guess.
- A program that is running is refused, because its data may be half written.
- Every file is read again after the copy and compared by checksum. What could not be copied is named at the end.
- Nothing on the Windows computer is changed.

**The folder can open your accounts.** Whoever has it can read your chats. Keep it on an encrypted drive and delete it after the move.

On the new system, compare the files and put them in place:

```sh
node migration/restore.mjs /media/you/move --check
node migration/restore.mjs /media/you/move
```

What is already there is moved aside, never overwritten.

### What comes back signed in

| Program                                 | What comes along                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Firefox, Thunderbird                    | The whole profile, with saved passwords                                                   |
| Telegram                                | The account. Do not use the old and the new copy at the same time                         |
| Chrome, Edge, Brave                     | Bookmarks and history, the sign-ins with the extension, and the passwords with the export |
| Discord, Slack, Spotify, Zoom, WhatsApp | You sign in again, and what is kept on their servers comes back                           |

These claims come from the makers' pages and source code, and some from forums. `app-map.json` names the source of each.

## Cases to handle

| Case                                 | What happens                                                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BitLocker is on                      | You save the recovery key first. The partition is not resized until Windows has unlocked it or suspended the protection                                                                                               |
| Links, folders that cannot be opened | They are not followed or copied. The last page and `move.json` name them, at most 300 for each folder or file that you keep                                                                                           |
| OneDrive files                       | What is on the drive is transferred like any other file: `system/ntfs/cloud.c` lets ntfs-3g read it. Files that are only online are counted apart and named. Download them in Windows first, or they stay in OneDrive |
| The disk is full                     | The files go to another drive, or you free some space. The scanner uses 40 GB for the system, which is a first estimate                                                                                               |
| MBR disks                            | The installer replaces the table with a GPT, and saves the old one. "Go Back to Windows" restores it                                                                                                                  |
| Windows is asleep, not shut down     | Fast Startup leaves the partition in use. It needs a full shutdown before the copy                                                                                                                                    |
| Other users of the computer          | The scanner sees only the user who runs it. Each person needs a plan                                                                                                                                                  |

## What cannot move

- Hardware drivers of Windows
- Licences and activations of installed programs, and programs with drivers or services
- Programs that work only on Windows, such as some CAD programs and games with strict anti-cheat
- Logins that Windows encrypts for one computer, unless the whole old Windows moves. Sign in again, or use the sync of your browser or password manager
- Files encrypted by Windows (EFS), unless you decrypt them first
- Additional data streams of NTFS files, such as the note that a file came from the internet. The
  contents of the files themselves are transferred in full
- Files that exist only online, until they are downloaded
