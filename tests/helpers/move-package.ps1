# Makes a small made-up computer in the folder $Root and packs it once for each word in $Case, for tests/move-package.test.js.
param([string] $Root, [string] $Case, [string] $Word)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tools = Join-Path $PSScriptRoot '..\..\migration\windows'
foreach ($part in 'Common', 'Programs', 'Move-Files', 'Lock', 'Move-Package') { . (Join-Path $tools "$part.ps1") }

$c = "$Root\c"; $e = "$Root\e"; $me = "$c\Users\Name"
$env:USERPROFILE = $me; $env:APPDATA = "$me\AppData\Roaming"; $env:LOCALAPPDATA = "$me\AppData\Local"; $env:ProgramData = "$c\ProgramData"
$edge = "$me\AppData\Local\Microsoft\Edge\User Data\Default"
$work = "$me\AppData\Local\Microsoft\Edge\User Data\Profile 1"
$made = [ordered]@{
    "$me\Documents\letter.txt" = 'dear'; "$me\Documents\old\note.txt" = 'old'; "$me\Documents\old\.npmrc" = 'secret-npm'
    "$me\Downloads\film.txt" = 'film'; "$me\Work\plan.txt" = 'plan'; "$me\.tool\settings" = 'x'; "$me\NTUSER.DAT" = 'x'
    "$c\holiday.mp4" = 'video'; "$c\Old stuff\a.txt" = 'a'; "$c\Old stuff\b.txt" = 'bb'; "$c\pagefile.sys" = 'x'; "$c\Windows\w.dll" = 'x'
    "$c\Games\Castle\castle.exe" = 'game'; "$c\Games\notes.txt" = 'mine'; "$c\Program Files\Lost\lost.exe" = 'x'
    "$c\Program Files\Notes\notes.exe" = 'program'; "$c\Program Files\Common Files\x" = 'x'
    "$me\Work\cloud.txt" = 'cloud'; "$c\Old stuff\cloud too.txt" = 'cloud'
    "$e\Series\one.txt" = 'one'; "$edge\Bookmarks" = 'marks'; "$edge\Local Storage\leveldb\1.log" = 'secret-local'
    "$edge\IndexedDB\site\2.log" = 'secret-db'; "$edge\Network\Cookies" = 'secret-cookie'; "$edge\Preferences" = '{}'
    "$work\Preferences" = '{}'; "$work\Bookmarks" = 'work marks'; "$work\Local Storage\leveldb\3.log" = 'secret-work'
    "$edge\..\Guest Profile\Preferences" = '{}'
    "$edge\..\Local State" = '{"profile":{"info_cache":{"Default":{"name":"Home"},"Profile 1":{"name":"Work"}}}}'
    "$me\.claude\.credentials.json" = 'secret-claude'; "$me\.claude\settings.json" = '{}'; "$me\.claude.json" = 'secret-account'
    "$me\.claude\projects\long\talk.jsonl" = 'a long talk'; "$me\.vscode\extensions\extensions.json" = '[]'; "$me\.vscode\extensions\one\x.js" = 'x'
    "$me\Documents\passwords.csv" = 'secret-csv'; "$me\Documents\old\id_rsa" = 'secret-key'
    "$me\AppData\Roaming\Telegram Desktop\tdata\key" = 'secret-telegram'; "$me\AppData\Roaming\Notes\open.xml" = 'open'
    "$me\AppData\Roaming\Notes\Network\Cookies" = 'secret-notes'; "$me\AppData\Roaming\Notes\Cache\big" = 'cache'
    "$me\AppData\Roaming\Notes\Local State" = 'secret-bound'; "$c\Program Files\Twice\twice.exe" = 'twice'
    "$me\AppData\Local\Temp\t.tmp" = 'temporary'; "$me\.cache\tool\big" = 'made again'; "$me\.cache\huggingface\token" = 'secret-model'
    "$me\.cache\huggingface\hub\model" = 'model'; "$edge\Service Worker\CacheStorage\page" = 'page'
    "$edge\Service Worker\Database\1" = 'data'; "$edge\Cache\f" = 'cache'; "$me\AppData\Roaming\Game\Cache\mine" = 'nobody knows'
    "$me\AppData\Roaming\vlc\vlcrc" = 'settings'; "$me\AppData\Local\Microsoft\Office\UnsavedFiles\x" = 'x'
    "$me\AppData\Local\Microsoft\Somebody\y" = 'y'; "$c\ProgramData\Shared\z" = 'z'; "$me\AppData\LocalLow\Studio\save" = 'save'
    "$me\AppData\Roaming\Twice\a" = 'a'; "$me\AppData\Roaming\Thrice\b" = 'b'
    "$me\OneDrive\cloud note.txt" = 'cloud'; "$me\OneDrive\Pictures\2025\cat.jpg" = 'cat'
}
foreach ($path in $made.Keys) {
    [void] [IO.Directory]::CreateDirectory((Split-Path $path))
    [IO.File]::WriteAllText($path, $made[$path])
}
[void] (New-Item -ItemType Junction -Path "$c\Old stuff\link" -Target "$c\Windows")
[void] (New-Item -ItemType Junction -Path "$c\Shortcut" -Target "$c\Windows")
[void] (New-Item -ItemType Junction -Path "$me\Work\elsewhere" -Target "$c\Windows")
[void] (New-Item -ItemType Junction -Path "$me\Downloads\behind" -Target "$c\Windows")

