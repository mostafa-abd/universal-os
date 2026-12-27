# Makes the disk for test-move.py on a real Windows: the places of a usual old computer, files of all kinds,
# programs, and the folder that "Move to Universal OS" writes. Only for a computer that is thrown away
# afterwards, because it creates files and programs all over drive C.
#   move-prepare.ps1 -Out FOLDER
param([Parameter(Mandatory)] [string] $Out)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'This is not for a computer that somebody uses.' }
$tools = Join-Path $PSScriptRoot '..\migration\windows'
foreach ($part in 'Common', 'Programs', 'Move-Files', 'Lock', 'Move-Package', 'Move-Space', 'Move-Work') { . (Join-Path $tools "$part.ps1") }
[void] [IO.Directory]::CreateDirectory($Out)
$Out = (Resolve-Path $Out).Path
$me = $env:USERPROFILE
$ar = { param([int[]] $Letters) -join ($Letters | ForEach-Object { [char] $_ }) }
$photos = & $ar 0x635, 0x648, 0x631
$song = & $ar 0x623, 0x63a, 0x646, 0x64a, 0x629
function Say([string] $Text) { Write-Host "$(Get-Date -Format HH:mm:ss) $Text" }

# --- The files ----------------------------------------------------------------

$random = New-Object Random 7
function New-Data([string] $Path, [long] $Bytes) {
    [void] [IO.Directory]::CreateDirectory("\\?\$(Split-Path $Path)")
    $file = [IO.File]::Create("\\?\$Path")
    try {
        $piece = New-Object byte[] ([Math]::Min($Bytes, 4MB))
        for ($left = $Bytes; $left -gt 0; $left -= $piece.Length) { $random.NextBytes($piece); $file.Write($piece, 0, [int] [Math]::Min($left, $piece.Length)) }
    } finally { $file.Dispose() }
    [IO.File]::SetLastWriteTimeUtc("\\?\$Path", ([datetime] '2019-03-04T05:06:07').AddHours($random.Next(40000)))
}
Say 'Files'
foreach ($i in 1..250) { New-Data "$me\Documents\Work\Report $i.docx" $random.Next(1, 90000) }
foreach ($i in 1..60) { New-Data "$me\Pictures\$photos\$photos $i.jpg" $random.Next(100000, 3000000) }
New-Data "$me\Downloads\Course\Lesson 1.mp4" 700MB
New-Data "$me\Desktop\$song.mp3" 5MB
New-Data "$me\Desktop\A name with & signs (1) #2 'three' 100%.txt" 100
New-Data "$me\Music\Empty.txt" 0
New-Data "C:\Work\Project\.git\config" 300
New-Data "C:\Work\Project\src\main.c" 2000
New-Data "C:\Family film.mkv" 300MB
New-Data "C:\Left behind\old.iso" 60MB
New-Data "C:\Work\$('A long name ' * 9)\$('another long name ' * 8)\$('and one more ' * 8)\end.txt" 50
New-Data "C:\Work\$(($photos * 40))\$(($song * 24)).txt" 50
[void] [IO.Directory]::CreateDirectory('C:\Work\Nothing in it')
Set-Content 'C:\Work\Project\src\main.c' -Stream 'Zone.Identifier' -Value "[ZoneTransfer]`r`nZoneId=3"
[IO.File]::SetAttributes('C:\Work\Project\.git\config', 'Hidden, ReadOnly')
[void] (New-Item -ItemType Junction -Path 'C:\Work\To documents' -Target "$me\Documents")
[void] (New-Item -ItemType HardLink -Path 'C:\Work\Same.txt' -Target 'C:\Work\Project\src\main.c')
New-Data 'C:\Work\Small on disk.log' 10
[IO.File]::WriteAllText('C:\Work\Small on disk.log', ('the same line again' + "`r`n") * 200000)
& compact.exe /c /q 'C:\Work\Small on disk.log' | Out-Null

# --- Programs that Windows lists ----------------------------------------------

