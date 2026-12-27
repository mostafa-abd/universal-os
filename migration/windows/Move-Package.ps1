# The programs of this computer with a decision for each, and the package that takes everything along.
# The package is a folder with move.json, files.sha256, data, files, signin and locked.

$PackageName = 'Universal OS Move'
$Spaces = '~/.local/share/universal-os/windows'  # where Windows programs live on Universal OS
$Spare = 200MB
$Large = 100MB

# Browsers whose sign-ins the extension in migration/extension can save.
$SignInBrowsers = 'edge', 'chrome', 'brave'

# --- Programs -----------------------------------------------------------------

# Why a program is expected to be signed in, or not. The texts are translated in ar.json.
# $Choices holds SignIns, GitHub and Password, as the window and the package have them.
function Get-Expectation($Item, $Choices) {
    $way = $Item.Way; $signIn = $Item.SignIn
    $hasPassword = [bool] $Choices.Password
    if (-not $Item.Keep) { return 'no', 'You chose to leave it behind.' }
    if ($way -in 'none', 'alternative') { return 'no', $(if ($Item.Reason) { $Item.Reason } else { 'There is no way to run it on Universal OS yet.' }) }
    if ($way -in 'wine', 'unknown') {
        if ($Item.Store) { return 'no', 'Programs of the Microsoft Store run only in Windows.' }
        if (-not $Item.Copied) { return 'ask', 'Its Windows version must be installed again. This has not been tested on Universal OS yet.' }
        if ($way -eq 'unknown') { return 'ask', 'This program is not known yet. Its Windows version will be tried, which has not been done on Universal OS yet.' }
        if ($Item.Doubt) { return 'ask', 'Some reports say that its Windows version does not work well on Linux. It will still be tried.' }
        if ($Item.Evidence -eq 'none') { return 'ask', 'Its Windows version will be tried, which has not been done on Universal OS yet.' }
    }
    if ($signIn -eq 'none') {
        if ($way -eq 'wine') { return 'ready', 'It requires no account. Its Windows version is used, which has not been tested on Universal OS yet.' }
        return 'ready', 'It requires no account.'
    }
    if ($SignInBrowsers -contains $Item.Id) {
        $saved = @($Choices.SignIns | Where-Object { $_ -and $_.Program -eq $Item.Id }).Count
        if (-not $saved) { return 'ask', 'Save the sign-ins of this browser with the extension, or sign in again.' }
        if ($saved -lt $Item.Profiles.Count) { return 'ask', 'The sign-ins of some profiles have not been saved.' }
        return 'ready', 'Its sign-ins are transferred. Some websites may still ask you to sign in again.'
    }
    if ($Item.Id -eq 'github-cli' -and $hasPassword -and $Choices.GitHub -eq $true) { return 'ready', 'Its sign-in is transferred in a locked form.' }
    if (-not $Item.Data) { return 'ask', 'You chose to leave its data behind, so it starts without data.' }
    if ($signIn -eq 'absent') { return 'ready', 'No sign-in of this program was found on this computer.' }
    if (-not $hasPassword -and ($signIn -eq 'kept' -or ($Item.Bundle.Data | Where-Object { $_.PSObject.Properties['Secret'] -and $_.Secret }))) {
        return 'ask', 'Choose a password on the page "Sign-ins", so that its sign-in can be transferred.'
    }
    if ($signIn -eq 'kept') { return 'ready', 'Its sign-in is transferred in a locked form.' }
    if ($Item.SignInNote) { return 'ask', $Item.SignInNote }
    if ($way -eq 'web') { return 'ask', 'It opens in the browser. Sign in there if you are asked to.' }
    if ($signIn -eq 'again') { return 'ask', 'Windows stores this sign-in for this computer only. Please sign in once.' }
    return 'ask', 'It is not known yet whether you will need to sign in.'
}

function Get-RuleText($Rule, [string] $Name) { if ($Rule -and $Rule.PSObject.Properties[$Name]) { "$($Rule.$Name)" } else { '' } }

# The profiles of a browser with the names that the person gave them.
function Get-BrowserProfile($Rule) {
    $place = $(if ($Rule.PSObject.Properties['data']) { @($Rule.data | ForEach-Object { $_.from } | Where-Object { $_ -match '\\User Data\\Default\\' }) } else { @() })
    if (-not $place.Count) { return }
    $all = [Environment]::ExpandEnvironmentVariables(($place[0] -replace '\\Default\\.*$', ''))
    $folders = @(Get-ProfileFolder $all)
    $names = Get-ProfileName $all
    $given = @($folders | ForEach-Object { if ($names[$_]) { $names[$_] } else { $_ } })
    for ($i = 0; $i -lt $folders.Count; $i++) {
        # Two profiles can have the same name.
        $same = @($given | Where-Object { $_ -eq $given[$i] }).Count -gt 1
        [pscustomobject]@{ Folder = $folders[$i]; Name = $(if ($same) { "$($given[$i]) ($($folders[$i]))" } else { $given[$i] }) }
    }
}