foreach ($file in "$me\Work\cloud.txt", "$c\Old stuff\cloud too.txt") { [IO.File]::SetAttributes($file, 'Offline') }
# Nobody can look into this one until the end.
$closed = New-Item -ItemType Directory -Path "$me\Work\closed"
$rights = $closed.GetAccessControl()
$rights.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule ([Security.Principal.WindowsIdentity]::GetCurrent().User), 'ListDirectory', 'Deny'))
$closed.SetAccessControl($rights)
# A shell with the right to make backups can look into everything, and passes this on.
$isClosed = $(try { [void] $closed.GetFileSystemInfos(); $false } catch { $true })

$map = Read-ProgramMap (Join-Path $tools '..\app-map.json')
$rule = { param($Id) $map.programs | Where-Object { $_.id -eq $Id } }
function Get-ServicePath { }
function Find-RegistryKey { }
function Get-KnownProgram {
    $list = @(
        @('Castle', 'desktop', "$c\Games\Castle", $null), @('Microsoft Edge', 'desktop', "$c\Program Files\Edge", 'edge'),
        @('Notes', 'desktop', "$c\Program Files\Notes", $null), @('Telegram Desktop', 'desktop', $null, 'telegram'),
        @(([string] [char] 0x633 + [char] 0x646), 'desktop', $null, $null), @('Big Game', 'desktop', "$e\Big", $null),
        @('VLC media player', 'desktop', $null, 'vlc'), @('X-Mouse Button Control', 'desktop', $null, 'x-mouse'),
        @('Twice', 'desktop', "$c\Program Files\Twice", $null), @('Thrice', 'desktop', "$c\Program Files\Twice", $null),
        @('Paint.NET', 'desktop', $null, 'paintdotnet'), @('Skype Store', 'store', $null, $null), @('Claude Code', 'desktop', $null, 'claude-code'),
        @('Visual Studio Code', 'desktop', $null, 'vscode'), @('GitHub CLI', 'desktop', "$c\Program Files\GitHub CLI", 'github-cli')
    )
    foreach ($one in $list) {
        [pscustomobject]@{
            Program = [pscustomobject]@{ Name = $one[0]; Version = '1'; Kind = $one[1]; Folder = $one[2]; Publisher = ''; Family = 'none'; Runs = $null }
            IsPart = $false; Rule = $(if ($one[3]) { & $rule $one[3] } else { $null })
        }
    }
}
[void] [IO.Directory]::CreateDirectory("$c\Program Files\Edge"); [void] [IO.Directory]::CreateDirectory("$e\Big")
[IO.File]::WriteAllText("$e\Big\big.exe", 'big')
# It answers like GitHub CLI, or refuses when its folder holds a file "out".
[void] [IO.Directory]::CreateDirectory("$c\Program Files\GitHub CLI")
Add-Type -OutputType ConsoleApplication -OutputAssembly "$c\Program Files\GitHub CLI\gh.exe" -TypeDefinition @'
public static class Fake {
    public static int Main(string[] words) {
        string folder = System.AppDomain.CurrentDomain.BaseDirectory;
        if (System.IO.File.Exists(folder + "out") || string.Join(" ", words) != "auth token --hostname github.com") return 1;
        System.Console.WriteLine("secret-token");
        return 0;
    }
}
'@

