# What belongs to a program, and how it is copied. Copy-Programs.ps1 and Move-Package.ps1 share it.

$LongPath = '\\?\'  # allows long paths
$OnlineOnly = 0x441000  # offline, recall on open, recall on data access
$Link = 0x400

# Temporary files and caches, which programs make again by themselves. This is the only list of them,
# and it holds only names that are certain. Name of the folder -> where it has to be.
$TemporaryFolders = @{
    'Temp' = '\\AppData\\Local(Low)?$|\\Packages\\[^\\]+\\AC$'
    'CrashDumps' = '\\AppData\\Local$'; 'D3DSCache' = '\\AppData\\Local$'
    'INetCache' = '\\AppData\\Local\\Microsoft\\Windows$|\\Packages\\[^\\]+\\AC$'
    'TempState' = '\\AppData\\Local\\Packages\\[^\\]+$'
    'DXCache' = '\\(NVIDIA|AMD|PerDriverVersion)$'; 'GLCache' = '\\NVIDIA$'
    'npm-cache' = '\\AppData\\(Local|Roaming)$'; '_cacache' = '\\\.npm$'; 'pnpm-cache' = '\\AppData\\Local$'
    'Cache' = '\\AppData\\Local\\(pip|uv|Yarn|electron|electron-builder)$'
    'v3-cache' = '\\AppData\\Local\\NuGet$'; 'caches' = '\\\.gradle$'
    'cache2' = '\\(Firefox|Thunderbird)\\Profiles\\[^\\]+$'; 'startupCache' = '\\(Firefox|Thunderbird)\\Profiles\\[^\\]+$'
    'Crash Reports' = '\\(Firefox|Thunderbird)$'
    'CacheStorage' = '\\Service Worker$'; 'ScriptCache' = '\\Service Worker$'
    # Models that were downloaded. The sign-in lies next to them and is kept.
    'hub' = '\\\.cache\\huggingface$'; 'xet' = '\\\.cache\\huggingface$'; 'datasets' = '\\\.cache\\huggingface$'
}
# In the data of browsers, and of programs that are made with one: Electron and WebView2.
$BrowserCaches = 'Cache', 'Code Cache', 'GPUCache', 'CachedData', 'CachedExtensionVSIXs', 'ShaderCache', 'GrShaderCache',
    'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'Crashpad', 'component_crx_cache',
    'extensions_crx_cache', 'WidevineCdm', 'media_cache'
# Such data is known by one of these next to the cache.
$BrowserSigns = 'Local State', 'Preferences', 'Local Storage', 'Session Storage'
$TemporaryNames = New-Object 'Collections.Generic.HashSet[string]' ([string[]] (@($TemporaryFolders.Keys) + $BrowserCaches)), ([StringComparer]::OrdinalIgnoreCase)