# Folder of a profile -> its name. The browser keeps the names in an open list.
function Get-ProfileName([string] $UserData) {
    $names = @{}
    try {
        $list = ([IO.File]::ReadAllText("$UserData\Local State") | ConvertFrom-Json).profile.info_cache
        foreach ($one in $list.PSObject.Properties) { $names[$one.Name] = "$($one.Value.name)".Trim() }
    } catch { Write-Verbose 'The names of the profiles could not be read.' }
    return $names
}

# A short mark out of a name, the same in every package. A number out of the order of the list would give
# a program the place that another one got from an earlier package.
function Get-NameMark([string] $Name) {
    $bytes = New-Object IO.MemoryStream (, [Text.Encoding]::UTF8.GetBytes($Name))
    return (Get-StreamHash $bytes).Substring(0, 8)
}

# Every program with what comes along. One entry for one id, also when Windows lists it twice.
function Get-MoveProgram($Map) {
    $services = @(Get-ServicePath)
    $items = [ordered]@{}
    foreach ($known in Get-KnownProgram $Map) {
        if ($known.IsPart) { continue }
        $bundle = Get-Bundle $known $services
        $rule = $known.Rule
        $id = $bundle.Id
        if ($id -notmatch '^[a-z0-9][a-z0-9-]*$') { $id = "app-$(Get-NameMark $bundle.Name)" }
        if ($items.Contains($id)) {
            # The same program in another version. Its data is already in the list.
            if ($rule -and $rule.way -ne 'wine') {
                $items[$id].Folders += @($bundle.InstallFolder | Where-Object { $_ })
                # One entry stands for all tools of this maker, so another tool has to be named.
                if ($id -eq 'jetbrains' -and $items[$id].Bundle.Names -notcontains (Get-PlainName $bundle.Name)) {
                    $items[$id].Bundle.Names += $bundle.Names
                    $items[$id].Name = $items[$id].Bundle.Name = "$($items[$id].Name), $($bundle.Name)"
                }
                continue
            }
            $id = "$id-$(Get-NameMark $bundle.Name)"
            if ($items.Contains($id)) { $id = "$id-$($items.Count + 1)" }
        }
        # The Windows version comes along only when it is what will run there.
        $runs = $bundle.Way -in 'wine', 'unknown' -and -not (Get-RuleText $rule 'installer')
        if (-not $runs) {
            $bundle.Folder = $null
            $bundle.Data = @($bundle.Data | Where-Object { -not $_.Guess })
        }
        # Two names for one folder are one program, and both kinds of data belong to it.
        $twin = $(if ($bundle.Folder) { $items.Values | Where-Object { $_.Bundle.Folder -eq $bundle.Folder } | Select-Object -First 1 })
        if ($twin) {
            $twin.Bundle.Names += $bundle.Names
            $twin.Name = $twin.Bundle.Name = "$($twin.Name), $($bundle.Name)"
            $paths = @($twin.Bundle.Data | ForEach-Object { $_.Path })
            $twin.Bundle.Data += @($bundle.Data | Where-Object { $_.Path -notin $paths })
            $twin.Bundle.Registry = @($twin.Bundle.Registry + $bundle.Registry | Sort-Object -Unique)
            continue
        }
        $signIn = $bundle.SignIn
        # The list names files that open the account, and none of them is here.
        $secret = @($(if (Get-RuleText $rule 'data') { $rule.data }) | Where-Object { $_.PSObject.Properties['secret'] })
        if ($signIn -eq 'kept' -and $secret.Count -and -not ($bundle.Data | Where-Object { $_.Secret })) { $signIn = 'absent' }
        $items[$id] = [pscustomobject]@{
            Id = $id; Name = $bundle.Name; Version = $bundle.Version; Way = $bundle.Way; Target = $bundle.Target
            Offer = Get-RuleText $rule 'offer'; Reason = Get-RuleText $rule 'reason'
            Evidence = Get-RuleText $rule 'evidence'; Doubt = [bool] (Get-RuleText $rule 'doubt'); Store = $known.Program.Kind -eq 'store'
            SignIn = $signIn; SignInNote = Get-RuleText $rule 'signInNote'; Bundle = $bundle; Copied = [bool] $bundle.Folder
            Folders = @($bundle.InstallFolder | Where-Object { $_ })
            Profiles = @(if ($SignInBrowsers -contains $id) { Get-BrowserProfile $rule })
            Keep = $true; Data = $true; Decided = $false; Sizes = $null
            # Places that stay out of the package. What can be downloaded again is there from the start.
            Out = @($bundle.Data | Where-Object { $_.PSObject.Properties['Again'] -and $_.Again } | ForEach-Object { $_.Path })
        }
    }
    return @($items.Values)
}