Say 'Programs'
function Add-Program([string] $Name, [string] $Folder, [string] $Exe) {
    $key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$Name"
    [void] (New-Item $key -Force)
    foreach ($pair in @{ DisplayName = $Name; DisplayVersion = '1.2'; Publisher = 'Somebody'; InstallLocation = $Folder; DisplayIcon = "$Folder\$Exe"; UninstallString = "$Folder\$Exe /u" }.GetEnumerator()) {
        [void] (New-ItemProperty $key -Name $pair.Key -Value $pair.Value -Force)
    }
}
# A small program of Windows itself, so that it can really be started.
New-Data 'C:\Program Files\Trial Notes\readme.txt' 400
Copy-Item "$env:windir\System32\notepad.exe" 'C:\Program Files\Trial Notes\Trial Notes.exe'
New-Data "$env:APPDATA\Trial Notes\notes.db" 40000
[void] (New-Item 'HKCU:\Software\Trial Notes' -Force); [void] (New-ItemProperty 'HKCU:\Software\Trial Notes' -Name Colour -Value 'blue' -Force)
Add-Program 'Trial Notes' 'C:\Program Files\Trial Notes' 'Trial Notes.exe'
# One whose account lies open in its files. Its Linux version takes them.
New-Data "$env:APPDATA\FileZilla\sitemanager.xml" 3000
Add-Program 'FileZilla 3.68.1' 'C:\Program Files\FileZilla FTP Client' 'filezilla.exe'

# --- The disk --------------------------------------------------------------------

Say 'The disk'
$disk = "$Out\disk.vhdx"
@"
create vdisk file="$disk" maximum=244198 type=expandable
select vdisk file="$disk"
attach vdisk
convert mbr
create partition primary size=50
format fs=ntfs quick
active
assign letter=S
create partition primary size=129950
format fs=ntfs quick
assign letter=W
create partition primary size=42000
format fs=ntfs quick
assign letter=E
create partition primary
format fs=ntfs quick
assign letter=F
"@ | Set-Content "$Out\disk.txt" -Encoding ascii
& diskpart.exe /s "$Out\disk.txt" | Out-Host
if ($LASTEXITCODE -or -not (Test-Path 'F:\')) { throw 'The disk was not made.' }
New-Data 'E:\Series\Season 1\one.mkv' 80MB
New-Data "E:\$photos\old.jpg" 200000
New-Data 'F:\Backup\letters.zip' 900000
Copy-Item "$env:windir\System32\notepad.exe" "$Out\exe"
New-Data 'E:\Games\Trial Game\data.pak' 120MB
Copy-Item "$Out\exe" 'E:\Games\Trial Game\Trial Game.exe'
Add-Program 'Trial Game' 'E:\Games\Trial Game' 'Trial Game.exe'

# --- What the window does -------------------------------------------------------

Say 'Looking for programs and files'
$found = Find-Thing (Join-Path $PSScriptRoot '..\migration\app-map.json')
$found.Programs | ForEach-Object { Say "  $($_.Id) | $($_.Name) | $($_.Way) | $($_.Target)" }
$wanted = 'edge', 'chrome', 'firefox', 'git', 'github-cli', 'nodejs', '7zip'
foreach ($item in $found.Programs) {
    $item.Decided = $true
    $item.Keep = $wanted -contains $item.Id -or $item.Name -like 'Trial *'
    $item.Data = $item.Keep
}
$kept = @($found.Programs | Where-Object { $_.Keep })
Say "Kept: $(@($kept | ForEach-Object { $_.Name }) -join ', ')"
if (-not ($kept | Where-Object { $_.Name -eq 'Trial Notes' })) { throw 'The program was not found.' }
$yes = @("$me\Desktop", "$me\Documents", "$me\Downloads", "$me\Pictures", "$me\Music", 'C:\Work', 'C:\Family film.mkv')
$rows = $found.Files
foreach ($row in $rows) { if ($row.Kind -ne 'refused') { Set-Decision $row ($yes -contains $row.Path) } }
foreach ($path in $yes) { if (-not ($rows | Where-Object { $_.Path -eq $path })) { throw "$path is not in the list." } }
$choice = @(Get-FileChoice $rows $found.Owned $found.Personal)

# The sign-ins, as the extension writes them.
Say 'Sign-ins'
$word = 'four words are enough'
$signIns = @()
if ($kept | Where-Object { $_.Id -eq 'edge' }) {
    $code = "import { lock } from './migration/extension/lock.js'; import { writeFileSync } from 'node:fs';
        const cookie = (name, more) => ({ name, value: name + '-value', domain: '.move.example', hostOnly: false, path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: false, storeId: '0', expirationDate: Date.now() / 1000 + 9e6, ...more });
        const data = { version: 1, browser: 'edge', profile: 'Home', cookies: [cookie('first'), cookie('second', { httpOnly: false })], bookmarks: [{ id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [{ id: '5', title: 'Mine', url: 'https://move.example/' }] }] }], history: [{ url: 'https://move.example/seen', title: 'Seen', visitCount: 3, lastVisitTime: Date.now() }], extensions: [] };
        writeFileSync(process.argv[2], Buffer.from(await lock(data, process.argv[3])));"
    Set-Content "$PSScriptRoot\..\sign-ins.mjs" $code -Encoding ascii
    & node "$PSScriptRoot\..\sign-ins.mjs" "$Out\edge.uosmove" $word
    if ($LASTEXITCODE) { throw 'The sign-ins were not written.' }
    $signIns = @([pscustomobject]@{ Program = 'edge'; Folder = 'Default'; Profile = 'Home'; File = "$Out\edge.uosmove" })
}

