# What the scripts in this folder share. It only reads.

# Something in a folder of another person is not an error. It is only not there. For folders this
# does not help, so they are asked for with [IO.Directory]::Exists.
$PSDefaultParameterValues = @{ 'Test-Path:ErrorAction' = 'SilentlyContinue' }

function Format-Size([double] $Bytes) {
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($Bytes -ge 1GB) { return [string]::Format($culture, '{0:N1} GB', $Bytes / 1GB) }
    return [string]::Format($culture, '{0:N0} MB', $Bytes / 1MB)
}

function Get-RegistryValue([string] $Path, [string] $Name) {
    $item = Get-ItemProperty -LiteralPath $Path -ErrorAction SilentlyContinue
    if ($null -ne $item -and $item.PSObject.Properties[$Name]) { return $item.$Name }
    return $null
}

# Folders with things of the person and of many programs.
function Get-CommonFolder {
    $env:USERPROFILE, $env:PUBLIC, "$env:PUBLIC\Desktop", $env:APPDATA, "$env:LOCALAPPDATA\Programs", $env:ProgramData
    Get-PersonalFolder | ForEach-Object { $_.Path }
}

# Whether a folder belongs to one program only. $Common: what Get-CommonFolder gave, because a program
# that was opened from the downloads names them as its folder.
function Test-ProgramFolder([string] $Folder, [string[]] $Common) {
    if ($Folder -notmatch '^[A-Za-z]:\\.+' -or "$Folder\" -like "$env:SystemRoot\*") { return $false }
    # They hold copies of installers, not programs.
    if ("$Folder\" -match '\\(Package Cache|InstallShield Installation Information)\\') { return $false }
    $shared = foreach ($place in $env:ProgramFiles, ${env:ProgramFiles(x86)}) { if ($place) { $place, "$place\Common Files" } }
    foreach ($place in @($shared) + @($Common)) { if ("$place\".StartsWith("$Folder\", 'OrdinalIgnoreCase')) { return $false } }
    return $true
}

function Get-ParentFolder([string] $Path) {
    $end = $Path.TrimEnd('\').LastIndexOf('\')
    if ($end -gt 0) { return $Path.Substring(0, $end) }
    return ''
}

# Out of a folder such as "bin" into that of the whole program.
function Get-WholeFolder([string] $Folder, [string[]] $Common) {
    while ($Folder -match '\\(bin|(bin|x|win)?(32|64|86)(bit)?|resources|static|assets|icons?|images)$' -and
        (Test-ProgramFolder (Get-ParentFolder $Folder) $Common)) { $Folder = Get-ParentFolder $Folder }
    return $Folder
}

# "{1FC1A6C2-576E-489A-9B4A-92D21F542136}" as the installer of Windows writes it down.
function Get-PackedId([string] $Id) {
    if ($Id -notmatch '^\{[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\}$') { return $null }
    $digits = $Id -replace '[{}-]', ''
    $at = 0
    $out = foreach ($size in 8, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2) {
        $part = $digits.Substring($at, $size).ToCharArray()
        [array]::Reverse($part)
        -join $part
        $at += $size
    }
    return (-join $out).ToUpperInvariant()
}

# The files that the installer of Windows has written down, for each program.
function Get-InstallerNote {
    $notes = @{}
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
    $users = $base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData')
    if ($null -eq $users) { return $notes }
    foreach ($user in $users.GetSubKeyNames()) {
        try { $list = $users.OpenSubKey("$user\Components") } catch { continue }
        if ($null -eq $list) { continue }
        foreach ($name in $list.GetSubKeyNames()) {
            try { $part = $list.OpenSubKey($name) } catch { continue }
            if ($null -eq $part) { continue }
            foreach ($id in $part.GetValueNames()) {
                if (-not $id) { continue }
                if (-not $notes.ContainsKey($id)) { $notes[$id] = New-Object Collections.Generic.List[string] }
                # What several programs share is written as "C?\".
                $notes[$id].Add(("$($part.GetValue($id))" -replace '^([A-Za-z])\?\\', '$1:\'))
            }
            $part.Close()
        }
    }
    return $notes
}

# The parts of a program that has several, each of them installed on its own.
function Get-InstallerPart([string] $Id) {
    foreach ($hive in 'LocalMachine', 'CurrentUser') {
        $list = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, 'Registry64').OpenSubKey('SOFTWARE\Classes\Installer\Dependencies')
        if ($null -eq $list) { continue }
        foreach ($name in $list.GetSubKeyNames()) {
            try { $isPart = $null -ne $list.OpenSubKey("$name\Dependents\$Id") } catch { continue }
            if ($isPart) { Get-PackedId "$($list.OpenSubKey($name).GetValue(''))" }
        }
    }
}

# The folder of a program out of the paths of its files.
function Get-FolderOfFile([string[]] $Paths, [string[]] $Common) {
    $folders = @{}
    foreach ($path in $Paths) {
        $folder = Get-ParentFolder $path
        if (-not $folders.ContainsKey($folder)) {
            if (-not (Test-ProgramFolder $folder $Common)) { continue }
            $folders[$folder] = $false
        }
        if ($path -like '*.exe') { $folders[$folder] = $true }
    }
    $with = @($folders.Keys | Where-Object { $folders[$_] } | Sort-Object)
    if (-not $with.Count) { return $null }
    $start = $with[0]
    foreach ($folder in $with) { while ($start -and -not "$folder\".StartsWith("$start\", 'OrdinalIgnoreCase')) { $start = Get-ParentFolder $start } }
    if (-not (Test-ProgramFolder $start $Common)) { $start = $with[0] }
    # Other files of it can lie above the program itself.
    $top = $folders.Keys | Where-Object { "$start\".StartsWith("$_\", 'OrdinalIgnoreCase') } | Sort-Object Length | Select-Object -First 1
    return Get-WholeFolder $(if ($top) { $top } else { $start }) $Common
}

# Where a program is installed, if it has a folder of its own. $Id is its name in the list of Windows, and
# $Notes what Get-InstallerNote gave. The installer of the system has the same rules, see
# system/src/bin/universal-os-installer/program_folder.rs.
function Get-ProgramFolder($Key, [string[]] $Common, [string] $Id, $Notes) {
    $named = "$($Key.GetValue('InstallLocation'))".Trim().Trim('"').Replace('/', '\').TrimEnd('\')
    $icon = Get-ParentFolder (("$($Key.GetValue('DisplayIcon'))".Trim() -replace ',\s*-?\d+$', '').Trim('"').Replace('/', '\'))
    $command = "$($Key.GetValue('UninstallString'))".Trim()
    $remover = if ($command -match '^"([^"]+)"' -or $command -match '^(.+?\.exe)(?=[ ",]|$)') { Get-ParentFolder $Matches[1].Replace('/', '\') } else { '' }
    if (-not (Test-ProgramFolder $icon $Common)) { $icon = '' }
    if (-not (Test-ProgramFolder $remover $Common)) { $remover = '' }
    # An uninstaller usually lies on top of all that it removes.
    $beside = if ($icon -and -not ($remover -and "$icon\".StartsWith("$remover\", 'OrdinalIgnoreCase'))) { $icon } else { $remover }
    $all = @(
        if (Test-ProgramFolder $named $Common) { $named }
        if ($beside) { Get-WholeFolder $beside $Common }
    )
    foreach ($folder in $all) { if ([IO.Directory]::Exists($folder)) { return $folder } }
    if ($Notes -and (Get-PackedId $Id)) {
        $paths = foreach ($part in @(Get-InstallerPart $Id) + (Get-PackedId $Id)) { if ($part -and $Notes.ContainsKey($part)) { $Notes[$part] } }
        $noted = Get-FolderOfFile @($paths) $Common
        if ($noted) { $all += $noted }
    }
    if ($all.Count) { return $all[0] }
    return $null
}

# Programs of services and drivers, with their full paths.
function Get-ServicePath {
    $root = 'SYSTEM\CurrentControlSet\Services'
    $list = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($root)
    foreach ($id in $list.GetSubKeyNames()) {
        try { $key = $list.OpenSubKey($id) } catch { continue }
        if ($null -eq $key) { continue }
        $path = "$($key.GetValue('ImagePath'))" -replace '^\\\?\?\\', ''
        if ($path) { $path.TrimStart('"') }
        $key.Close()
    }
}

# A first guess from the outside. Only a real try shows whether a copy works.
function Get-CopyAdvice($Program, [string[]] $Services) {
    if ($Program.Kind -eq 'store') { return 'no', 'Store packages do not run in Wine.' }
    if ($Program.Kind -eq 'web') { return 'no', 'It is a website in a window of its own.' }
    if (-not $Program.Folder -or -not [IO.Directory]::Exists($Program.Folder)) {
        return 'unknown', 'Its folder was not found.'
    }
    $start = "$($Program.Folder)\"
    if ($Services | Where-Object { $_.StartsWith($start, 'OrdinalIgnoreCase') }) {
        return 'unlikely', 'It has a service or driver, which cannot be copied.'
    }
    return 'try', 'It has a folder of its own and no service or driver was found.'
}

function Get-DesktopProgram {
    $places = @(
        @('LocalMachine', 'Registry64'), @('LocalMachine', 'Registry32'), @('CurrentUser', 'Default')
    )
    $common = @(Get-CommonFolder)
    $notes = Get-InstallerNote
    foreach ($place in $places) {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($place[0], $place[1])
        $list = $base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')
        if ($null -eq $list) { continue }
        foreach ($id in $list.GetSubKeyNames()) {
            try { $key = $list.OpenSubKey($id) } catch { continue }
            if ($null -eq $key) { continue }
            $name = "$($key.GetValue('DisplayName'))".Trim()
            $hidden = $key.GetValue('SystemComponent') -eq 1 -or
                $key.GetValue('ParentKeyName') -or
                $key.GetValue('ReleaseType') -or
                -not $key.GetValue('UninstallString')
            if ($name -and -not $hidden -and $name -notmatch '\bKB\d{6,}\b') {
                # A website that a browser put into the list of programs.
                $isWeb = "$($key.GetValue('UninstallString'))" -match ' --uninstall-app-id='
                [pscustomobject]@{
                    Name = $name; Version = "$($key.GetValue('DisplayVersion'))"; Kind = $(if ($isWeb) { 'web' } else { 'desktop' })
                    Folder = $(if ($isWeb) { $null } else { Get-ProgramFolder $key $common $id $notes })
                    Publisher = "$($key.GetValue('Publisher'))".Trim()
                }
            }
            $key.Close()
        }
        $base.Close()
    }
}

function Get-StoreProgram {
    try {
        $titles = @{}
        foreach ($app in Get-StartApps) {
            $family = ($app.AppID -split '!')[0]
            if (-not $titles.ContainsKey($family)) { $titles[$family] = $app.Name }
        }
        # Apps that come with Windows are part of Windows.
        $builtIn = '^(windows\.|Microsoft\.(Windows|Xbox|Bing|Zune|Gaming|MSPaint|Paint|Office\.OneNote|' +
            'MicrosoftEdge|MicrosoftOfficeHub|MicrosoftSolitaire|MicrosoftStickyNotes|Microsoft3DViewer|' +
            'MixedReality|People|Getstarted|GetHelp|ScreenSketch|SkypeApp|StorePurchase|Wallet|YourPhone|' +
            'PowerAutomate|Todos|OutlookForWindows|Copilot|549981C3F5F10)|' +
            'microsoft\.windowscommunicationsapps|MicrosoftWindows\.|Clipchamp|MicrosoftCorporationII\.)'
        foreach ($package in Get-AppxPackage) {
            if ($package.IsFramework -or $package.IsResourcePackage) { continue }
            if ("$($package.SignatureKind)" -eq 'System' -or $package.Name -match $builtIn) { continue }
            $title = $titles[$package.PackageFamilyName]
            if ($title) {
                # Edge names a website that it installs after its address: web.example.com-1A2B3C4D
                $isWeb = $package.Name -match '^[a-z0-9-]+(\.[a-z0-9-]+)+-[0-9A-F]{8}$'
                [pscustomobject]@{
                    Name = $title; Version = "$($package.Version)"; Kind = $(if ($isWeb) { 'web' } else { 'store' }); Folder = $null; Publisher = ''
                    Family = $package.PackageFamilyName; Runs = $package.InstallLocation
                }
            }
        }
    } catch { Write-Warning 'The list of Store apps could not be read.' }
}

# --- Folders ------------------------------------------------------------------

function Get-PersonalFolder {
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    $known = @(
        @('Desktop', 'Desktop', 'Desktop'),
        @('Documents', 'Personal', 'Documents'),
        @('Downloads', '{374DE290-123F-4565-9164-39C4925E467B}', 'Downloads'),
        @('Pictures', 'My Pictures', 'Pictures'),
        @('Music', 'My Music', 'Music'),
        @('Videos', 'My Video', 'Videos'),
        @('Saved Games', '{4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4}', 'Saved Games')
    )
    foreach ($entry in $known) {
        $default = Join-Path $env:USERPROFILE $entry[2]
        $path = Get-RegistryValue $key $entry[1]
        if (-not $path) { $path = $default }
        $path = $path.TrimEnd('\')
        [pscustomobject]@{ Name = $entry[0]; Path = $path; Moved = $path -ne $default }
    }
    foreach ($path in Get-OneDriveRoot) {
        [pscustomobject]@{ Name = 'OneDrive'; Path = $path; Moved = $false }
    }
}

function Get-OneDriveRoot {
    @($env:OneDriveConsumer, $env:OneDriveCommercial, $env:OneDrive) |
        Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') } | Sort-Object -Unique
}

# Counts files from the folder listing only, so no file is opened or downloaded. $Stop says when to give up.
# $Tell gets the path and the reason of everything that is not counted, and $Aside is asked which
# folders are left for later.
function Measure-Folder([string] $Root, [string[]] $Others, [scriptblock] $Stop, [scriptblock] $Tell, [scriptblock] $Aside) {
    $hiddenSystem = 0x6
    $directory = 0x10
    $reparse = 0x400
    $online = 0x441000  # offline, recall on open, recall on data access
    $recallOnOpen = 0x40000
    $result = [ordered]@{
        files = 0L; bytes = 0L; onlineOnlyFiles = 0L; onlineOnlyBytes = 0L
        skippedFolders = 0; complete = $true
    }
    $prefix = '\\?\'  # allows long paths
    $skip = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($other in $Others) { [void] $skip.Add($prefix + $other) }
    foreach ($name in '$RECYCLE.BIN', 'System Volume Information') {
        [void] $skip.Add("$prefix$Root\$name")
    }

    $queue = New-Object 'Collections.Generic.Stack[string]'
    # A drive letter alone means the current folder of that drive.
    $queue.Push($prefix + $(if ($Root.EndsWith(':')) { "$Root\" } else { $Root }))
    while ($queue.Count -gt 0) {
        if (& $Stop) {
            $result.complete = $false
            break
        }
        $path = $queue.Pop()
        try {
            $folder = New-Object IO.DirectoryInfo $path
            foreach ($item in $folder.EnumerateFileSystemInfos()) {
                $bits = [int] $item.Attributes
                if ($bits -band $reparse) {
                    # Windows keeps hidden links with old folder names. They lead to the same files.
                    if (($bits -band $hiddenSystem) -eq $hiddenSystem) { continue }
                    # OneDrive marks its files this way too, so only real links are left out.
                    # A file with a size is never a link.
                    if (($bits -band $directory) -or $item.Length -eq 0) {
                        $link = Get-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue
                        if ($null -eq $link) {
                            $result.skippedFolders++
                            if ($Tell) { & $Tell $item.FullName 'could not be read' }
                            continue
                        }
                        if ($link.LinkType) {
                            if ($Tell) { & $Tell $item.FullName 'a link to another place' }
                            continue
                        }
                    }
                }
                if ($bits -band $directory) {
                    if ($skip.Contains($item.FullName)) { continue }
                    if ($bits -band $recallOnOpen) {
                        $result.skippedFolders++
                        if ($Tell) { & $Tell $item.FullName 'stored online only' }
                        continue
                    }
                    if ($Aside -and (& $Aside $item.FullName $item.Name)) { continue }
                    $queue.Push($item.FullName)
                } elseif ($bits -band $online) {
                    $result.onlineOnlyFiles++
                    $result.onlineOnlyBytes += $item.Length
                    if ($Tell) { & $Tell $item.FullName 'stored online only' }
                } else {
                    $result.files++
                    $result.bytes += $item.Length
                }
            }
        } catch {
            $result.skippedFolders++
            if ($Tell) { & $Tell $path 'could not be read' }
        }
    }
    return $result
}

# --- The list of known programs -----------------------------------------------

function Read-ProgramMap([string] $Path) {
    if (Test-Path -LiteralPath $Path) {
        return [IO.File]::ReadAllText((Resolve-Path -LiteralPath $Path).ProviderPath) | ConvertFrom-Json
    }
    Write-Warning 'app-map.json was not found, so every program is reported as not known yet.'
    return [pscustomobject]@{ programs = @(); parts = @() }
}

# Every installed program with what the list says about it. Parts of other programs are left out.
function Get-KnownProgram($Map) {
    $options = [Text.RegularExpressions.RegexOptions] 'IgnoreCase, CultureInvariant'
    $rules = @($Map.programs | ForEach-Object { @{ Test = New-Object regex $_.match, $options; Entry = $_ } })
    $parts = @($Map.parts | ForEach-Object { New-Object regex $_.match, $options })
    # The title of a Store program is in the language of Windows, its family is not.
    $families = @($Map.parts | Where-Object { $_.PSObject.Properties['family'] } | ForEach-Object { New-Object regex $_.family, $options })
    $installed = @(@(Get-DesktopProgram) + @(Get-StoreProgram) | Sort-Object Name, Kind -Unique)
    # Some programs are in no list of Windows. Their data shows that they are used.
    $hidden = @(foreach ($rule in $rules) {
        if (-not $rule.Entry.PSObject.Properties['found'] -or ($installed | Where-Object { $rule.Test.IsMatch($_.Name) })) { continue }
        if (Test-Path -LiteralPath ([Environment]::ExpandEnvironmentVariables($rule.Entry.found))) {
            [pscustomobject]@{ Name = $rule.Entry.name; Version = ''; Kind = 'desktop'; Folder = $null; Publisher = '' }
        }
    })
    foreach ($program in $installed + $hidden) {
        $isPart = [bool] ($parts | Where-Object { $_.IsMatch($program.Name) })
        if ($program.PSObject.Properties['Family'] -and ($families | Where-Object { $_.IsMatch($program.Family) })) { $isPart = $true }
        $rule = $rules | Where-Object { $_.Test.IsMatch($program.Name) } | Select-Object -First 1
        [pscustomobject]@{
            Program = $program; IsPart = $isPart; Rule = $(if ($rule) { $rule.Entry } else { $null })
        }
    }
}

# The profiles of a browser: the folders with settings, without the ones for guests.
function Get-ProfileFolder([string] $UserData) {
    foreach ($folder in Get-ChildItem -LiteralPath $UserData -Directory -ErrorAction SilentlyContinue) {
        if ($folder.Name -in 'Guest Profile', 'System Profile') { continue }
        if (Test-Path -LiteralPath "$($folder.FullName)\Preferences" -PathType Leaf) { $folder.Name }
    }
}

# The places where the list says a program keeps its data, if they are there.
function Get-KnownData($Rule) {
    if ($null -eq $Rule -or -not $Rule.PSObject.Properties['data']) { return }
    $profiles = @{}
    foreach ($place in $Rule.data) {
        $path = [Environment]::ExpandEnvironmentVariables($place.from)
        $names = @($null)
        if ($path -match '^(.+\\User Data)\\Default\\') {
            # The list names the first profile. The others look the same.
            $all = $Matches[1]
            if (-not $profiles.ContainsKey($all)) { $profiles[$all] = @(Get-ProfileFolder $all) }
            $names = $profiles[$all]
        }
        foreach ($name in $names) {
            $from = $place.from; $to = $place.to
            if ($name) { $from = $from.Replace('\Default\', "\$name\"); $to = $to.Replace('/Default/', "/$name/") }
            $path = [Environment]::ExpandEnvironmentVariables($from)
            if (-not (Test-Path -LiteralPath $path)) { continue }
            [pscustomobject]@{
                Path = $path; From = $from; To = $to; What = $place.what; Guess = $false; Profile = $name
                Secret = [bool] $place.PSObject.Properties['secret']  # it opens an account
                Again = [bool] $place.PSObject.Properties['again']  # it can be downloaded again
            }
        }
    }
}