# Where a path lies in the space of a Windows program: C:\Users\a -> drive_c/users/a
function Get-SpacePlace([string] $Path) {
    $rest = $Path.Substring(3).Replace('\', '/') -replace '^users(?=/|$)', 'users'
    return "drive_$($Path.Substring(0, 1).ToLower())/$rest"
}

# The parts of a program with their places in the package and on Universal OS. A part on another
# drive than Windows stays there, because only the drive of Windows is replaced.
function Get-ProgramPart($Item, [string] $System, [bool] $Trial) {
    if (-not $Item.Keep) { return }
    $bundle = $Item.Bundle
    $space = "$Spaces/$($Item.Id)"
    $places = @()
    if ($Item.Data) { $places += @($bundle.Data) }
    if ($bundle.Folder) { $places += [pscustomobject]@{ Path = $bundle.Folder; To = $null; Program = $true } }
    $number = 0
    foreach ($place in $places) {
        $number++
        $path = $place.Path
        $isFile = Test-Path -LiteralPath $path -PathType Leaf
        $to = $place.To
        if (-not $to) {
            if ($bundle.Folder) { $to = "$space/$(Get-SpacePlace $path)" }
            else { $to = "$FromWindows/Programs/$($Item.Id)/$number/$(Split-Path $path -Leaf)" }
        }
        $inside = "data/$($Item.Id)/$number"
        $isProgram = [bool] $place.PSObject.Properties['Program']
        [pscustomobject]@{
            Kind = $(if ($isProgram) { 'program' } else { 'data' })
            From = $path; To = $to; File = $isFile; Folder = $inside
            In = $(if ($isFile) { "$inside/$(Split-Path $path -Leaf)" } else { $inside })
            Profile = $(if ($place.PSObject.Properties['Profile']) { $place.Profile } else { $null })
            # The whole part opens an account.
            Secret = -not $isProgram -and (($place.PSObject.Properties['Secret'] -and $place.Secret) -or (Get-SignInKind $path) -eq 'locked')
            Again = [bool] ($place.PSObject.Properties['Again'] -and $place.Again)
            Stays = -not $Trial -and -not (Test-Inside $path "$System\")
        }
    }
    # The registry is useful only together with the program.
    if (-not $bundle.Folder) { return }
    foreach ($key in $bundle.Registry) {
        $number++
        $inside = "data/$($Item.Id)/$number"
        [pscustomobject]@{
            Kind = 'registry'; From = $key; To = "$space/registry/$number.reg"; File = $true; Profile = $null
            Folder = $inside; In = "$inside/$number.reg"; Secret = $false; Again = $false; Stays = $false
        }
    }
}

# Counts every part once, so that each choice can show its size at once. A large folder in the data
# of a program is a piece of its own, which can be left out.
function Measure-Program($Item, [string] $System, [scriptblock] $Stop) {
    $all = $Item.PSObject.Copy()
    $all.Keep = $true; $all.Data = $true
    $sizes = @(foreach ($part in @(Get-ProgramPart $all $System $false)) {
        if (& $Stop) { return }
        if ($part.Kind -eq 'registry') { continue }
        $size = { param($Path, $Bytes, $Locked, $Piece) [pscustomobject]@{ Kind = $part.Kind; Stays = $part.Stays; Path = $Path; Bytes = $Bytes; Locked = $Locked; Piece = $Piece; Again = $part.Again } }
        $found = Get-FileList $part.From ($part.Kind -eq 'program') (-not $part.Secret)
        if ($part.Secret) { & $size $part.From $found.Bytes $true $false; continue }
        if ($found.LockedBytes) { & $size $part.From $found.LockedBytes $true $false }
        $rest = $found.Bytes
        if ($part.Kind -eq 'data' -and -not $part.Again -and -not $part.File -and $rest -ge $Large) {
            $inside = @{}
            $start = $LongPath.Length + $part.From.TrimEnd('\').Length + 1
            foreach ($file in $found.Files) {
                $name = $file.FullName.Substring($start)
                $end = $name.IndexOf('\')
                if ($end -gt 0) { $inside[$name.Substring(0, $end)] += $file.Length }
            }
            foreach ($name in @($inside.Keys)) {
                if ($inside[$name] -lt $Large) { continue }
                & $size "$($part.From.TrimEnd('\'))\$name" $inside[$name] $false $true
                $rest -= $inside[$name]
            }
        }
        & $size $part.From $rest $false $part.Again
    })
    $Item.Sizes = $sizes
}

# The space a program needs in the package. -1: not counted yet.
function Get-ProgramBytes($Item, [bool] $Trial, [bool] $WithLocked) {
    if ($null -eq $Item.Sizes) { return -1L }
    $sum = 0L
    foreach ($size in $Item.Sizes) {
        if (-not $Item.Keep -or ($size.Stays -and -not $Trial) -or ($size.Kind -eq 'data' -and -not $Item.Data)) { continue }
        if ($size.Locked) { if ($WithLocked) { $sum += $size.Bytes } }
        elseif ($Item.Out -notcontains $size.Path) { $sum += $size.Bytes }
    }
    return $sum
}

# Programs that still run while a folder of theirs is copied. It may be half written.
function Get-RunningProgram($List) {
    $processes = @(Get-RunningProcess)
    $seen = @{}
    foreach ($one in $List) {
        if (-not $one.Program -or -not $one.Copy -or $one.Part.File -or $seen[$one.Program.Id]) { continue }
        $item = $one.Program
        $seen[$item.Id] = $true
        $names = @(Get-RunningName $item.Bundle $processes)
        if ($names.Count) { [pscustomobject]@{ Name = $item.Name; Processes = $names } }
    }
}

# --- Sign-ins -----------------------------------------------------------------

# Looks only whether it is such a file. What is in it needs the password: Read-SignInFile.
function Test-SignInFile([string] $Path) {
    try { $stream = New-Object IO.FileStream $Path, 'Open', 'Read', 'Read' } catch { return $false }
    try {
        $start = New-Object byte[] 8
        return $stream.Length -gt 52 -and $stream.Read($start, 0, 8) -eq 8 -and
            [Text.Encoding]::ASCII.GetString($start) -ceq 'UOSMOVE1'
    } finally { $stream.Dispose() }
}

# The answer of "gh auth token", which is the official way to take this sign-in to another computer.
# It is asked for only after a yes, and it stays in memory. Nothing, when there is no such sign-in.
function Get-GitHubToken($Item) {
    $places = @($Item.Folders) + "$env:ProgramFiles\GitHub CLI" + @(Get-Command gh.exe -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { Split-Path $_.Source })
    $file = $places | Where-Object { $_ } | ForEach-Object { "$_\gh.exe" } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $file) { return }
    $start = New-Object Diagnostics.ProcessStartInfo $file, 'auth token --hostname github.com'
    $start.UseShellExecute = $false; $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    $start.EnvironmentVariables['GH_PROMPT_DISABLED'] = '1'; $start.EnvironmentVariables['GH_NO_UPDATE_NOTIFIER'] = '1'
    $process = [Diagnostics.Process]::Start($start)
    try {
        $answer = $process.StandardOutput.ReadToEndAsync()
        [void] $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(60000)) { $process.Kill(); return }
        $text = $answer.Result.Trim()
        if ($process.ExitCode -eq 0 -and $text -match '^\S+$') { return , [Text.Encoding]::UTF8.GetBytes($text) }
    } finally { $process.Dispose() }
}

# --- The virtual disk of a trial ----------------------------------------------

# Making a virtual disk needs an administrator, so Windows asks here and only here.
function Open-MoveDisk([string] $File, [int] $Megabytes) {
    $answer = [IO.Path]::GetTempFileName()
    # Encoded, so that no letter of a path can become part of the command.
    $words = (Join-Path $PSScriptRoot 'New-MoveDisk.ps1'), $File, $answer | ForEach-Object { "'" + ($_ -replace "'", "''") + "'" }
    $text = "& $($words[0]) -File $($words[1]) -Megabytes $Megabytes -Answer $($words[2]) -Owner $PID"
    $code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text))
    $options = @{
        FilePath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
        ArgumentList = '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $code
        Verb = 'RunAs'; WindowStyle = 'Hidden'; PassThru = $true
    }
    try { $helper = Start-Process @options } catch {
        [IO.File]::Delete($answer)
        throw 'Windows did not grant permission to create a virtual disk.'
    }
    $result = Wait-MoveDisk $helper $answer
    if ($result -notmatch '^ok ([A-Z]:)$') { [IO.File]::Delete($answer); throw (New-DiskProblem $result) }
    return [pscustomobject]@{ Drive = $Matches[1]; Helper = $helper; Answer = $answer }
}

