# The files of every drive as a tree, and what the person decided about each part of it.
# It only reads. A part nobody decided about is always kept.

$FromWindows = '~/From Windows'

# What Windows itself keeps at the top of its drive.
$WindowsOwn = 'Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', 'Users', 'PerfLogs', 'Recovery',
    'Boot', 'Config.Msi', 'MSOCache', 'Documents and Settings', 'OneDriveTemp', 'bootmgr', 'BOOTNXT', 'BOOTSECT.BAK',
    'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'AMTAG.BIN'
$WindowsOwn += '$SysReset', '$WinREAgent', '$WINRE_BACKUP_PARTITION.MARKER', '$GetCurrent', '$Windows.~BT', '$Windows.~WS'
# The last one is a package that was made before.
$EveryDrive = '$RECYCLE.BIN', 'System Volume Information', 'desktop.ini', 'DumpStack.log', 'DumpStack.log.tmp', 'Universal OS Move'
$ProfileOwn = '^(ntuser\..*|ntuser\.dat.*|Application Data|Cookies|Local Settings|My Documents|NetHood|PrintHood|' +
    'Recent|SendTo|Start Menu|Templates)$'
# Folders of Windows inside Program Files.
$ProgramFilesOwn = '^(Common Files|Internet Explorer|ModifiableWindowsApps|WindowsApps|Windows .+|WindowsPowerShell|' +
    'MSBuild|Reference Assemblies|Uninstall Information|desktop\.ini)$'

# One row of the tree. Kind: 'files', 'settings' (of programs), 'program' (belongs to one that is
# listed) or 'temporary' (has no row of its own, see Get-TemporaryNode).
function New-FileNode([string] $Path, [bool] $Folder, [string] $Kind, [string] $To, $Parent) {
    [pscustomobject]@{
        Path = $Path; Name = $(if ($Path -match '^[A-Za-z]:\\?$') { $Path } else { Split-Path $Path -Leaf })
        Folder = $Folder; Kind = $Kind; To = $To; Parent = $Parent
        Keep = $null      # what was decided for this row: $true, $false, or nothing yet
        Owner = $null     # the program it belongs to
        Owners = @()      # settings: the programs of the list that they belong to
        Children = $null  # filled when somebody looks into it
        Bytes = -1L; Count = -1L; Online = 0L; Unread = 0; More = $false
        Skipped = @()     # what in it cannot be taken along, with the reason
        Temporary = @()   # caches in it, found while it is counted. Its size is without them
        Caches = @()      # caches directly in it, found when somebody looks into it
    }
}

function Test-Hidden($Item) { ([int] $Item.Attributes -band 0x6) -eq 0x6 }

# Windows hides its folders "Boot" and "Recovery". One that anybody can see was made by the person.
function Test-WindowsOwn($Item) { $WindowsOwn -contains $Item.Name -and ($Item.Name -notin 'Boot', 'Recovery' -or (Test-Hidden $Item)) }