function Test-Temporary([string] $Path) {
    $end = $Path.LastIndexOf('\')
    $folder = $Path.Substring(0, $end); $name = $Path.Substring($end + 1)
    if ($folder.EndsWith('\.cache', 'OrdinalIgnoreCase')) { return $name -ne 'huggingface' -and $folder -match '\\Users\\[^\\]+\\\.cache$' }
    if (-not $TemporaryNames.Contains($name)) { return $false }
    if ($TemporaryFolders.ContainsKey($name) -and $folder -match $TemporaryFolders[$name]) { return $true }
    if ($BrowserCaches -notcontains $name -or $Path -notmatch '\\(AppData|ProgramData)\\|\\Users\\[^\\]+\\\.') { return $false }
    foreach ($sign in $BrowserSigns) { if ([IO.File]::Exists("$folder\$sign") -or [IO.Directory]::Exists("$folder\$sign")) { return $true } }
    return $false
}

# Files of a browser that Windows keeps locked for this computer. They would open nowhere else.
$BoundFiles = 'Login Data', 'Login Data-journal', 'Login Data For Account', 'Login Data For Account-journal',
    'Web Data', 'Web Data-journal', 'Account Web Data', 'Account Web Data-journal', 'Local State'
$CookieFiles = 'Cookies', 'Cookies-journal'

# Files and folders that open an account. "Move to Universal OS" copies them only in a locked form.
$SignInFiles = 'Local Storage', 'Session Storage', 'IndexedDB',
    'cookies.sqlite', 'cookies.sqlite-wal', 'cookies.sqlite-shm', 'webappsstore.sqlite', 'webappsstore.sqlite-wal',
    'webappsstore.sqlite-shm', 'key3.db', 'key4.db', 'logins.json', 'logins-backup.json', 'signons.sqlite',
    'signedInUser.json', 'sessionstore.jsonlz4', 'sessionstore-backups',
    '.credentials.json', 'credentials.json', 'oauth_creds.json', 'auth.json', 'plugin-secrets.json',
    '.git-credentials', '.netrc', '_netrc', '.npmrc', '.pypirc', 'sitemanager.xml', 'recentservers.xml',
    'id_rsa', 'id_ecdsa', 'id_ed25519', 'id_dsa', '.ssh', '.gnupg', 'tdata'
# All of these names at once, because every file is asked.
$NamedFiles = New-Object 'Collections.Generic.HashSet[string]' ([string[]] ($BoundFiles + $CookieFiles + $SignInFiles + 'storage')), ([StringComparer]::OrdinalIgnoreCase)

# --- What belongs to a program ------------------------------------------------

function Get-PlainName([string] $Name) {
    # "VLC media player 3.0 (x64)" and "vlc-media-player" are the same name.
    $plain = $Name -replace '\(.*?\)', '' -replace '\b(version|x64|x86|64-bit|32-bit)\b', ''
    $plain = $plain -replace '\sv?\d+(\.\d+)*\b', ''
    return ($plain -replace '[^\p{L}\p{N}+]', '').ToLowerInvariant()
}

function Get-ProgramNames($Item) {
    $names = @(Get-PlainName $Item.Name)
    if ($Item.Folder) {
        $names += Get-PlainName (Split-Path $Item.Folder -Leaf)
        # "-File" would be an error for a folder on a drive that is not there any more.
        foreach ($exe in Get-ChildItem -LiteralPath $Item.Folder -Filter '*.exe' -ErrorAction SilentlyContinue) {
            if ($exe -is [IO.FileInfo]) { $names += Get-PlainName $exe.BaseName }
        }
    }
    # Names that many programs use would find the folders of others.
    $common = 'app', 'bin', 'setup', 'update', 'updater', 'launcher', 'uninstall', 'uninst', 'unins000',
        'helper', 'microsoft', 'windows', 'google', 'common', 'temp', 'programs', 'packages', 'python', 'java', 'node'
    return $names | Where-Object { $_.Length -gt 2 -and $common -notcontains $_ } | Sort-Object -Unique
}

function Test-Inside([string] $Path, [string] $Folder) {
    return "$Path\".StartsWith("$($Folder.TrimEnd('\'))\", 'OrdinalIgnoreCase')
}

# For programs that are not in the list: folders with the name of the program, in the places
# where Windows programs keep data. Marked as a guess.
function Find-DataFolder($Item) {
    # Windows gives each program from its store one folder for all its data.
    if ($Item.Kind -eq 'store') {
        $path = "$env:LOCALAPPDATA\Packages\$($Item.Family)"
        if (Test-Path -LiteralPath $path) {
            [pscustomobject]@{
                Path = $path; From = "%LOCALAPPDATA%\Packages\$($Item.Family)"; To = $null; What = 'Data'; Guess = $false
            }
        }
        return
    }
    $names = @(Get-ProgramNames $Item)
    $publisher = Get-PlainName $Item.Publisher
    $roots = [ordered]@{
        '%APPDATA%' = $env:APPDATA
        '%LOCALAPPDATA%' = $env:LOCALAPPDATA
        '%USERPROFILE%\AppData\LocalLow' = "$env:USERPROFILE\AppData\LocalLow"
        '%PROGRAMDATA%' = $env:ProgramData
    }
    foreach ($root in $roots.Keys) {
        foreach ($folder in Get-ChildItem -LiteralPath $roots[$root] -Directory -ErrorAction SilentlyContinue) {
            $plain = Get-PlainName $folder.Name
            $found = @()
            if ($names -contains $plain) { $found = @($folder) }
            elseif ($publisher -and $publisher.StartsWith($plain) -and $plain.Length -gt 2) {
                $found = @(Get-ChildItem -LiteralPath $folder.FullName -Directory -ErrorAction SilentlyContinue |
                    Where-Object { $names -contains (Get-PlainName $_.Name) })
            }
            foreach ($match in $found) {
                [pscustomobject]@{
                    Path = $match.FullName; From = $root + $match.FullName.Substring($roots[$root].Length)
                    To = $null; What = 'Data'; Guess = $true
                }
            }
        }
    }
}

function Find-RegistryKey($Item) {
    $names = @(Get-ProgramNames $Item)
    $publisher = Get-PlainName $Item.Publisher
    foreach ($root in 'HKCU\Software', 'HKLM\Software', 'HKLM\Software\WOW6432Node') {
        $keys = Get-ChildItem -LiteralPath "Registry::$root" -ErrorAction SilentlyContinue
        foreach ($key in $keys) {
            $plain = Get-PlainName $key.PSChildName
            if ($names -contains $plain) { "$root\$($key.PSChildName)"; continue }
            if ($publisher -and $publisher.StartsWith($plain) -and $plain.Length -gt 2) {
                Get-ChildItem -LiteralPath "Registry::$root\$($key.PSChildName)" -ErrorAction SilentlyContinue |
                    Where-Object { $names -contains (Get-PlainName $_.PSChildName) } |
                    ForEach-Object { "$root\$($key.PSChildName)\$($_.PSChildName)" }
            }
        }
    }
}

function Get-Bundle($Known, [string[]] $Services) {
    $item = $Known.Program
    $rule = $Known.Rule
    $way = $(if ($rule) { $rule.way } elseif ($item.Kind -eq 'web') { 'web' } else { 'unknown' })
    $data = @(Get-KnownData $rule)
    # A Linux version only understands the data the list knows about.
    if ($way -ne 'linux' -and $item.Kind -ne 'web') {
        foreach ($guess in Find-DataFolder $item) {
            $known = $data | Where-Object { (Test-Inside $guess.Path $_.Path) -or (Test-Inside $_.Path $guess.Path) }
            if (-not $known) { $data += $guess }
        }
    }
    $advice, $why = Get-CopyAdvice $item $Services
    $takeProgram = $way -ne 'linux' -and $advice -in 'try', 'unlikely'
    if ($takeProgram) {
        # Data inside the folder of the program comes along with it, and the other way around.
        $data = @($data | Where-Object { -not (Test-Inside $_.Path $item.Folder) })
        if ($data | Where-Object { Test-Inside $item.Folder $_.Path }) { $takeProgram = $false }
    }
    [pscustomobject]@{
        Id = $(if ($rule) { $rule.id } else { ($item.Name -replace '[^A-Za-z0-9]+', '-').Trim('-').ToLowerInvariant() })
        Name = $item.Name; Version = $item.Version; Way = $way
        Target = $(if ($rule) { $rule.target } elseif ($way -eq 'web') { $item.Name } else { $null })
        SignIn = $(if ($rule -and $rule.PSObject.Properties['signIn']) { $rule.signIn } else { 'unknown' })
        Folder = $(if ($takeProgram) { $item.Folder } else { $null })
        InstallFolder = $(if ($item.Kind -eq 'store') { $item.Runs } else { $item.Folder })
        Chance = $advice; Advice = $why
        Data = $data
        # Folders with one of these names belong to it. A folder of the publisher holds more than one program.
        Names = @(Get-ProgramNames $item); Publisher = $(if ($item.PSObject.Properties['Publisher']) { Get-PlainName $item.Publisher } else { '' })
        Registry = @(if ($way -notin 'linux', 'web') { Find-RegistryKey $item | Sort-Object -Unique })
    }
}

# --- Copying ------------------------------------------------------------------

# OneDrive marks its files like links too. A file with a size is never one.
function Test-Link($Entry) {
    if (-not ([int] $Entry.Attributes -band $Link)) { return $false }
    if ($Entry -isnot [IO.DirectoryInfo] -and $Entry.Length -gt 0) { return $false }
    $item = Get-Item -LiteralPath $Entry.FullName -Force -ErrorAction SilentlyContinue
    return $null -eq $item -or [bool] $item.LinkType
}

function New-LeftOut([string] $From, [string] $Why) { [pscustomobject]@{ From = $From; Why = $Why } }

# What a name says about a file or folder: 'locked' opens an account, 'bound' is locked by Windows.
function Get-SignInKind([string] $Path) {
    $name = [IO.Path]::GetFileName($Path)
    if ($BoundFiles -contains $name) { return 'bound' }
    # The cookies of a browser leave it only through its extension.
    if ($CookieFiles -contains $name) { return $(if ($Path -match '\\User Data\\') { 'bound' } else { 'locked' }) }
    if ($SignInFiles -contains $name) { return 'locked' }
    # Firefox keeps the data of websites in a folder with a plain name.
    if ($name -eq 'storage' -and (Test-Path -LiteralPath (Join-Path (Split-Path $Path) 'prefs.js'))) { return 'locked' }
    return ''
}

# Every file under a path, without opening any. Says what it leaves out. With $Sort, what opens an
# account stands apart in Locked. The paths in $Skip stay out. When $Path itself is one of them, only
# the files directly in it are taken.
function Get-FileList([string] $Path, [bool] $WithCaches, [bool] $Sort, [string[]] $Skip) {
    $result = [pscustomobject]@{
        Files = New-Object Collections.Generic.List[object]; Bytes = 0L
        LeftOut = New-Object Collections.Generic.List[object]; Caches = 0
        Locked = New-Object Collections.Generic.List[object]; LockedBytes = 0L
    }
    $flat = $Skip -contains $Path
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        $file = New-Object IO.FileInfo ($LongPath + $Path)
        $result.Files.Add($file)
        $result.Bytes = $file.Length
        return $result
    }
    $queue = New-Object 'Collections.Generic.Stack[string]'
    $queue.Push($LongPath + $Path)
    while ($queue.Count -gt 0) {
        $current = $queue.Pop()
        try {
            foreach ($entry in (New-Object IO.DirectoryInfo $current).EnumerateFileSystemInfos()) {
                $bits = [int] $entry.Attributes
                $name = $entry.FullName.Substring($LongPath.Length)
                if ($bits -band $OnlineOnly) { $result.LeftOut.Add((New-LeftOut $name 'stored online only')) }
                elseif (Test-Link $entry) { $result.LeftOut.Add((New-LeftOut $name 'a link to another place')) }
                elseif ($Skip -and $Skip -contains $name) { $result.LeftOut.Add((New-LeftOut $name 'was left out by your choice')) }
                elseif ($Sort -and $NamedFiles.Contains($entry.Name) -and ($kind = Get-SignInKind $name)) {
                    if ($kind -eq 'bound') { $result.LeftOut.Add((New-LeftOut $name 'is locked by Windows for this computer')); continue }
                    $inside = Get-FileList $name $false $false
                    $result.Locked.Add([pscustomobject]@{ From = $name; Files = $inside.Files })
                    $result.LockedBytes += $inside.Bytes
                    $result.LeftOut.AddRange($inside.LeftOut)
                }
                elseif ($entry -is [IO.DirectoryInfo]) {
                    if (-not $WithCaches -and (Test-Temporary $name)) { $result.Caches++ }
                    elseif (-not $flat) { $queue.Push($entry.FullName) }
                } else {
                    $result.Files.Add($entry)
                    $result.Bytes += $entry.Length
                }
            }
        } catch { $result.LeftOut.Add((New-LeftOut $current.Substring($LongPath.Length) 'could not be read')) }
    }
    if ($flat) { $result.LeftOut.Add((New-LeftOut $Path 'can be downloaded again')) }
    return $result
}

function Get-StreamHash([IO.Stream] $Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Stream)) -replace '-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Get-Hash([string] $Path) {
    # Programs may keep a file open, but one that is being written is not safe to copy.
    $stream = New-Object IO.FileStream $Path, 'Open', 'Read', 'Read'
    try { return Get-StreamHash $stream } finally { $stream.Dispose() }
}