function Close-MoveDisk($Disk) {
    try {
        [IO.File]::WriteAllText("$($Disk.Answer).close", '')
        $result = Wait-MoveDisk $Disk.Helper "$($Disk.Answer).closed"
        if ($result -ne 'ok') { throw (New-DiskProblem $result) }
    } finally {
        foreach ($end in '', '.close', '.closed') { [IO.File]::Delete("$($Disk.Answer)$end") }
    }
}

# What the helper wrote, or nothing when it ended without a word.
function Wait-MoveDisk($Helper, [string] $File) {
    while ($true) {
        $ended = $Helper.HasExited
        try { $text = [IO.File]::ReadAllText($File) } catch { $text = '' }
        if ($text -or $ended) { return $text }
        Start-Sleep -Milliseconds 200
    }
}

function New-DiskProblem([string] $Detail) {
    $problem = New-Object InvalidOperationException 'The virtual disk could not be used.'
    $problem.Data['Detail'] = $Detail
    return $problem
}

# --- Writing ------------------------------------------------------------------

function New-PrivateFolder([string] $Path) {
    # Only this user, administrators and Windows may open it.
    $rules = New-Object Security.AccessControl.DirectorySecurity
    $rules.SetAccessRuleProtection($true, $false)
    $people = @([Security.Principal.WindowsIdentity]::GetCurrent().User)
    $people += 'S-1-5-32-544', 'S-1-5-18' | ForEach-Object { New-Object Security.Principal.SecurityIdentifier $_ }
    foreach ($one in $people) {
        $words = $one, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
        $rules.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $words))
    }
    [void] [IO.Directory]::CreateDirectory($Path, $rules)
}

