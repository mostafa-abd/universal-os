# Looks at programs and folders of a made-up computer in the folder $Root, for tests/move-lists.test.js.
param([string] $Root)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tools = Join-Path $PSScriptRoot '..\..\migration\windows'
foreach ($part in 'Common', 'Programs', 'Move-Files', 'Move-Package') { . (Join-Path $tools "$part.ps1") }
# The scanner is a script that starts at once, so only one function of it is taken.
$scanner = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path "$tools\Get-MigrationPlan.ps1").ProviderPath, [ref] $null, [ref] $null)
. ([scriptblock]::Create($scanner.Find({ param($Part) $Part -is [Management.Automation.Language.FunctionDefinitionAst] -and $Part.Name -eq 'Get-SteamReport' }, $true).Extent.Text))

$me = "$Root\Users\Name"
$env:USERPROFILE = $me; $env:APPDATA = "$me\AppData\Roaming"; $env:LOCALAPPDATA = "$me\AppData\Local"; $env:ProgramData = "$Root\ProgramData"
$used = [IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name.Substring(0, 1) }
$gone = [char[]] (90..68) | Where-Object { "$_" -notin $used } | Select-Object -First 1
$result = [ordered]@{}

# Folders that a program names as its own, although other things lie there too.
$key = [pscustomobject]@{ Icon = '' }
$key | Add-Member ScriptMethod GetValue { param($Name) if ($Name -eq 'DisplayIcon') { $this.Icon } }
function Get-RegistryValue($Path, $Name) { if ($Name -eq 'Personal') { "$Root\Data\Mine" } }
$common = @(Get-CommonFolder)
$result.Folders = @(foreach ($name in 'Downloads', 'Downloads\Tool', 'AppData\Local', 'AppData\Local\Programs', 'AppData\Local\Programs\Tool', '..', '..\..\Data\Mine') {
    $key.Icon = "$([IO.Path]::GetFullPath("$me\$name"))\tool.exe,0"
    "$name $(if (Get-ProgramFolder $key $common) { 'own' } else { 'shared' })"
})

# Programs that do not say where they are: their picture, their uninstaller, and the installer of Windows.
$entry = [pscustomobject]@{ Values = @{} }
$entry | Add-Member ScriptMethod GetValue { param($Name) $this.Values[$Name] }
$result.Places = @(foreach ($values in @(
        @{ DisplayIcon = 'Q:\Apps\Pick\resources\app\static\pick.ico'; UninstallString = '"Q:\Apps\Pick\Uninstall Pick.exe" /allusers' },
        @{ DisplayIcon = 'Q:\Apps\cam\bin\64bit\cam64.exe,0'; UninstallString = 'Q:\Apps\cam\uninstall.exe' },
        @{ DisplayIcon = 'Q:\Apps\Maker\One\one.exe'; UninstallString = '"Q:\Apps\Maker\Remove\remove.exe" one' },
        @{ DisplayIcon = 'Q:\Package Cache\{1}\Setup.exe'; UninstallString = 'MsiExec.exe /X{1}' })) {
    $entry.Values = $values
    "$(Get-ProgramFolder $entry $common)"
})
$result.Packed = Get-PackedId '{1FC1A6C2-576E-489A-9B4A-92D21F542136}'
$result.Noted = Get-FolderOfFile @('02:\SOFTWARE\Tool\x', 'Q:\Apps\Tool\read.txt', 'Q:\Apps\Tool\bin\tool.exe', 'Q:\Apps\Tool\lib\a.dll', "$env:SystemRoot\System32\a.dll") $common
$result.Library = "$(Get-FolderOfFile @('Q:\Apps\Library\a.dll') $common)"

# A program and the games on a drive that was pulled out, but Windows still lists them.
function Find-RegistryKey { }
$known = [pscustomobject]@{ IsPart = $false; Rule = $null; Program = [pscustomobject]@{ Name = 'Old Game'; Version = '1'; Kind = 'desktop'; Folder = "${gone}:\Games\Old"; Publisher = '' } }
$result.Gone = @(Get-Bundle $known @()) | ForEach-Object { "$($_.Id) $($_.Folder)" }
function Get-RegistryValue { "${gone}:/Steam" }
$result.Games = (Get-SteamReport).games

# Several tools of one maker have one entry in the list, and an older version is no other tool.
function Get-ServicePath { }
function Get-KnownProgram {
    $rule = [pscustomobject]@{ id = 'jetbrains'; way = 'linux'; target = 'The same JetBrains tool' }
    foreach ($name in 'PyCharm 2023.3', 'PyCharm 2024.1', 'WebStorm 2024.1') {
        [pscustomobject]@{ IsPart = $false; Rule = $rule; Program = [pscustomobject]@{ Name = $name; Version = '1'; Kind = 'desktop'; Folder = $null; Publisher = 'JetBrains s.r.o.' } }
    }
}
$result.Tools = @(Get-MoveProgram $null | ForEach-Object { "$($_.Id): $($_.Name)" })

# Two names that differ only in capital letters, as Linux in Windows makes them. The list has one file twice
# here, because not every Windows allows such a folder.
[void] [IO.Directory]::CreateDirectory("$Root\Code")
[IO.File]::WriteAllText("$Root\Code\Read.txt", 'one')
$file = (Get-FileList "$Root\Code" $true).Files[0]
$sums = New-Object Collections.Generic.List[string]
$failed = Copy-Tree "$Root\Code" @($file, $file) "$Root\Package" 'code' $sums
$result.Twice = $sums.Count, $failed.Count, [IO.File]::Exists("$Root\Package\code\Read.txt")

# Files with names that Windows itself cannot open without help, chosen one by one.
$odd = "$Root\Odd\" + ('long ' * 40).Trim()
[void] [IO.Directory]::CreateDirectory("\\?\$odd")
$sums.Clear()
foreach ($name in 'end ', 'nul.txt', ('x' * 90)) {
    [IO.File]::WriteAllText("\\?\$odd\$name", 'odd')
    [void] (Copy-Tree "$odd\$name" (Get-FileList "$odd\$name" $true).Files "$Root\Package" 'odd' $sums)
}
$result.Odd = @($sums | ForEach-Object { $_.Substring(66) })

# A cache in a very full folder of another person, from which one file stays behind.
$app = "$Root\Users\Other\AppData\Roaming\App"
[void] [IO.Directory]::CreateDirectory("$app\Cache")
foreach ($name in @('Preferences', 'Cache\page') + 1..201) { [IO.File]::WriteAllText("$app\$name", 'x') }
$row = New-FileNode $app $true 'files' '~/App' $null
Open-FileNode $row @{} @()
Set-Decision $row.Children[0] $false
$choice = @(Get-FileChoice @($row) @{} @())
$result.Full = $choice.Count, @(Get-TemporaryNode $choice ([pscustomobject]@{ Nodes = @() })).Count

# A folder that cannot be opened, with a program in it. Without rights it looks like one that is gone.
$row = New-FileNode "$Root\Closed" $true 'files' '~/Closed' $null
$result.Closed = @(Get-FileChoice @($row) @{ "$Root\Closed\App" = 'App' } @() | ForEach-Object { $_.Name })

# A folder of the person that has the name of one of Windows.
$result.Named = @(foreach ($name in 'Boot', 'Recovery', 'Windows') {
    $item = [IO.Directory]::CreateDirectory("$Root\Top\$name")
    $seen = Test-WindowsOwn $item
    $item.Attributes = 'Directory, Hidden, System'
    "$name $seen $(Test-WindowsOwn $item)"
})

[Console]::Out.Write((ConvertTo-Json $result -Depth 4))