$programs = @(Get-MoveProgram $map)
$owned = @{}
foreach ($item in $programs) { foreach ($folder in $item.Folders) { $owned[$folder] = $item.Name } }
$personal = @(
    [pscustomobject]@{ Name = 'Documents'; Path = "$me\Documents" }, [pscustomobject]@{ Name = 'Downloads'; Path = "$me\Downloads" },
    [pscustomobject]@{ Name = 'Pictures'; Path = "$me\OneDrive\Pictures" }, [pscustomobject]@{ Name = 'OneDrive'; Path = "$me\OneDrive" }
)
$paths = @($personal | ForEach-Object { $_.Path })
$temporary = New-Object Collections.Generic.List[object]
$programs | Where-Object { $_.Id -eq 'vlc' } | ForEach-Object { $_.Keep = $false; $_.Decided = $true }
$rows = @(Get-FileTree $c $me @($c, $e) $personal $owned $programs $temporary)
foreach ($node in $temporary) { Measure-FileNode $node @() { $false } }
$row = { param($Path) $rows | Where-Object { $_.Path -eq $Path } }

# The decisions: documents yes, the old ones twice, downloads no, one of two files in a folder.
$documents = & $row "$me\Documents"
Open-FileNode $documents $owned $paths
Set-Decision $documents $true
Set-Decision ($documents.Children | Where-Object { $_.Name -eq 'old' }) $true
Set-Decision (& $row "$me\Downloads") $false
$stuff = & $row "$c\Old stuff"
Open-FileNode $stuff $owned $paths
Set-Decision ($stuff.Children | Where-Object { $_.Name -eq 'a.txt' }) $false
Set-Decision ($stuff.Children | Where-Object { $_.Name -eq 'b.txt' }) $true
foreach ($path in "$c\holiday.mp4", "$me\OneDrive", "$me\OneDrive\Pictures") { Set-Decision (& $row $path) $true }
$files = @(Get-FileChoice $rows $owned $paths)
foreach ($node in $files) { Measure-FileNode $node $paths { $false } }

$password = ConvertTo-SecureString $Word -AsPlainText -Force
$Large = 5  # bytes
foreach ($item in $programs) { Measure-Program $item $c { $false } }
$sizes = @{}
foreach ($item in $programs) { $sizes[$item.Id] = @((Get-ProgramBytes $item $false $false), (Get-ProgramBytes $item $false $true), (Get-ProgramBytes $item $true $true)) }
$claude = $programs | Where-Object { $_.Id -eq 'claude-code' }
$pieces = @($claude.Sizes | Where-Object { $_.Piece } | ForEach-Object { $_.Path })