Say 'Packing'
$shared = @{ Stop = $false; Now = ''; Done = 0L; Total = 0L }
$move = @{
    Programs = $found.Programs; Files = $choice; Temporary = $found.Temporary; System = $found.System; User = $found.User
    SignIns = $signIns; Passwords = @(); Password = ConvertTo-SecureString $word -AsPlainText -Force; GitHub = $false
    Folder = 'F:\Universal OS Move'; Trial = $false
}
foreach ($item in $kept) { Measure-Program $item $found.System { $false } }
$done = Write-Thing $move '' $found.Personal $shared
Say "Packed: $(ConvertTo-Json $done -Depth 3 -Compress)"

# --- Drive C as it is, for its place on the disk -------------------------------

Say 'Copying drive C'
$list = Get-Content 'F:\Universal OS Move\move.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$sources = @($yes) + 'C:\Left behind' + "$env:APPDATA\FileZilla" + 'C:\Program Files\Trial Notes' + "$env:APPDATA\Trial Notes"
$sources += @($list.programs | Where-Object { $_.keep } | ForEach-Object { $_.parts } | Where-Object { $_.from -like 'C:\*' } | ForEach-Object { $_.from })
foreach ($from in $sources | Sort-Object -Unique) {
    if (-not (Test-Path -LiteralPath $from)) { continue }
    $to = "W:\$($from.Substring(3))"
    if (Test-Path -LiteralPath $from -PathType Leaf) {
        [void] [IO.Directory]::CreateDirectory((Split-Path $to))
        Copy-Item -LiteralPath $from $to -Force
        continue
    }
    & robocopy.exe $from $to /E /SJ /SL /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "$from was not copied: $LASTEXITCODE" }
}
# These have to lead to the same places as on a real drive C.
& fsutil.exe reparsepoint query 'W:\Work\To documents' | Out-Host
[void] [IO.Directory]::CreateDirectory('W:\Windows\System32\config')
& reg.exe save HKLM\SYSTEM 'W:\Windows\System32\config\SYSTEM' /y | Out-Null
& reg.exe save HKLM\SOFTWARE 'W:\Windows\System32\config\SOFTWARE' /y | Out-Null
# The registry of the person, for an installation that finds the programs by itself.
$there = "W:\$($me.Substring(3))"
[void] [IO.Directory]::CreateDirectory("$there\AppData\Local\Microsoft\Windows")
& reg.exe save HKCU "$there\NTUSER.DAT" /y | Out-Null
if ($LASTEXITCODE) { throw 'The registry of the person was not saved.' }
& reg.exe save HKCU\Software\Classes "$there\AppData\Local\Microsoft\Windows\UsrClass.dat" /y | Out-Host
# A browser with passwords that only Windows can open.
$profile2 = "$there\AppData\Local\Google\Chrome\User Data\Profile 2"
New-Data "$profile2\Login Data" 40000
[IO.File]::WriteAllText("$profile2\Preferences", '{}')
[IO.File]::WriteAllText("$profile2\Bookmarks", '{"roots":{"bookmark_bar":{"children":[{"id":"5","name":"Mine","type":"url","url":"https://move.example/"}],"id":"1","name":"Bar","type":"folder"},"other":{"children":[],"id":"2","name":"Other","type":"folder"},"synced":{"children":[],"id":"3","name":"Phone","type":"folder"}},"version":1}')
foreach ($name in 'ntoskrnl.exe', 'winload.exe', 'notepad.exe', 'kernel32.dll') { Copy-Item "C:\Windows\System32\$name" 'W:\Windows\System32\' }
$page = [IO.File]::Create('W:\pagefile.sys'); $page.SetLength(2GB); $page.Dispose()
& bcdboot.exe C:\Windows /s S: /f BIOS | Out-Host

# --- What has to arrive ---------------------------------------------------------

Say 'Checksums'
$truth = New-Object Collections.Generic.List[object]
function Add-Truth([string] $Root) {
    $files = $(if (Test-Path -LiteralPath $Root -PathType Leaf) { Get-Item -LiteralPath $Root -Force } else {
        # Without the links, because what is behind them has its own place.
        $folders = New-Object Collections.Generic.Queue[string]; $folders.Enqueue("\\?\$Root")
        while ($folders.Count) {
            foreach ($one in (New-Object IO.DirectoryInfo $folders.Dequeue()).GetFileSystemInfos()) {
                if ($one.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
                if ($one -is [IO.DirectoryInfo]) { $folders.Enqueue($one.FullName) } else { $one }
            }
        }
    })
    foreach ($file in $files) {
        if ($file.Name -eq 'desktop.ini') { continue }
        $sha = [Security.Cryptography.SHA256]::Create(); $stream = [IO.File]::OpenRead($file.FullName)
        try { $sum = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLower() } finally { $stream.Dispose(); $sha.Dispose() }
        $truth.Add([ordered]@{ from = $file.FullName.Substring($file.FullName.IndexOf(':') - 1); bytes = $file.Length; sha256 = $sum; time = [DateTimeOffset]::new($file.LastWriteTimeUtc).ToUnixTimeSeconds() })
    }
}
foreach ($root in $yes + 'E:\Series', "E:\$photos", 'E:\Games', 'F:\Backup') { Add-Truth $root }
# Data of programs, by the name of the program in the list. Where it has to be is for the new system to know.
$data = @(
    @{ id = 'trial-notes'; from = "$env:APPDATA\Trial Notes\notes.db" }, @{ id = 'trial-notes'; from = 'C:\Program Files\Trial Notes\readme.txt' }
    @{ id = 'trial-game'; from = 'E:\Games\Trial Game\data.pak' }, @{ id = 'filezilla'; from = "$env:APPDATA\FileZilla\sitemanager.xml" }
    @{ id = 'chrome'; from = "$profile2\Bookmarks" }
) | ForEach-Object { @{ id = $_.id; name = Split-Path $_.from -Leaf; sha256 = (Get-FileHash -LiteralPath $_.from -Algorithm SHA256).Hash.ToLower() } }
$text = ConvertTo-Json @{ files = $truth.ToArray(); data = @($data); serial = $list.from.serial; password = $word } -Depth 4
[IO.File]::WriteAllText("$Out\truth.json", $text, (New-Object Text.UTF8Encoding $false))
Copy-Item 'F:\Universal OS Move\move.json' "$Out\move.json"

foreach ($letter in 'S', 'W', 'E', 'F') { Write-VolumeCache $letter }
"select vdisk file=`"$disk`"`r`ndetach vdisk" | Set-Content "$Out\disk.txt" -Encoding ascii
& diskpart.exe /s "$Out\disk.txt" | Out-Host
Remove-Item "$Out\disk.txt", "$Out\exe"
Say "Done: $([Math]::Round((Get-Item $disk).Length / 1MB)) MB, $($truth.Count) files"
