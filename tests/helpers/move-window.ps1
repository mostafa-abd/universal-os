# Tries "Move to Universal OS" with a made-up computer. No window ever appears on the screen:
#   move-window.ps1 [-Pictures FOLDER]        draws every page and writes its texts
#   move-window.ps1 -Walk FOLDER              goes through all pages while sizes are still counted
#   move-window.ps1 -Pack FOLDER [-Disk]      packs two made-up files as a trial
#   move-window.ps1 -Fit FOLDER               looks at the space for the replacement, with files that have a size only
# The last three use the real window with its timer, but far outside of every screen.
param([string] $Pictures, [string] $Walk, [string] $Pack, [switch] $Disk, [string] $Fit)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\migration\windows\Move-Window.ps1') -NoShow
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false

# --- The made-up computer -------------------------------------------------------

$Room = @{ Free = 212GB; PageFiles = 0L; E = 0L }
function Get-FreeSpace([string] $Path) { if ($Path -like 'F:*') { 28GB } elseif ($Path -like 'E:*' -and $Room.E) { $Room.E } else { $Room.Free } }
function Get-PageFileBytes { $Room.PageFiles }
function Open-Program { throw 'Nothing is opened here.' }
function Open-Place { throw 'Nothing is opened here.' }
function Get-Target {
    [pscustomobject]@{ Path = 'C:\'; Free = 21GB; Windows = $true }
    [pscustomobject]@{ Path = 'E:\'; Free = 212GB; Windows = $false }
}
function Find-SignInFile([string] $Id, $Profile) {
    if ($Id -eq 'chrome' -and $Profile.Name -eq 'Work') { [pscustomobject]@{ Name = 'chrome - Work.uosmove'; FullName = 'C:\Users\Sam\Downloads\chrome - Work.uosmove'; LastWriteTime = [datetime] '2026-01-01T10:32:00' } }
}
function New-Profile([string] $Folder, [string] $Name) { [pscustomobject]@{ Folder = $Folder; Name = $Name } }
$word = ConvertTo-SecureString 'four words are enough' -AsPlainText -Force
$me = 'C:\Users\Sam'
function New-Made([string] $Path, [string] $Kind, [string] $To, [double] $Bytes, $Parent, [bool] $Folder = $true) {
    $node = New-FileNode $Path $Folder $Kind $To $Parent
    $node.Bytes = [long] $Bytes; $node.Count = 1
    if ($Folder) { $node.Children = @() }
    return $node
}
$documents = New-Made "$me\Documents" 'files' '~/Documents' 3.4GB
$documents.Children = @(
    (New-Made "$me\Documents\School" 'files' '~/Documents/School' 1.1GB $documents),
    (New-Made "$me\Documents\Old invoices" 'files' '~/Documents/Old invoices' 640MB $documents),
    (New-Made "$me\Documents\Recipes.docx" 'files' '~/Documents/Recipes.docx' 2MB $documents $false)
)
$rows = @(
    (New-Made "$me\Desktop" 'files' '~/Desktop' 820MB), $documents, (New-Made "$me\Downloads" 'files' '~/Downloads' 12.6GB),
    (New-Made "$me\Pictures" 'files' '~/Pictures' 41.2GB), (New-Made 'C:\Family trip.mp4' 'files' '~/From Windows/Drive C/Family trip.mp4' 2.3GB $null $false),
    (New-Made 'C:\Old laptop' 'files' '~/From Windows/Drive C/Old laptop' -1), (New-Made 'E:\Series' 'files' '~/From Windows/Drive E/Series' 88GB),
    (New-Made "$me\AppData\Roaming\Code" 'settings' '~/From Windows/Drive C/Users/Sam/AppData/Roaming/Code' 4GB),
    (New-Made "$me\AppData\Local\Old Game" 'settings' '~/From Windows/Drive C/Users/Sam/AppData/Local/Old Game' 3GB),
    (New-Made "$me\AppData\Local\Microsoft\Office" 'settings' '~/From Windows/Drive C/Users/Sam/AppData/Local/Microsoft/Office' 2GB),
    (New-Made 'E:\My music' 'files' '~/Music' 7GB)
)
Set-Decision $rows[0] $true; Set-Decision $documents $true; Set-Decision $documents.Children[1] $false
Set-Decision $rows[2] $false; Set-Decision $rows[3] $true
$State.Open[$documents.Path] = $true
foreach ($name in 'none', 'refused', 'owned') { $State.Open["section:$name"] = $true }

function New-Size([string] $Path, [long] $Bytes, [bool] $Locked, [bool] $Piece) {
    [pscustomobject]@{ Kind = 'data'; Stays = $false; Path = $Path; Bytes = $Bytes; Locked = $Locked; Piece = $Piece; Again = $Piece }
}
$map = Read-ProgramMap $MapFile
$programs = @(foreach ($id in 'edge', 'chrome', 'telegram', 'vscode', 'github-cli', 'vlc', 'winrar', 'qqplayer', 'netmod', 'onedrive', 'office') {
    $rule = $map.programs | Where-Object { $_.id -eq $id }
    $data = @([pscustomobject]@{ Path = "$me\AppData\Roaming\$id"; To = "~/$id" })
    [pscustomobject]@{
        Id = $id; Name = $rule.name; Version = '1'; Way = $rule.way; Target = "$($rule.target)"
        SignIn = $(if ($rule.PSObject.Properties['signIn']) { $rule.signIn } else { 'unknown' })
        SignInNote = Get-RuleText $rule 'signInNote'; Offer = Get-RuleText $rule 'offer'; Reason = Get-RuleText $rule 'reason'
        Evidence = $rule.evidence; Doubt = [bool] (Get-RuleText $rule 'doubt'); Store = $false; Out = @()
        Profiles = @(if ($id -eq 'edge') { New-Profile 'Default' 'Default' } elseif ($id -eq 'chrome') { New-Profile 'Default' 'Home'; New-Profile 'Profile 1' 'Work' })
        Bundle = [pscustomobject]@{ Data = $data; Folder = $null; InstallFolder = $null; Registry = @() }; Copied = $id -ne 'office'; Folders = @(); Keep = $id -ne 'office'; Data = $true; Decided = $true
        Sizes = @(New-Size "$me\AppData\Roaming\$id" $(if ($id -eq 'telegram') { 980MB } else { 12MB }) ($id -eq 'telegram'))
    }
})
# A program on another built-in drive.
($programs | Where-Object { $_.Id -eq 'qqplayer' }).Sizes += [pscustomobject]@{ Kind = 'program'; Stays = $true; Path = 'E:\Players'; Bytes = [long] 6.2GB; Locked = $false; Piece = $false; Again = $false }
$rows[7].Owners = @($programs | Where-Object { $_.Id -eq 'vscode' })
$rows[9].Owners = @($programs | Where-Object { $_.Id -eq 'office' })
$temporary = [pscustomobject]@{ Keep = $false; Decided = $false; Nodes = @(New-Made "$me\AppData\Local\Temp" 'temporary' '~/From Windows/Drive C/Users/Sam/AppData/Local/Temp' 5.2GB) }
$State.Found = @{ Programs = $programs; Owned = @{}; System = 'C:'; User = $me; Personal = @('\\server\Sam'); Internal = @('E:', 'F:'); Files = $rows; Temporary = $temporary }
$code = $programs | Where-Object { $_.Id -eq 'vscode' }
$code.Sizes += New-Size "$me\.vscode\extensions" 2.6GB $false $true
$code.Out = @("$me\.vscode\extensions")
$saved = @([pscustomobject]@{ Program = 'edge'; Folder = 'Default'; Profile = 'Default'; File = "$me\Downloads\edge.uosmove" })
$exported = @([pscustomobject]@{ Program = 'chrome'; Folder = 'Default'; File = "$me\Downloads\Chrome Passwords.csv" })

# --- The pages --------------------------------------------------------------------

function Get-Words($Element) {
    if ($Element -is [Windows.Controls.TextBlock]) {
        if ($Element.Visibility -eq 'Visible') { (New-Object Windows.Documents.TextRange $Element.ContentStart, $Element.ContentEnd).Text }
        return
    }
    if ($Element -is [Windows.Controls.ContentControl] -and $Element.Content -is [string]) { $Element.Content; return }
    foreach ($child in [Windows.LogicalTreeHelper]::GetChildren($Element)) { if ($child -is [Windows.DependencyObject]) { Get-Words $child } }
}

function Save-Picture([string] $Name, [int] $Height) {
    $Root.Measure((New-Object Windows.Size 1000, $Height))
    $Root.Arrange((New-Object Windows.Rect 0, 0, 1000, $Height))
    $Root.UpdateLayout()
    $picture = New-Object Windows.Media.Imaging.RenderTargetBitmap 1000, $Height, 96, 96, ([Windows.Media.PixelFormats]::Pbgra32)
    $picture.Render($Root)
    $file = New-Object Windows.Media.Imaging.PngBitmapEncoder
    $file.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($picture))
    $stream = [IO.File]::Create((Join-Path $Pictures "$Name.png"))
    try { $file.Save($stream) } finally { $stream.Dispose() }
}

# Every button of the page with one of these texts, in the language of the window.
function Find-Button([string[]] $Text, $In = $Body) {
    $wanted = @($Text | ForEach-Object { T $_ })
    foreach ($child in [Windows.LogicalTreeHelper]::GetChildren($In)) {
        if ($child -is [Windows.Controls.Button]) { if ($child.Content -in $wanted) { $child } }
        elseif ($child -is [Windows.DependencyObject]) { Find-Button $Text $child }
    }
}

# Fills in the password twice, as a person does: once while it is shown, and once behind dots.
function Set-Boxes([string] $First, [string] $Second) {
    $use = Find-Button 'Use this password'
    $letters, $eye = $use.Tag[0].Parent.Children[1, 2]
    $use.Tag[0].Password = 'x'; Push-Button $eye
    if (-not $letters.IsVisible -or $letters.Text -cne 'x' -or $use.Tag[0].IsVisible) { throw 'The password is not shown.' }
    $letters.Text = $First; Push-Button $eye
    if ($letters.Text -or $letters.IsVisible -or $use.Tag[0].Password -cne $First) { throw 'The password was not hidden again.' }
    $use.Tag[1].Password = $Second
    Push-Button $use
}

function Push-Button($Button) {
    if (-not $Button.IsEnabled) { throw "The button cannot be used: $($Button.Content)" }
    $Button.RaiseEvent((New-Object Windows.RoutedEventArgs ([Windows.Controls.Button]::ClickEvent)))
}

# Lets the window do everything that waits, also what its timer wants.
function Invoke-Waiting([int] $Milliseconds = 0) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $Window.Dispatcher.Invoke([Action] { }, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
        if ($Milliseconds) { Start-Sleep -Milliseconds 20 }
    } while ($watch.ElapsedMilliseconds -lt $Milliseconds)
}