# Why a file could not be copied, in words that everybody understands.
function Get-CopyProblem($Exception) {
    if ($Exception.Message -eq 'The copy is not identical to the original.') { return $Exception.Message }
    switch ($Exception.HResult -band 0xFFFF) {
        5 { return 'access was denied' }
        { $_ -in 32, 33 } { return 'in use by another program' }
        112 { return 'the target drive is full' }
        default { return 'could not be copied' }
    }
}

# Copies a large file piece by piece, so that the copy can tell how far it is and be stopped in the
# middle. Gives the checksum of the original.
function Copy-LargeFile($File, [string] $Target, [string] $Name, [scriptblock] $Each) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $piece = New-Object byte[] (4MB)
    $from = New-Object IO.FileStream $File.FullName, 'Open', 'Read', 'Read'
    try {
        $to = New-Object IO.FileStream $Target, 'CreateNew', 'ReadWrite', 'None'
        try {
            while (($count = $from.Read($piece, 0, $piece.Length)) -gt 0) {
                if ($Each) { [void] (& $Each $Name $count) }
                [void] $sha.TransformBlock($piece, 0, $count, $null, 0)
                $to.Write($piece, 0, $count)
            }
            [void] $sha.TransformFinalBlock($piece, 0, 0)
            $sum = [BitConverter]::ToString($sha.Hash)
            # Now what really arrived.
            $to.Flush($true)
            $to.Position = 0
            $sha.Initialize()
            while (($count = $to.Read($piece, 0, $piece.Length)) -gt 0) {
                if ($Each) { [void] (& $Each $Name 0) }
                [void] $sha.TransformBlock($piece, 0, $count, $null, 0)
            }
            [void] $sha.TransformFinalBlock($piece, 0, 0)
            if ([BitConverter]::ToString($sha.Hash) -ne $sum) { throw 'The copy is not identical to the original.' }
        } finally { $to.Dispose() }
    } finally { $from.Dispose(); $sha.Dispose() }
    [IO.File]::SetLastWriteTimeUtc($Target, $File.LastWriteTimeUtc)
    return ($sum -replace '-', '').ToLowerInvariant()
}