# What has to be copied: programs always, files only in a trial and only when somebody chose them.
function Get-CopyList($Move) {
    foreach ($item in $Move.Programs) {
        foreach ($part in @(Get-ProgramPart $item $Move.System $Move.Trial)) {
            [pscustomobject]@{
                Program = $item; Part = $part; File = $null; Path = $part.From; Skip = @($item.Out)
                Secret = $part.Secret; Copy = -not $part.Stays -and ($Move.Password -or -not $part.Secret)
                All = $part.Kind -eq 'program'  # caches of a program folder may be needed
            }
        }
    }
    # An exported file with passwords goes into the locked part only.
    $locked = @($Move.Passwords | Where-Object { $_ } | ForEach-Object { $_.File })
    # A personal folder can lie in another one, like Documents in OneDrive. It has its own decision and
    # its own place, so the folder around it does not bring it.
    $tops = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($node in $Move.Files) {
        for ($top = $node; $null -ne $top.Parent; $top = $top.Parent) { }
        [void] $tops.Add($top.Path)
    }
    foreach ($node in $Move.Files) {
        $copy = $Move.Trial -and $node.Kind -eq 'files' -and (Get-Decision $node) -eq $true -and $node.Path -notin $locked
        [pscustomobject]@{
            Program = $null; Part = $null; File = $node; Path = $node.Path
            Skip = $locked + @(if ($copy) { $tops | Where-Object { $_ -ne $node.Path -and (Test-Inside $_ $node.Path) } })
            Secret = -not $node.Folder -and (Get-SignInKind $node.Path) -eq 'locked'; Copy = $copy; All = $true
        }
    }
}

# Counts first, so that a full disk is noticed before anything is written.
function Measure-CopyList($List, [bool] $WithLocked, [scriptblock] $Each) {
    $total = 0L
    foreach ($one in $List) {
        if (-not $one.Copy -or $one.Path -match '^HK') { continue }
        if ($Each) { & $Each $one.Path 0 }
        $found = Get-FileList $one.Path $one.All (-not $one.Secret) $one.Skip
        $total += $found.Bytes + $(if ($WithLocked) { $found.LockedBytes } else { 0L })
    }
    return $total
}

function Write-SignInFile([string] $From, [string] $Name, [string] $Folder, $Sums) {
    [void] [IO.Directory]::CreateDirectory("$LongPath$Folder\signin")
    $target = "$LongPath$Folder\$($Name.Replace('/', '\'))"
    $sum = Get-Hash $From
    [IO.File]::Copy($From, $target, $false)
    if ((Get-Hash $target) -ne $sum) { throw 'The file with the sign-ins could not be copied.' }
    $Sums.Add("$sum  $Name")
}