function Wait-For([scriptblock] $What) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $What)) {
        if ($watch.Elapsed.TotalSeconds -gt 60) { throw "This took too long: $What" }
        Invoke-Waiting 100
    }
}

# A message goes into a list here. Like a real box, it lets the window go on while it is open.
$Boxes = New-Object Collections.Generic.List[string]
function Show-Box([string] $Text) { $Boxes.Add($Text); Invoke-Waiting 700 }

function Open-Hidden {
    $Window.WindowStartupLocation = 'Manual'
    $Window.Left = -32000; $Window.Top = -32000
    $Window.ShowActivated = $false; $Window.ShowInTaskbar = $false
    $Window.Show()
    $Timer.Start()
}

function Close-Hidden {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $Timer.Stop()
    Stop-Work
    $Window.Close()
    return $watch.ElapsedMilliseconds
}

New-MoveWindow
if ($Walk) {
    $LogFile = "$Walk\log.txt"
    # Programs that nobody knows, and nothing counted yet, as on a real computer.
    foreach ($id in 'app-1', 'app-2') {
        $new = $programs[0].PSObject.Copy()
        $new.Id = $id; $new.Name = $id; $new.Way = 'unknown'; $new.Target = $null; $new.SignIn = $null; $new.SignInNote = ''
        $new.Bundle = [pscustomobject]@{ Data = @(); Folder = $null; InstallFolder = $null; Registry = @() }; $new.Copied = $id -eq 'app-1'
        $State.Found.Programs += $new
    }
    $sizes = @{}
    function Reset-Size {
        foreach ($item in $State.Found.Programs) { $item.Sizes = $null }
        foreach ($node in $State.Found.Files) { $node.Bytes = -1L }
    }
    # Counts slowly, so that every page is looked at while it goes on.
    function Start-Counting {
        Start-Work '$(foreach ($one in $Found.Programs + $Found.Files) {
            if ($Shared.Stop) { return }
            Start-Sleep -Milliseconds 1200
            if ($one.PSObject.Properties["Bundle"]) { $one.Sizes = $Sizes[$one.Id] } else { $one.Bytes = 5MB }
        })' @{ Found = $State.Found; Sizes = $sizes }
    }
    foreach ($item in $State.Found.Programs) { $sizes[$item.Id] = $item.Sizes }
    $told = New-Object Collections.Generic.List[string]
    # What a person can press on these two pages. "Copy" is left alone, because the clipboard belongs to the user.
    function Push-Rest {
        if ($State.Page -eq 'Sign-ins') {
            if (-not $State.Password) {
                Set-Boxes 'short' 'short'; $told.Add($Live.Told.Text)
                Set-Boxes 'four words are enough' 'four words are not'; $told.Add($Live.Told.Text)
                Set-Boxes 'four words are enough' 'four words are enough'
            }
            foreach ($again in 1, 2) { foreach ($at in 0, 1) { Push-Button @(Find-Button 'Show the steps', 'Hide the steps')[$at] } }
            foreach ($answer in 'No', 'Yes') { Push-Button (Find-Button $answer) }
            $State.SignIns = $saved; $State.Passwords = $exported
            Show-Page
            while ($one = Find-Button 'Remove the selection' | Select-Object -First 1) { Push-Button $one }
            if ($State.SignIns.Count + $State.Passwords.Count) { throw 'A selection is still there.' }
        }
        if ($State.Page -eq 'Summary') {
            foreach ($text in 'Leave out', 'Include') { foreach ($at in 0..5) { $all = @(Find-Button $text); if ($at -lt $all.Count) { Push-Button $all[$at] } } }
            Push-Button (Find-Button 'Choose a password', 'Continue without these files' | Select-Object -Last 1)
        }
    }
    $been = New-Object Collections.Generic.List[string]
    $still = 0; $locks = ''
    try {
        # First while the programs are still looked for: only the language can be changed.
        $found = $State.Found
        $State.Found = $null
        Show-Page
        Open-Hidden
        foreach ($again in 1, 2) { Push-Button $Language; Invoke-Waiting 350 }
        $early = $Next.IsEnabled
        $State.Found = $found

        foreach ($tongue in 'en', 'ar') {
            $State.Language = $tongue
            foreach ($wait in 350, 0) {
                $State.Page = 'Welcome'; $State.NoLock = $false
                Reset-Size
                Start-Counting
                Show-Page
                foreach ($button in @($Next) * 4 + @($Back) * 4 + @($Next) * 4) {
                    Push-Button $button
                    Invoke-Waiting $wait
                    if (@($State.Found.Programs | Where-Object { $null -eq $_.Sizes }).Count) { $still++ }
                    $been.Add("$tongue $($State.Page)")
                    foreach ($view in @($Views.Values)) {
                        # Every answer of every row, and back again.
                        if ($view.ContainsKey('Item')) { foreach ($answer in $view.Keep, $view.Data) { Push-Button $answer.Children[1]; Push-Button $answer.Children[0] } }
                        elseif ($view.Answer) { Push-Button $view.Answer.Children[1]; Push-Button $view.Answer.Children[1] }
                    }
                    if ($State.Page -eq 'Programs') { $rows = $Views.Count }
                    if ($wait -and $State.Page -eq 'Sign-ins') { Push-Rest }
                    if ($wait -and $State.Page -eq 'Summary') {
                        # Then once more without the password, which has to be decided about.
                        Reset-Password; Update-Need
                        $locks += "$($Next.IsEnabled) "
                        Push-Rest
                        $locks += "$($Next.IsEnabled) "
                    }
                }
                foreach ($again in 1, 2) { Push-Button $Language; Invoke-Waiting $wait }
            }
        }
        $State.NoLock = $true; Update-Need
        $calm = $Boxes.Count
        # Now something goes wrong in the timer and in a button, again and again.
        $real = ${function:Update-Window}
        function Update-Window { throw 'C:\Users\Sam\secret.txt' }
        Invoke-Waiting 700
        function Update-Window { }
        $loud = $Boxes.Count
        function Step-Next { $empty = @{}; $empty.Nothing }
        try { Push-Button $Next } catch { Show-Problem $_.Exception }
        # And in the work next to the window. The start page says so, and offers to try again.
        ${function:Update-Window} = $real
        $State.Page = 'Welcome'; $State.Found = $null; $State.Failed = $false
        $before = $Boxes.Count
        Start-Work '$(function Read-Secret { throw "C:\Users\Sam\secret.txt" }; Read-Secret)' @{}
        Wait-For { $State.Failed }
        $failed = @{ Text = @(Get-Words $Root); Next = $Next.Content; Usable = $Next.IsEnabled; Boxes = $Boxes.Count - $before }
        [Console]::Out.Write((ConvertTo-Json @{
            Failed = $failed; Early = $early; Steps = $been; Still = $still; Rows = $rows; Told = $told; Locks = $locks; Calm = $calm; Loud = $loud; Boxes = $Boxes
            Log = [IO.File]::ReadAllText($LogFile)
        }))
    } finally { $closed = Close-Hidden }
    if ($closed -gt 3000) { throw "Closing took $closed ms." }
    return
}
if ($Pack) {
    foreach ($name in 'one', 'two') {
        [void] [IO.Directory]::CreateDirectory("$Pack\$name")
        [IO.File]::WriteAllText("$Pack\$name\file.txt", "This is $name.")
    }
    $State.Found = @{
        Programs = @($programs | Where-Object { $_.Id -in 'edge', 'chrome' }); Owned = @{}; System = $Pack.Substring(0, 2); User = $me; Personal = @(); Internal = @('E:', 'F:'); Temporary = [pscustomobject]@{ Keep = $false; Decided = $false; Nodes = @() }
        Files = @('one', 'two' | ForEach-Object { New-FileNode "$Pack\$_" $true 'files' "~/$_" $null })
    }
    $State.Open.Clear()
    foreach ($item in $State.Found.Programs) { $item.Bundle.Data = @() }
    Set-Item function:Find-SignInFile { param($Id) if ($Id -eq 'edge') { Get-Item -LiteralPath "$Pack\edge.uosmove" } }
    $State.Language = 'en'; $State.Target = "$Pack\target"; $State.Trial = $true; $State.Disk = [bool] $Disk
    [void] [IO.Directory]::CreateDirectory($State.Target)
    try {
        Start-Counting
        Show-Page
        Open-Hidden
        Push-Button $Next
        Wait-For { $State.Found.Files[1].Bytes -gt 0 }
        $rows = $Views["$Pack\one"], $Views["$Pack\two"]
        Push-Button $rows[0].Answer.Children[0]
        Push-Button $rows[1].Answer.Children[1]
        Push-Button $rows[1].Arrow
        $seen = @($rows[0].Under.Text, $rows[1].Under.Text, $rows[1].Inside.Children.Count)
        # A folder that nobody can open is not called empty.
        foreach ($name in 'empty', 'gone') {
            if ($name -eq 'empty') { [void] [IO.Directory]::CreateDirectory("$Pack\$name") }
            [void] (New-NodeRow (New-FileNode "$Pack\$name" $true 'files' "~/$name" $null) 0)
            Push-Button $Views["$Pack\$name"].Arrow
            $seen += @(Get-Words $Views["$Pack\$name"].Inside)
            $Views.Remove("$Pack\$name")
        }
        foreach ($page in 'Programs', 'Sign-ins', 'Summary') {
            Push-Button $Next
            if ($State.Page -ne $page) { throw "The page is $($State.Page) and not $page." }
            if ($page -ne 'Sign-ins') { continue }
            # The wrong password first. The file is refused, and a new password forgets the old one.
            foreach ($try in 'four words are wrong', 'four words are enough') {
                Set-Boxes $try $try
                Push-Button (Find-Button 'Use this file')
                Wait-For { -not $Check }
                if ($State.SignIns.Count) { break }
                Push-Button (Find-Button 'Change the password')
            }
            # A file of another browser, one of another profile, and one that is something else.
            $other = $State.Found.Programs | Where-Object { $_.Id -eq 'chrome' }
            Start-Check $other $other.Profiles[1] "$Pack\edge.uosmove"
            Wait-For { -not $Check }
            Start-Check $other $other.Profiles[0] "$Pack\chrome.uosmove"
            Wait-For { -not $Check }
            Start-Check $other $other.Profiles[1] "$Pack\one\file.txt"
            Set-PasswordFile $other $other.Profiles[1] "$Pack\one\file.txt"
            Set-PasswordFile $other $other.Profiles[1] "$Pack\passwords.csv"
            Set-PasswordFile $other $other.Profiles[0] "$Pack\passwords.csv"
            $told = @($Boxes); $Boxes.Clear()
            Start-Check $other $other.Profiles[1] "$Pack\chrome.uosmove"
        }
        # The package waits for the file whose password is still being tried.
        $early = $Next.IsEnabled
        Wait-For { -not $Check }
        Push-Button $Next
        Wait-For { $State.Page -eq 'End' }
        $words = @(Get-Words $Body)
        # The passwords of a browser that stays behind are not in the package, so nobody offers to delete them.
        $other.Keep = $false; Show-Page
        $told += [bool] (Find-Button 'Delete these files permanently')
        $other.Keep = $true; Show-Page
        if ($State.Passwords.Count) { Push-Button (Find-Button 'Delete these files permanently') }
        $first = @{ Told = $told; Early = $early; Offered = $words -contains 'Delete the exported passwords'; Gone = -not (Test-Path "$Pack\passwords.csv"); After = @(Get-Words $Body); Seen = $seen; Error = $State.Error; Folder = $State.Done.Folder; Files = $State.Done.Files }
        # A second package in the same place is refused, and Back leads to the choices again.
        if (-not $Disk) {
            $State.Page = 'Summary'; Show-Page
            Push-Button $Next
            Wait-For { $State.Page -eq 'End' }
            $first.Again = $State.Error
            Push-Button $Back
            $first.Page = $State.Page
        }
        $first.Boxes = $Boxes
        [Console]::Out.Write((ConvertTo-Json $first))
    } finally { [void] (Close-Hidden) }
    return
}
if ($Fit) {
    # The timer and the counting next to the window are the real ones here.
    $State.Found = @{
        Programs = @($programs | Where-Object { $_.Id -eq 'edge' }); Owned = @{}; System = $Fit.Substring(0, 2); User = $me; Personal = @(); Internal = @('E:', 'F:'); Temporary = [pscustomobject]@{ Keep = $false; Decided = $false; Nodes = @(New-FileNode "$Fit\Temp" $true 'temporary' '~/Temp' $null) }
        Files = @('Videos', 'Old', 'Small' | ForEach-Object { New-FileNode "$Fit\$_" $true 'files' "~/$_" $null })
    }
    foreach ($item in $State.Found.Programs) { $item.Bundle.Data = @(); $item.Sizes = $null }
    $State.Open.Clear()
    $State.Language = 'en'; $State.Page = 'Summary'; $State.Target = 'Z:\'; $State.NoLock = $true
    # 16 GB and nothing more can be made available.
    $Room.PageFiles = 8 * $Giga; $Room.Free = 10 * $Giga + 3MB
    $seen = [ordered]@{}
    $opened = New-Object Collections.Generic.List[string]
    $works = @('none', 'cleanmgr.exe', 'ms-settings:storagesense')
    function Open-Program([string] $Name) { $opened.Add($Name); if ($Name -ne $works[0]) { throw 'C:\Users\Sam\secret.txt' } }
    function Get-Fits { $Live.Fit.Need.Text, $Live.Fit.Free.Text, $Live.Fit.State.Text, "$($Live.Fit.Help.Visibility)", $Next.IsEnabled }
    # What Windows does when the person comes back. The window itself never comes to the front here.
    function Use-OtherWindow([scriptblock] $What) {
        foreach ($name in 'OnDeactivated', 'OnActivated') {
            [void] [Windows.Window].GetMethod($name, [Reflection.BindingFlags] 'NonPublic, Instance').Invoke($Window, @([EventArgs]::Empty))
            if ($name -eq 'OnDeactivated') { & $What }
        }
    }
    try {
        Show-Page
        $seen.Early = Get-Fits
        Start-Counting
        Open-Hidden
        Wait-For { $Live.Fit.State.Text -eq 'Missing: 3 GB' -and $Live.Fit.Need.Text -eq 'Required: 19 GB' }
        $seen.Red = Get-Fits
        $seen.Words = @(Get-Words $Body)
        foreach ($again in 1..3) {
            Push-Button (Find-Button 'Open the storage page of Windows')
            $works = @($works | Select-Object -Skip 1)
        }
        $seen.Opened = $opened; $seen.Boxes = @($Boxes)
        $list = { @(Find-Button $args[0] $Live.Fit.List)[0] }
        Push-Button (& $list 'Leave behind')
        $seen.Left = Get-Fits
        Push-Button (& $list 'Keep')
        $seen.Kept = Get-Fits
        # The package takes room too when it is written to this drive.
        $State.Target = $Fit; Update-Need
        $seen.Here = Get-Fits
        $State.Target = 'Z:\'
        Push-Button $Language
        $seen.Arabic = @(Get-Words $Body)
        Push-Button $Language
        # A trial replaces nothing.
        $State.Trial = $true; Show-Page
        $seen.Trial = [bool] $Live.Fit
        $State.Trial = $false; Show-Page
        # Something is deleted in another window: only the largest folders are counted by themselves.
        Use-OtherWindow { [IO.File]::Delete("$Fit\Small\s.bin"); [IO.Directory]::Delete("$Fit\Temp", $true) }
        $small = $State.Found.Files[2]; $temporary = $State.Found.Temporary.Nodes[0]
        Wait-For { -not $temporary.Bytes -and $Live.Fit.Count.IsEnabled }
        $seen.Returned = $small.Bytes, $temporary.Bytes
        Push-Button (Find-Button 'Calculate again')
        $seen.Counting = $Live.Fit.Count.IsEnabled
        Wait-For { $Live.Fit.Count.IsEnabled }
        $seen.Counted = $small.Bytes, $Live.Fit.Count.IsEnabled
        Use-OtherWindow { [IO.File]::Delete("$Fit\Videos\film.bin") }
        Wait-For { $Live.Fit.State.Text -eq 'There is enough space.' }
        $seen.Green = Get-Fits
        # The last page, before and after there is enough space.
        $State.Done = [pscustomobject]@{ Folder = 'E:\Universal OS Move'; Files = 3; Bytes = 1GB; Left = @() }
        $State.Page = 'End'; Show-Page
        $seen.End = @(Get-Words $Body)
        $Room.Free = 5 * $Giga
        Wait-For { -not $Live.Fits }
        $seen.EndRed = @(Get-Words $Body)
        Push-Button $Language
        $seen.EndArabic = @(Get-Words $Body)
        Push-Button $Language
        Use-OtherWindow { $Room.Free = 11 * $Giga }
        Wait-For { $Live.Fits }
        $seen.EndGreen = @(Get-Words $Body)
        $seen.Last = @($Boxes).Count
        [Console]::Out.Write((ConvertTo-Json $seen))
    } finally { [void] (Close-Hidden) }
    return
}
$Window.Content = $null  # so that it can be drawn without a window
$left = @((New-LeftOut "$me\Documents\Budget.xlsx" 'stored online only'), (New-LeftOut "$me\AppData\Roaming\Telegram Desktop\tdata" 'gives access to an account'))
$left += @(1..5000 | ForEach-Object { New-LeftOut "$me\Documents\$_.txt" 'in use by another program' })
$done = [pscustomobject]@{ Folder = 'E:\Universal OS Move'; Files = 18204; Bytes = 1.4GB; Left = $left }
$pagesToShow = @(
    @('1-welcome', 'Welcome', 560), @('2-files', 'Files', 1800), @('3-programs', 'Programs', 1420), @('4-password', 'Sign-ins', 520), @('4-sign-ins', 'Sign-ins', 1500),
    @('5-summary', 'Summary', 1900), @('5-space', 'Summary', 1500), @('5-trial', 'Summary', 860), @('6-packing', 'Writing', 460), @('7-end', 'End', 1150), @('7-space', 'End', 1150), @('8-problem', 'End', 520)
)
$all = [ordered]@{}
foreach ($words in 'en', 'ar') {
    $State.Language = $words
    foreach ($one in $pagesToShow) {
        $State.Page = $one[1]
        $isOpen = $one[0] -notin '4-password', '5-trial'
        $State.Password = $(if ($isOpen) { $word } else { $null }); $State.GitHub = $(if ($isOpen) { $true })
        $State.SignIns = @(if ($isOpen) { $saved }); $State.Passwords = @(if ($isOpen) { $exported })
        $State.Open['passwords:chrome'] = $true
        $State.Done = $done
        $State.Trial = $one[0] -eq '5-trial'
        $Room.E = $(if ($one[0] -like '*-space') { 212GB } else { 0L })
        $Room.Free = $(if ($one[0] -like '*-space') { 17GB } else { 212GB })
        # One folder is still being counted on the first summary only.
        $rows[5].Bytes = $(if ($one[0] -like '*-space' -or $one[1] -eq 'End') { 3GB } else { -1L })
        $State.Running = $one[0] -eq '8-problem'
        $State.Error = $(if ($one[0] -eq '8-problem') { 'Close these programs first: Telegram Desktop, Visual Studio Code' } else { $null })
        $script:Shared = @{ Now = "$me\Pictures\2025\beach.jpg"; Done = 0.6GB; Total = 1.4GB; Stop = $false; Busy = $false; Counted = $true; Near = $true; Step = 0; Urgent = New-Object Collections.Queue }
        Show-Page
        $all["$($one[0])-$words"] = @(Get-Words $Root)
        if ($Pictures) { Save-Picture "$($one[0])-$words" $one[2] }
    }
}
[Console]::Out.Write((ConvertTo-Json $all -Depth 4))