$plain = ${function:Get-RunningName}
$least = $Spare
$results = foreach ($kind in $Case -split ',') {
    $signIn = "$Root\$kind.uosmove"
    [IO.File]::WriteAllText($signIn, $(if ($kind -eq 'badfile') { 'x' * 80 } else { 'UOSMOVE1' + ('x' * 80) }))
    $move = @{
        Programs = $programs; Files = $files; Temporary = [pscustomobject]@{ Keep = $false; Decided = $false; Nodes = $temporary.ToArray() }; System = $c; User = $me
        SignIns = @([pscustomobject]@{ Program = 'edge'; Folder = 'Default'; Profile = 'Home'; File = $signIn })
        Passwords = @([pscustomobject]@{ Program = 'edge'; Folder = 'Profile 1'; File = "$me\Documents\passwords.csv" })
        Password = $(if ($kind -ne 'open') { $password }); GitHub = $true
        Folder = "$Root\$kind\Universal OS Move"; Trial = $kind -eq 'trial'
    }
    if ($kind -eq 'trial') {
        # Both profiles are saved now, GitHub CLI says no, and one folder stays out.
        $move.SignIns += [pscustomobject]@{ Program = 'edge'; Folder = 'Profile 1'; Profile = 'Work'; File = $signIn }
        [IO.File]::WriteAllText("$c\Program Files\GitHub CLI\out", '')
        $code = $programs | Where-Object { $_.Id -eq 'claude-code' }
        $code.Out += "$me\.claude\projects"
    }
    if ($kind -eq 'open') { $move.Passwords = @() }
    ${function:Get-RunningName} = $(if ($kind -eq 'running') { { param($Bundle) if ($Bundle.Name -eq 'Notes') { 'notes' } } } else { $plain })
    $Spare = $(if ($kind -eq 'full') { 1PB } else { $least })
    if ($kind -eq 'inside') { $move.Trial = $true; $move.Folder = "$me\Documents\out" }
    if ($kind -eq 'used') { [void] [IO.Directory]::CreateDirectory($move.Folder); [IO.File]::WriteAllText("$($move.Folder)\mine", 'x') }
    $script:count = 0
    $script:busy = $null
    $each = {
        param($Path, $Size)
        if ($kind -eq 'stop' -and $Size -and ++$script:count -gt 2) { throw 'Stopped.' }
        # Somebody writes to a file while it is copied.
        if ($kind -eq 'open' -and $Size -and $Path -like '*open.xml') { $script:busy = New-Object IO.FileStream $Path, 'Open', 'ReadWrite', 'ReadWrite' }
    }
    try {
        $done = Write-MovePackage $move $each
        @{ files = $done.Files; left = @($done.Left).Count }
    } catch { @{ error = "$($_.Exception.Message)" } }
    if ($script:busy) { $script:busy.Dispose() }
}
$rights = $closed.GetAccessControl()
[void] $rights.RemoveAccessRule((New-Object Security.AccessControl.FileSystemAccessRule ([Security.Principal.WindowsIdentity]::GetCurrent().User), 'ListDirectory', 'Deny'))
$closed.SetAccessControl($rights)
# A large file is copied piece by piece, and can be stopped in the middle.
$film = "$Root\large\film.mkv"
[void] [IO.Directory]::CreateDirectory("$Root\large")
$bytes = New-Object byte[] (41MB)
(New-Object Random 1).NextBytes($bytes)
[IO.File]::WriteAllBytes($film, $bytes)
[IO.File]::SetLastWriteTimeUtc($film, [datetime] '2020-02-02')
$list = (Get-FileList $film $true).Files
$sums = New-Object Collections.Generic.List[string]
$seen = New-Object Collections.Generic.List[long]
$failed = Copy-Tree $film $list "$Root\large" 'whole' $sums { param($Path, $Size) if ($Size) { $seen.Add($Size) } }
$film = @{ failed = $failed.Count; sums = @($sums); pieces = $seen.Count; bytes = ($seen | Measure-Object -Sum).Sum }
$seen.Clear()
try { [void] (Copy-Tree $list[0].FullName.Substring(4) $list "$Root\large" 'half' $sums { param($Path, $Size) if ($Size) { $seen.Add($Size) }; if ($seen.Count -gt 3) { throw 'Stopped.' } }) }
catch { $film.error = "$($_.Exception.Message)"; $film.after = $seen.Count }
[Console]::Out.Write((ConvertTo-Json @{ film = $film; results = @($results); sizes = $sizes; pieces = $pieces; closed = $isClosed } -Depth 4))