# $Each is called before every file, and before every piece of a large one. What it throws ends the copy.
function Copy-Tree([string] $From, $Files, [string] $Folder, [string] $Inside, $Sums, [scriptblock] $Each) {
    $failed = New-Object Collections.Generic.List[object]
    $isFile = Test-Path -LiteralPath $From -PathType Leaf
    foreach ($file in $Files) {
        $plain = $file.FullName.Substring($LongPath.Length)
        $relative = $(if ($isFile) { $file.Name } else { $plain.Substring($From.TrimEnd('\').Length + 1) })
        $target = "$LongPath$Folder\$Inside\$relative"
        $isLarge = $file.Length -gt 32MB
        if ($Each) { & $Each $plain $(if ($isLarge) { 0 } else { $file.Length }) }
        # Some folders have two names that differ only in capital letters. The first one stays as it is.
        $isTaken = [IO.File]::Exists($target)
        try {
            [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            if ($isLarge) { $before = Copy-LargeFile $file $target $plain $Each }
            else {
                $before = Get-Hash $file.FullName
                [IO.File]::Copy($file.FullName, $target, $false)
                if ((Get-Hash $target) -ne $before) { throw 'The copy is not identical to the original.' }
            }
            $name = "$Inside\$relative".Replace('\', '/')
            $Sums.Add("$before  $name")
        } catch {
            if (-not $isTaken -and [IO.File]::Exists($target)) { [IO.File]::Delete($target) }
            if ($_.Exception.Message -eq 'Stopped.') { throw }
            $failed.Add((New-LeftOut $plain (Get-CopyProblem $_.Exception.GetBaseException())))
        }
    }
    return , $failed
}

function Get-RunningProcess {
    Get-Process | ForEach-Object { [pscustomobject]@{ Name = $_.ProcessName; Path = $_.Path } } | Where-Object { $_.Path }
}

# $Processes comes from Get-RunningProcess, which is slow.
function Get-RunningName($Bundle, $Processes) {
    if (-not $Bundle.InstallFolder) { return }
    # A single settings file is safe to copy while the program runs.
    $folders = @($Bundle.Data | Where-Object { [IO.Directory]::Exists($_.Path) })
    if (-not $Bundle.Folder -and -not $folders.Count) { return }
    $Processes | Where-Object { Test-Inside $_.Path $Bundle.InstallFolder } | ForEach-Object { $_.Name } | Sort-Object -Unique
}