function Get-Entry([string] $Path) {
    $folder = New-Object IO.DirectoryInfo $(if ($Path.EndsWith(':')) { "$Path\" } else { $Path })
    try { $folder.GetFileSystemInfos() | Sort-Object { $_ -isnot [IO.DirectoryInfo] }, Name } catch { return }
}

# An empty folder and one that cannot be opened look the same in Get-Entry.
function Test-Readable([string] $Path) { try { [void] (New-Object IO.DirectoryInfo $Path).GetFileSystemInfos(); $true } catch { $false } }

function Join-To([string] $To, [string] $Name) { if ($To) { "$To/$Name" } else { '' } }

# Where a file outside the personal folders goes: C:\Old\a -> ~/From Windows/Drive C/Old/a.
# The installer uses the same names.
function Get-OtherPlace([string] $Path) {
    return "$FromWindows/Drive $($Path.Substring(0, 1).ToUpper())/$($Path.Substring(3).Replace('\', '/'))".TrimEnd('/')
}

# These serve many programs, so they never belong to one of them.
$SharedFolders = 'Microsoft', 'Google', 'Adobe', 'Mozilla', 'BraveSoftware', 'Packages', 'Programs', '.config', '.ssh'

# Which places and names of folders belong to which program.
function Get-Claim($Programs) {
    $claim = @{ Places = New-Object Collections.Generic.List[object]; Names = @{}; Publishers = @{} }
    foreach ($item in $Programs) {
        foreach ($path in @($item.Bundle.Data | ForEach-Object { $_.Path }) + @($item.Folders)) {
            # Installers are kept there for many programs.
            if ($path -and $path -notlike '*\Package Cache\*') { $claim.Places.Add([pscustomobject]@{ Path = "$($path.TrimEnd('\'))\"; Item = $item }) }
        }
        foreach ($name in $item.Bundle.Names) { $claim.Names[$name] = @($claim.Names[$name] | Where-Object { $_ }) + $item }
        if ($item.Bundle.Publisher) { $claim.Publishers[$item.Bundle.Publisher] = $true }
    }
    return $claim
}

function Test-SharedFolder([string] $Name, $Claim) {
    if ($SharedFolders -contains $Name) { return $true }
    $plain = Get-PlainName $Name
    # "Discord" is the folder of Discord, also when its publisher has the same name.
    return $plain.Length -gt 2 -and -not $Claim.Names[$plain] -and [bool] @($Claim.Publishers.Keys | Where-Object { $_.StartsWith($plain) }).Count
}

# The rows for one folder or file with settings, with the programs it belongs to. A folder that many
# programs share is replaced by what is in it. Temporary files go to $Temporary.
function Get-SettingRow($Item, $Claim, $Temporary, [int] $Depth = 0) {
    if ($EveryDrive -contains $Item.Name -or (Test-Link $Item)) { return }
    $isFolder = $Item -is [IO.DirectoryInfo]
    $path = $Item.FullName
    $node = New-FileNode $path $isFolder 'settings' (Get-OtherPlace $path) $null
    if ($isFolder -and (Test-Temporary $path)) { $node.Kind = 'temporary'; $Temporary.Add($node); return }
    $owners = @(); $inner = @()
    foreach ($place in $Claim.Places) {
        if ("$path\".StartsWith($place.Path, 'OrdinalIgnoreCase')) {
            # More than this program can lie there, so it is nobody's.
            if ($SharedFolders -notcontains (Split-Path $place.Path -Leaf)) { $owners += $place.Item }
        }
        elseif ($place.Path.StartsWith("$path\", 'OrdinalIgnoreCase')) { $inner += $place.Item }
    }
    # The folder of an app from the Store carries the name of the app and a mark of its publisher.
    $isStore = (Split-Path (Split-Path $path) -Leaf) -eq 'Packages'
    $name = $(if ($isStore) { $Item.Name -replace '_[^_]*$' } else { $Item.Name })
    if ($isFolder -and -not ($inner.Count -and (Test-SharedFolder $name $Claim))) {
        $owners += @($Claim.Names[(Get-PlainName $name)] | Where-Object { $_ })
    }
    # A folder is not the folder of a program only because the program has something in it. The
    # folder around the profiles of a browser is.
    $isBrowser = $isFolder -and $inner.Count -and [IO.Directory]::Exists("$path\User Data")
    if ($isStore -or $isBrowser -or $owners.Count) { $owners += $inner }
    if (-not $owners.Count -and $inner.Count -and $Depth -lt 3 -and (Test-Readable $path)) {
        foreach ($child in Get-Entry $path) { Get-SettingRow $child $Claim $Temporary ($Depth + 1) }
        return
    }
    $seen = @{}
    $node.Owners = @(foreach ($one in $owners) { if (-not $seen[$one.Id]) { $seen[$one.Id] = $true; $one } })
    $node
}

# Everything on the drives that is not Windows. $Owned: folder of a program -> its name.
function Get-FileTree([string] $System, [string] $UserFolder, [string[]] $Drives, $Personal, $Owned, $Programs, $Temporary) {
    $claim = Get-Claim $Programs
    $rows = New-Object Collections.Generic.List[object]
    $known = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($folder in $Personal) {
        if ($folder.Path -notmatch '^[A-Za-z]:\\.' -or -not [IO.Directory]::Exists($folder.Path)) { continue }
        if ($known.Add($folder.Path)) {
            $name = $(if ($folder.Name -eq 'OneDrive') { Split-Path $folder.Path -Leaf } else { $folder.Name })
            $rows.Add((New-FileNode $folder.Path $true 'files' "~/$name" $null))
        }
    }
    if (Test-Path -LiteralPath $UserFolder) {
        foreach ($item in Get-Entry $UserFolder) {
            if ($known.Contains($item.FullName) -or $item.Name -match $ProfileOwn -or (Test-Link $item)) { continue }
            # AppData and names with a dot are where programs keep their settings.
            if ($item.Name -eq 'AppData') {
                foreach ($part in Get-Entry $item.FullName) {
                    if ($part -isnot [IO.DirectoryInfo] -or $part.Name -notin 'Roaming', 'Local', 'LocalLow') { foreach ($row in @(Get-SettingRow $part $claim $Temporary)) { $rows.Add($row) }; continue }
                    if (Test-Link $part) { continue }
                    foreach ($child in Get-Entry $part.FullName) { foreach ($row in @(Get-SettingRow $child $claim $Temporary)) { $rows.Add($row) } }
                }
            } elseif ($item.Name.StartsWith('.')) { foreach ($row in @(Get-SettingRow $item $claim $Temporary)) { $rows.Add($row) } }
            else { $rows.Add((New-FileNode $item.FullName ($item -is [IO.DirectoryInfo]) 'files' "~/$($item.Name)" $null)) }
        }
    }
    $users = Split-Path $UserFolder
    foreach ($item in Get-Entry $users) {
        if ($item.FullName -eq $UserFolder -or $item.Name -in 'Default', 'Default User', 'All Users' -or $EveryDrive -contains $item.Name -or (Test-Link $item)) { continue }
        $rows.Add((New-FileNode $item.FullName ($item -is [IO.DirectoryInfo]) 'files' (Get-OtherPlace $item.FullName) $null))
    }
    foreach ($drive in $Drives) {
        $isSystem = $drive -eq $System
        foreach ($item in Get-Entry $drive) {
            if ($EveryDrive -contains $item.Name -or $known.Contains($item.FullName) -or (Test-Link $item)) { continue }
            if ($isSystem -and ((Test-WindowsOwn $item) -or $item.FullName -eq $users)) { continue }
            $rows.Add((New-FileNode $item.FullName ($item -is [IO.DirectoryInfo]) 'files' (Get-OtherPlace $item.FullName) $null))
        }
        if (-not $isSystem) { continue }
        foreach ($root in 'Program Files', 'Program Files (x86)') {
            foreach ($item in Get-Entry "$drive\$root") {
                if ($item.Name -match $ProgramFilesOwn -or (Test-Link $item)) { continue }
                $row = New-FileNode $item.FullName ($item -is [IO.DirectoryInfo]) 'settings' (Get-OtherPlace $item.FullName) $null
                $inside = $Owned.Keys | Where-Object { Test-Inside $_ $row.Path } | Select-Object -First 1
                if ($inside) { $row.Kind = 'program'; $row.Owner = $Owned[$inside] }
                $rows.Add($row)
            }
        }
        foreach ($item in Get-Entry "$drive\ProgramData") { foreach ($row in @(Get-SettingRow $item $claim $Temporary)) { $rows.Add($row) } }
    }
    foreach ($row in $rows) { Set-NodeOwner $row $Owned; $row }
}

function Set-NodeOwner($Node, $Owned) {
    # The folder of a program in AppData is settings too. The programs it belongs to are known already.
    if ($Node.Kind -eq 'settings') { return }
    foreach ($folder in $Owned.Keys) {
        if (Test-Inside $Node.Path $folder) { $Node.Kind = 'program'; $Node.Owner = $Owned[$folder]; return }
    }
}

# Reads one level of a folder. Very full folders show their first files, and the rest as one row.
function Open-FileNode($Node, $Owned, [string[]] $Personal, [int] $Most = 200) {
    if (-not $Node.Folder -or $null -ne $Node.Children) { return }
    $list = New-Object Collections.Generic.List[object]
    $files = 0
    $Node.Caches = @()  # a very full folder is read twice
    foreach ($item in Get-Entry $Node.Path) {
        if (Test-Link $item) { continue }
        # A personal folder inside another one has its own row.
        if ($Personal -contains $item.FullName -or $EveryDrive -contains $item.Name) { continue }
        $isFolder = $item -is [IO.DirectoryInfo]
        if (-not $isFolder) {
            $files++
            if ($Most -and $files -gt $Most) { $Node.More = $true; continue }
        }
        if ($isFolder -and (Test-Temporary $item.FullName)) {
            $Node.Caches += New-FileNode $item.FullName $true 'temporary' (Join-To $Node.To $item.Name) $null
            continue
        }
        $child = New-FileNode $item.FullName $isFolder $Node.Kind (Join-To $Node.To $item.Name) $Node
        if (-not $isFolder) { $child.Bytes = $item.Length; $child.Count = 1 }
        Set-NodeOwner $child $Owned
        $list.Add($child)
    }
    $Node.Children = $list
}

# Whether settings belong to programs of which none comes along with its data.
function Test-Refused($Node) {
    if (-not $Node.Owners.Count) { return $false }
    foreach ($item in $Node.Owners) { if ($item.Keep -and $item.Data) { return $false } }
    return $true
}

# The nearest decision above a row counts for it. Whoever leaves a program or its data behind has
# decided about its folders too.
function Get-Decision($Node) {
    for ($one = $Node; $null -ne $one; $one = $one.Parent) {
        if ($null -ne $one.Keep) { return $one.Keep }
        if ($one.Owners.Count -and (Test-Refused $one)) { return $false }
    }
    return $null
}

function Set-Decision($Node, $Keep) {
    $Node.Keep = $Keep
    # A decision about a folder counts for all of it, also for what was decided inside before.
    $queue = New-Object Collections.Generic.Queue[object]
    foreach ($child in @($Node.Children | Where-Object { $_ })) { $queue.Enqueue($child) }
    while ($queue.Count) {
        $one = $queue.Dequeue()
        $one.Keep = $null
        foreach ($child in @($one.Children | Where-Object { $_ })) { $queue.Enqueue($child) }
    }
}

function Test-Mixed($Node) {
    if (-not $Node.Children) { return $false }
    $decision = Get-Decision $Node
    foreach ($child in @($Node.Children | Where-Object { $_ })) {
        if (($null -ne $child.Keep -and $child.Keep -ne $decision) -or $child.Kind -ne $Node.Kind -or (Test-Mixed $child)) { return $true }
    }
    return $false
}

# The rows as a flat list in which no path is inside another one. A folder with different
# decisions inside is replaced by what is in it, so that every path has exactly one answer.
function Get-FileChoice($Rows, $Owned, [string[]] $Personal) {
    foreach ($row in $Rows) {
        if ($row.Kind -eq 'program') { continue }
        if ($row.Kind -eq 'settings' -and -not $row.Children) { $row; continue }
        $holdsProgram = $row.Folder -and $row.Kind -eq 'files' -and @($Owned.Keys | Where-Object { Test-Inside $_ $row.Path }).Count
        if ($row.Folder -and ($holdsProgram -or (Test-Mixed $row))) {
            if ($row.More) {
                # Now every file counts, not only the first ones.
                $old = @{}
                foreach ($child in $row.Children) { $old[$child.Path] = $child }
                $row.Children = $null; $row.More = $false
                Open-FileNode $row $Owned $Personal 0
                $row.Children = @(foreach ($child in $row.Children) { if ($old[$child.Path]) { $old[$child.Path] } else { $child } })
            }
            Open-FileNode $row $Owned $Personal 0
            # Nobody can look into the folder of another account, so it stays one row.
            if (-not $row.Children.Count -and -not (Test-Readable $row.Path)) { $row; continue }
            Get-FileChoice $row.Children $Owned $Personal
            continue
        }
        $row
    }
}

# All temporary files are one decision. These are the folders that it is about. $Temporary: what
# Find-Thing gave.
function Get-TemporaryNode($Choice, $Temporary) {
    $Temporary.Nodes
    $seen = New-Object 'Collections.Generic.HashSet[string]'
    foreach ($node in $Choice) {
        if ((Get-Decision $node) -ne $false) { $node.Temporary }
        for ($one = $node.Parent; $null -ne $one -and $seen.Add($one.Path); $one = $one.Parent) {
            if ((Get-Decision $one) -ne $false) { $one.Caches }
        }
    }
}

$MostSkipped = 300  # of one row, or the list of the package gets too long for the installer

# Links and folders that cannot be opened have no row. The ones next to the rows on the drive of
# Windows are looked for here, and the ones inside a row while it is counted.
function Get-SkippedItem($Choice, [string] $System, [string] $UserFolder) {
    $folders = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($folder in "$System\", "$System\Program Files", "$System\Program Files (x86)", "$System\ProgramData", "$UserFolder\AppData", "$UserFolder\AppData\Roaming", "$UserFolder\AppData\Local", "$UserFolder\AppData\LocalLow", (Split-Path $UserFolder), $UserFolder) { [void] $folders.Add($folder) }
    foreach ($node in $Choice) {
        if (-not (Test-Inside $node.Path "$System\")) { continue }
        for ($folder = Split-Path $node.Path; $folder.Length -gt $System.Length + 1; $folder = Split-Path $folder) { [void] $folders.Add($folder) }
    }
    foreach ($folder in $folders) {
        if (-not (Test-Path -LiteralPath $folder)) { continue }
        try { $items = (New-Object IO.DirectoryInfo $folder).GetFileSystemInfos() } catch { New-LeftOut $folder 'could not be read'; continue }
        foreach ($item in $items) {
            # Hidden links with old names of folders belong to Windows.
            if (-not ([int] $item.Attributes -band 0x400) -or (Test-Hidden $item) -or $EveryDrive -contains $item.Name) { continue }
            if ($folder -eq "$System\" -and (Test-WindowsOwn $item)) { continue }
            if (-not (Test-Link $item)) { continue }
            $isRead = $null -ne (Get-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue)
            New-LeftOut $item.FullName $(if ($isRead) { 'a link to another place' } else { 'could not be read' })
        }
    }
}

# What cannot be taken along of one row, or the whole row.
function Get-SkippedPart($Node) {
    if ($Node.Folder) {
        if ($Node.Bytes -ge 0) { $Node.Skipped } else { New-LeftOut $Node.Path 'could not be read' }
        return
    }
    $file = New-Object IO.FileInfo ('\\?\' + $Node.Path)
    if (-not $file.Exists) { New-LeftOut $Node.Path 'could not be read' }
    elseif ([int] $file.Attributes -band $OnlineOnly) { New-LeftOut $Node.Path 'stored online only' }
}

function Measure-FileNode($Node, [string[]] $Personal, [scriptblock] $Stop) {
    if ($Node.Bytes -ge 0) { return }
    if (-not $Node.Folder) {
        $file = New-Object IO.FileInfo ('\\?\' + $Node.Path)
        $Node.Count = 1; $Node.Bytes = $file.Length
        return
    }
    $others = @($Personal | Where-Object { $_ -ne $Node.Path })
    $skipped = New-Object Collections.Generic.List[object]
    $tell = {
        param($Path, $Why)
        if ($skipped.Count -lt $MostSkipped) { $skipped.Add((New-LeftOut $Path.Replace('\\?\', '') $Why)) }
        elseif ($skipped.Count -eq $MostSkipped) { $skipped.Add((New-LeftOut $Node.Path 'contains more items that are not transferred')) }
    }
    $later = New-Object Collections.Generic.List[string]
    $isCache = $(if ($Node.Kind -ne 'temporary') {
        {
            param($Path, $Name)
            if (-not $TemporaryNames.Contains($Name) -and $Path.IndexOf('\.cache\', [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $false }
            if (-not (Test-Temporary $Path)) { return $false }
            $later.Add($Path.Replace('\\?\', ''))
            return $true
        }
    })
    $sizes = Measure-Folder $Node.Path $others $Stop $tell $isCache
    if (-not $sizes.complete) { return }
    $caches = @(foreach ($path in $later) {
        $cache = New-FileNode $path $true 'temporary' (Join-To $Node.To $path.Substring($Node.Path.TrimEnd('\').Length + 1).Replace('\', '/')) $null
        Measure-FileNode $cache $Personal $Stop
        if ($cache.Bytes -lt 0) { return }
        $cache
    })
    $Node.Temporary = $caches
    $Node.Skipped = $skipped.ToArray()
    $Node.Online = $sizes.onlineOnlyFiles; $Node.Unread = $sizes.skippedFolders
    $Node.Count = $sizes.files + $sizes.onlineOnlyFiles
    $Node.Bytes = $sizes.bytes
}