# Locks files that open an account. $From is the folder or file that they belong to, $To its place on
# Universal OS. Without a password they are only named.
function Write-LockedList($Out, $Files, [string] $From, [string] $To, $Program, $Profile, [scriptblock] $Each) {
    if (-not $Out.Locked) { $Out.Left.Add((New-LeftOut $From 'gives access to an account')); return }
    foreach ($file in $Files) {
        $plain = $file.FullName.Substring($LongPath.Length)
        $entry = [ordered]@{ program = $Program }
        if ($Profile) { $entry.folder = $Profile }
        $entry.from = $plain
        $entry.to = $To + $plain.Substring($From.Length).Replace('\', '/')
        if ($Each) { & $Each $plain $file.Length }
        try { Add-LockedFile $Out.Locked $entry $file.FullName $Out.Sums }
        catch { $Out.Left.Add((New-LeftOut $plain (Get-CopyProblem $_.Exception.GetBaseException()))) }
    }
}

# $Out holds what is written so far: Folder, Sums, Left and Locked.
function Write-ProgramPart($One, $Out, [scriptblock] $Each) {
    $part = $One.Part; $program = $One.Program.Id; $folder = $Out.Folder
    $inside = $part.Folder.Replace('/', '\')
    $entry = [ordered]@{ kind = $part.Kind; from = $part.From; to = $part.To; in = $part.In }
    if ($part.Stays) { $entry.in = $null; return $entry }
    if ($part.Secret) {
        # Without a password it can be put in place from the old drive, where it still is.
        if (-not $Out.Locked) { $Out.Left.Add([pscustomobject]@{ From = $part.From; Why = 'gives access to an account'; Program = $program; To = $part.To }); return }
        $found = Get-FileList $part.From $false $false
        $Out.Left.AddRange($found.LeftOut)
        Write-LockedList $Out $found.Files $part.From $part.To $program $part.Profile $Each
        return
    }
    [void] [IO.Directory]::CreateDirectory("$LongPath$folder\$inside")
    if ($part.Kind -eq 'registry') {
        $target = "$folder\$($part.In.Replace('/', '\'))"
        & "$env:SystemRoot\System32\reg.exe" export $part.From $target /y | Out-Null
        if ($LASTEXITCODE -ne 0) { $Out.Left.Add((New-LeftOut $part.From 'could not be read')); return }
        $Out.Sums.Add("$(Get-Hash $target)  $($part.In)")
        return $entry
    }
    $found = Get-FileList $part.From $One.All $true $One.Skip
    $failed = Copy-Tree $part.From $found.Files $folder $inside $Out.Sums $Each
    $Out.Left.AddRange($found.LeftOut)
    $Out.Left.AddRange($failed)
    foreach ($group in $found.Locked) {
        Write-LockedList $Out $group.Files $group.From (Get-InnerPlace $part.From $part.To $group.From) $program $part.Profile $Each
    }
    if ($part.File -and $failed.Count) { return }
    return $entry
}

# The place on Universal OS of something inside a folder with a known place.
function Get-InnerPlace([string] $Folder, [string] $To, [string] $Path) {
    return $To + '/' + $Path.Substring($Folder.TrimEnd('\').Length + 1).Replace('\', '/')
}

function Write-FileEntry($One, $Move, $Out, [scriptblock] $Each) {
    $node = $One.File
    $decision = Get-Decision $node
    # On another drive than Windows nothing is replaced, so there it has no new place.
    $moves = $Move.Trial -or (Test-Inside $node.Path "$($Move.System)\")
    $entry = [ordered]@{
        from = $node.Path; keep = $decision -ne $false; decided = $null -ne $decision
        bytes = [Math]::Max(0L, $node.Bytes); count = [Math]::Max(0L, $node.Count)
        to = $(if ($moves) { $node.To } else { $null }); place = 'stays'
    }
    if (-not $One.Copy) { return $entry }
    if ($One.Secret) {
        Write-LockedList $Out (Get-FileList $node.Path $true $false).Files $node.Path $node.To $null $null $Each
        return $entry
    }
    $name = "files/$($node.Path.Substring(0, 1).ToUpper())/$($node.Path.Substring(3).Replace('\', '/'))"
    $inside = $name.Replace('/', '\')
    if ($node.Folder) { [void] [IO.Directory]::CreateDirectory("$LongPath$($Out.Folder)\$inside") } else { $inside = Split-Path $inside }
    $found = Get-FileList $node.Path $true $true $One.Skip
    $before = $Out.Sums.Count
    $failed = Copy-Tree $node.Path $found.Files $Out.Folder $inside $Out.Sums $Each
    # What is skipped here is an exported file with passwords, which is in the locked part, or a
    # folder with an entry of its own.
    foreach ($lost in $found.LeftOut) { if ($One.Skip -notcontains $lost.From) { $Out.Left.Add($lost) } }
    $Out.Left.AddRange($failed)
    $entry.count = $Out.Sums.Count - $before
    foreach ($group in $found.Locked) {
        Write-LockedList $Out $group.Files $group.From (Get-InnerPlace $node.Path $node.To $group.From) $null $null $Each
    }
    if ($node.Folder -or -not $failed.Count) { $entry.place = 'package'; $entry.in = $name }
    return $entry
}

# What can be wrong before anything is written. $Target is the new folder or the new virtual disk.
function Get-CheckedMove($Move, [string] $Target, [scriptblock] $Each) {
    if (Test-Path -LiteralPath "$Target\move.json") { throw 'This location already contains a package. Choose another location.' }
    if ((Test-Path -LiteralPath $Target) -and (Get-ChildItem -LiteralPath $Target -Force | Select-Object -First 1)) {
        throw 'This folder is not empty. Choose another location.'
    }
    $list = @(Get-CopyList $Move)
    $running = @(Get-RunningProgram $list)
    if ($running.Count) { throw "Close these programs first: $(($running | ForEach-Object { $_.Name }) -join ', ')" }
    foreach ($one in $list) {
        if ($one.Copy -and $one.Path -notmatch '^HK' -and (Test-Inside $Target $one.Path)) {
            throw 'The package cannot be created inside a folder that is copied. Choose another location.'
        }
    }
    foreach ($one in $Move.SignIns) {
        if (-not (Test-SignInFile $one.File)) { throw "This file does not contain sign-ins: $($one.File)" }
    }
    foreach ($one in $Move.Passwords) {
        if (-not (Test-Path -LiteralPath $one.File -PathType Leaf)) { throw 'The exported file with passwords was not found. Choose it again.' }
    }
    $need = Measure-CopyList $list ([bool] $Move.Password) $Each
    $free = (New-Object IO.DriveInfo $Target.Substring(0, 2)).AvailableFreeSpace
    if ($free -lt $need + $Spare) {
        throw "There is not enough space. $(Format-Size ($need + $Spare)) is required and $(Format-Size $free) is available."
    }
    return [pscustomobject]@{ List = $list; Need = $need }
}

# Takes back a package that was not finished. Only for a folder that this program made or found empty.
function Remove-HalfPackage([string] $Folder) {
    $all = New-Object IO.DirectoryInfo "$LongPath$Folder"
    if (-not $all.Exists) { return }
    foreach ($file in $all.EnumerateFiles('*', 'AllDirectories')) { $file.Attributes = 'Normal' }
    $all.Delete($true)
}

<# Writes the package into a new folder. $Move holds:
     Temporary          the decision about temporary files, see Get-TemporaryNode
     Programs, Files    what Get-MoveProgram and Get-FileChoice gave, with the decisions
     SignIns            files of the extension: Program (id of a browser), Folder and Profile, File
     Passwords          files that a browser exported: Program, Folder, File
     Password           a SecureString, or nothing. Without it, files that open an account stay out
     GitHub             $true: ask GitHub CLI for its sign-in
     System, User       the drive of Windows ("C:") and the folder of the user
     Folder, Trial      the new folder, and whether files are copied too
   $Each is called before every file with its path and size. What it throws ends the copy.
   $Checked is what Get-CheckedMove gave, if it was asked before. #>
function Write-MovePackage($Move, [scriptblock] $Each, $Checked) {
    $folder = $Move.Folder.TrimEnd('\')
    if (-not $Checked) { $Checked = Get-CheckedMove $Move $folder $Each }
    try { Write-CheckedPackage $Move $folder $Checked $Each } catch {
        $why = $_
        try { Remove-HalfPackage $folder } catch { }
        throw $why
    }
}

# Writes the package of a trial to a new virtual disk, and closes the disk again.
function Write-MoveDisk($Move, [string] $File, [scriptblock] $Each, $Checked) {
    if (-not $Checked) { $Checked = Get-CheckedMove $Move $File $Each }
    # The file grows only with what is in it, so there is room to spare for many small files.
    $megabytes = [int] [Math]::Ceiling($Checked.Need / 1MB * 1.2) + 2048
    $disk = Open-MoveDisk $File $megabytes
    $done = $null
    try {
        $Move.Folder = "$($disk.Drive)\$PackageName"
        $done = Write-MovePackage $Move $Each $Checked
    } finally {
        try { Close-MoveDisk $disk } finally { if (-not $done) { [IO.File]::Delete($File) } }
    }
    $done.Folder = $File
    return $done
}

function Write-CheckedPackage($Move, [string] $folder, $Checked, [scriptblock] $Each) {
    $need = $Checked.Need
    New-PrivateFolder $folder
    $out = [pscustomobject]@{
        Folder = $folder; Locked = $null
        Sums = New-Object Collections.Generic.List[string]; Left = New-Object Collections.Generic.List[object]
    }
    $sums = $out.Sums; $left = $out.Left
    if ($Move.Password) { $out.Locked = New-LockedFolder $folder $Move.Password }
    try {
        $programs = [ordered]@{}
        $choices = @{ SignIns = $Move.SignIns; Password = $Move.Password; GitHub = $false }
        foreach ($item in $Move.Programs) {
            $signIns = @()
            foreach ($one in $Move.SignIns | Where-Object { $_.Program -eq $item.Id -and $item.Keep }) {
                $name = "signin/$($item.Id)-$($signIns.Count + 1).uosmove"
                Write-SignInFile $one.File $name $folder $sums
                $signIns += [ordered]@{ in = $name; profile = $one.Profile; folder = $one.Folder }
            }
            if ($item.Id -eq 'github-cli' -and $item.Keep -and $out.Locked -and $Move.GitHub -eq $true) {
                $token = Get-GitHubToken $item
                if ($token) {
                    Add-LockedFile $out.Locked ([ordered]@{ program = $item.Id; kind = 'token'; from = 'gh auth token'; to = $null }) $token $sums
                    [Array]::Clear($token, 0, $token.Length)
                    $choices.GitHub = $true
                } else { $left.Add((New-LeftOut 'GitHub CLI' 'did not hand over its sign-in')) }
            }
            foreach ($one in $Move.Passwords | Where-Object { $_.Program -eq $item.Id -and $item.Keep -and $out.Locked }) {
                $entry = [ordered]@{ program = $item.Id; folder = $one.Folder; kind = 'passwords'; from = $one.File; to = $null }
                try { Add-LockedFile $out.Locked $entry $one.File $sums } catch { throw 'The exported file with passwords could not be read. Close other programs and try again.' }
            }
            $expect, $why = Get-Expectation $item $choices
            $programs[$item.Id] = [ordered]@{
                id = $item.Id; name = $item.Name; version = $item.Version
                keep = $item.Keep; data = $item.Keep -and $item.Data; decided = $item.Decided
                way = $(if ($item.Way -eq 'none') { 'unknown' } else { $item.Way }); target = $item.Target
                offer = $(if ($item.Offer) { $item.Offer } else { $null })
                parts = @(); signin = $signIns; expect = $expect; why = $why
            }
        }
        $files = New-Object Collections.Generic.List[object]
        foreach ($one in $Checked.List) {
            if ($one.File) { $files.Add((Write-FileEntry $one $Move $out $Each)); continue }
            $entry = Write-ProgramPart $one $out $Each
            if ($entry) { $programs[$one.Program.Id].parts += $entry }
        }
        # They lie inside of other entries, or next to them. The longest path decides.
        foreach ($node in Get-TemporaryNode $Move.Files $Move.Temporary) {
            $node.Keep = $Move.Temporary.Keep
            $entry = Write-FileEntry ([pscustomobject]@{ File = $node; Copy = $false }) $Move $out $Each
            $entry.decided = $Move.Temporary.Decided; $entry.temporary = $true
            $files.Add($entry)
        }
        # Files that stay in their places are not copied here, so nobody else would name these.
        if (-not $Move.Trial) {
            $named = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
            foreach ($one in $left) { [void] $named.Add($one.From) }
            $all = @($Move.Files) + @(Get-TemporaryNode $Move.Files $Move.Temporary)
            $kept = @($all | Where-Object { (Get-Decision $_) -ne $false -and (Test-Inside $_.Path "$($Move.System)\") })
            foreach ($one in @(Get-SkippedItem $Move.Files $Move.System $Move.User) + @($kept | ForEach-Object { Get-SkippedPart $_ })) {
                if ($one -and $named.Add($one.From)) { $left.Add($one) }
            }
        }
        if ($out.Locked) { Close-LockedFolder $out.Locked $sums }
    } finally { if ($out.Locked) { $out.Locked.Key.Dispose() } }

    $serial = (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($Move.System.Substring(0, 2))'").VolumeSerialNumber
    # Their letters are the names that people know.
    $drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.VolumeSerialNumber } | ForEach-Object {
        [ordered]@{ drive = $_.DeviceID.Substring(0, 1).ToUpper(); serial = "$($_.VolumeSerialNumber)" }
    })
    $result = [ordered]@{
        version = 1; made = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); trial = [bool] $Move.Trial
        from = [ordered]@{ drive = $Move.System.Substring(0, 1).ToUpper(); serial = "$serial"; user = $Move.User; drives = $drives }
        files = $files.ToArray(); programs = @($programs.Values)
        left = @(foreach ($one in $left) {
            $lost = [ordered]@{ from = $one.From; why = $one.Why }
            if ($one.PSObject.Properties['To']) { $lost.program = $one.Program; $lost.to = $one.To }
            $lost
        })
    }
    $lines = $sums.ToArray()
    [Array]::Sort($lines, [Comparison[string]] { param($a, $b) [string]::CompareOrdinal($a.Substring(66), $b.Substring(66)) })
    $utf8 = New-Object Text.UTF8Encoding $false
    [IO.File]::WriteAllText("$folder\files.sha256", $(if ($lines.Count) { ($lines -join "`n") + "`n" } else { '' }), $utf8)
    # Written last: a folder without this file is not a finished package.
    [IO.File]::WriteAllText("$folder\move.json", (ConvertTo-Json $result -Depth 8), $utf8)
    return [pscustomobject]@{ Folder = $folder; Files = $lines.Count; Bytes = $need; Left = $left.ToArray() }
}
