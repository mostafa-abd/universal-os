<#
.SYNOPSIS
"Move to Universal OS": one window to choose what comes along, and to pack it.

.DESCRIPTION
Started by "Move to Universal OS.cmd". It changes nothing in Windows, uses no network and writes only
the package, to the place that was chosen. The one thing it can delete is a file with exported passwords,
after the person pressed the button for it. After a problem it adds a line to a log in the folder for
temporary files. No name of a file is in that log.
#>

#Requires -Version 5.1

# -NoShow only loads the functions, for the tests.
param([switch] $NoShow)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms

$Modules = 'Common', 'Programs', 'Move-Files', 'Lock', 'Move-Package', 'Move-Space', 'Move-Work'
foreach ($part in $Modules) { . (Join-Path $PSScriptRoot "$part.ps1") }
$MapFile = Join-Path $PSScriptRoot '..\app-map.json'
$Extension = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\extension'))
$Pages = 'Welcome', 'Files', 'Programs', 'Sign-ins', 'Summary'

$Arabic = @{}
$texts = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ar.json')) | ConvertFrom-Json
foreach ($one in $texts.PSObject.Properties) { $Arabic[$one.Name] = $one.Value }

# What the person did so far. Everything the pages show comes from here.
$State = @{
    Language = $(if ((Get-UICulture).Name -like 'ar*') { 'ar' } else { 'en' })
    Page = 'Welcome'; Found = $null; Open = @{}
    # Files of the extension and exported passwords, each with Program, Folder and File. GitHub: $null is no answer yet.
    SignIns = @(); Passwords = @(); Password = $null; GitHub = $null; NoLock = $false; Deleted = 0
    # Adjusted: something was chosen in the list of the largest folders, which stays open then.
    Adjusted = $false
    Trial = $false; Disk = $true; Target = $null; Error = $null; Done = $null; Running = $false; Failed = $false; Shown = ''
}
$Views = @{}     # path of a row -> the parts of it that change
# Other parts that change. Every name is here from the start, because a missing one is an error.
$Live = @{
    Fit = $null; Fits = $null; Listed = ''
    Need = $null; Free = $null; Space = $null; Told = $null; Counted = -1; Bar = $null; Now = $null; HowFar = $null; Temporary = $null
    Groups = $null; Sorted = $null; Stamp = $null; Worked = $null
}
$Choice = @()    # the files as the summary showed them
$Between = @()   # folders of programs that stand between them
$Away = $false   # the person looks at another window
$Timer = $null
$Telling = $false
$LogFile = Join-Path ([IO.Path]::GetTempPath()) 'Move to Universal OS.log'
$Shared = $null  # what the work next to the window and the window tell each other
$Work = $null
$Check = $null   # a file of the extension whose password is being tried
$Window = $null

# --- Words ----------------------------------------------------------------------

# A text in the language of the window. {0} in it is replaced by what follows.
function T([string] $Text) {
    $words = $(if ($State.Language -eq 'ar' -and $Arabic[$Text]) { $Arabic[$Text] } else { $Text })
    for ($i = 0; $i -lt $args.Count; $i++) { $words = $words.Replace("{$i}", "$($args[$i])") }
    return $words
}

# Paths and names stay from left to right inside an Arabic sentence, and the sentence goes on after
# them from right to left. A name in Arabic letters needs no help.
function Get-Fixed([string] $Text) {
    if ($State.Language -ne 'ar' -or $Text -match '[\u0600-\u06FF]') { return $Text }
    return -join [char[]] (@(0x200E) + $Text.ToCharArray() + @(0x200E, 0x200F))
}

function Get-SizeText([double] $Bytes) {
    if ($Bytes -lt 0) { return T 'size is being calculated' }
    if ($Bytes -gt 0 -and $Bytes -lt 1MB) { return T 'less than 1 MB' }
    $number, $unit = (Format-Size $Bytes) -split ' '
    return "$number $(T $unit)"
}

# Texts of the other files, some with a name or a size in them. Nothing, when it is not one of them.
function Get-KnownText([string] $Text) {
    if ($Arabic.ContainsKey($Text)) { return T $Text }
    foreach ($known in $Arabic.Keys) {
        if ($known -notlike '*{0}*' -or $known.StartsWith('{')) { continue }
        $found = [regex]::Match($Text, '^' + ([regex]::Escape($known) -replace '\\\{\d}', '(.+)') + '$')
        if (-not $found.Success) { continue }
        $words = T $known
        for ($i = 1; $i -lt $found.Groups.Count; $i++) {
            $value = $found.Groups[$i].Value
            if ($value -match '^([\d.,]+) (GB|MB)$') { $value = "$($Matches[1]) $(T $Matches[2])" } else { $value = Get-Fixed $value }
            $words = $words.Replace("{$($i - 1)}", $value)
        }
        return $words
    }
}

# --- Parts of the window --------------------------------------------------------

$Look = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Width="1000" Height="720" MinWidth="720" MinHeight="520" WindowStartupLocation="CenterScreen">
  <Grid x:Name="Root" Background="#F4F5F8" TextElement.Foreground="#1B1D22" TextElement.FontFamily="Segoe UI" TextElement.FontSize="14" UseLayoutRounding="True">
    <Grid.Resources>
      <Style x:Key="Base" TargetType="Button">
        <Setter Property="Background" Value="White"/><Setter Property="Foreground" Value="#1B1D22"/>
        <Setter Property="BorderBrush" Value="#C3C8D2"/><Setter Property="Padding" Value="16,7"/>
        <Setter Property="Cursor" Value="Hand"/><Setter Property="FontSize" Value="14"/>
        <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
          <Border x:Name="Edge" CornerRadius="7" BorderThickness="1" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Edge" Property="Opacity" Value="0.85"/></Trigger>
            <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Edge" Property="BorderBrush" Value="#1B1D22"/><Setter TargetName="Edge" Property="BorderThickness" Value="2"/></Trigger>
            <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Edge" Property="Opacity" Value="0.4"/></Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate></Setter.Value></Setter>
      </Style>
      <Style x:Key="Main" TargetType="Button" BasedOn="{StaticResource Base}">
        <Setter Property="Background" Value="#2457D6"/><Setter Property="Foreground" Value="White"/>
        <Setter Property="BorderBrush" Value="#2457D6"/><Setter Property="FontWeight" Value="SemiBold"/>
      </Style>
      <Style x:Key="Pill" TargetType="Button" BasedOn="{StaticResource Base}"><Setter Property="Padding" Value="11,3"/><Setter Property="FontSize" Value="13"/></Style>
      <Style x:Key="PillYes" TargetType="Button" BasedOn="{StaticResource Pill}">
        <Setter Property="Background" Value="#1E7B45"/><Setter Property="Foreground" Value="White"/><Setter Property="BorderBrush" Value="#1E7B45"/>
      </Style>
      <Style x:Key="PillNo" TargetType="Button" BasedOn="{StaticResource Pill}">
        <Setter Property="Background" Value="#B3261E"/><Setter Property="Foreground" Value="White"/><Setter Property="BorderBrush" Value="#B3261E"/>
      </Style>
      <Style x:Key="Flat" TargetType="Button" BasedOn="{StaticResource Base}">
        <Setter Property="Background" Value="Transparent"/><Setter Property="BorderBrush" Value="Transparent"/><Setter Property="Padding" Value="6,2"/>
      </Style>
    </Grid.Resources>
    <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
    <Border Background="White" BorderBrush="#DDE1E8" BorderThickness="0,0,0,1" Padding="28,14">
      <DockPanel><Button x:Name="Language" DockPanel.Dock="Right" Style="{StaticResource Base}" Padding="12,4" MinWidth="86"/><StackPanel x:Name="Steps" Orientation="Horizontal" VerticalAlignment="Center"/></DockPanel>
    </Border>
    <ScrollViewer x:Name="Scroll" Grid.Row="1" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Focusable="False">
      <StackPanel x:Name="Body" Margin="28,22" MaxWidth="1100"/>
    </ScrollViewer>
    <Border Grid.Row="2" Background="White" BorderBrush="#DDE1E8" BorderThickness="0,1,0,0" Padding="28,14">
      <DockPanel LastChildFill="True">
        <Button x:Name="Next" DockPanel.Dock="Right" Style="{StaticResource Main}" MinWidth="120"/>
        <Button x:Name="Back" DockPanel.Dock="Right" Style="{StaticResource Base}" MinWidth="100" Margin="0,0,10,0"/>
        <TextBlock x:Name="Foot" VerticalAlignment="Center" Foreground="#5A606C" TextWrapping="Wrap" Margin="0,0,16,0"/>
      </DockPanel>
    </Border>
  </Grid>
</Window>
'@

$Colors = @{ soft = '#5A606C'; good = '#1E7B45'; ask = '#8A5300'; bad = '#B3261E'; text = '#1B1D22' }

$Brushes = @{}
function Get-Brush([string] $Color) {
    if (-not $Brushes[$Color]) { $Brushes[$Color] = [Windows.Media.BrushConverter]::new().ConvertFromString($Color) }
    return $Brushes[$Color]
}
function Get-Edge([double] $Left, [double] $Top, [double] $Right, [double] $Bottom) { [Windows.Thickness]::new($Left, $Top, $Right, $Bottom) }

function New-Text([string] $Text, [double] $Size = 14, [string] $Color = 'text', [bool] $Bold = $false, $Margin = 0) {
    $block = [Windows.Controls.TextBlock]::new()
    $block.Text = $Text; $block.FontSize = $Size; $block.TextWrapping = 'Wrap'
    $block.Foreground = Get-Brush $Colors[$Color]
    if ($Bold) { $block.FontWeight = 'SemiBold' }
    $block.Margin = $Margin
    return $block
}

# A handler finds what it is about in $this.Tag.
function New-Button([string] $Text, [string] $Style, $Tag, [scriptblock] $Click, [string] $Spoken) {
    $button = [Windows.Controls.Button]::new()
    $button.Content = $Text; $button.Style = $Root.Resources[$Style]; $button.Tag = $Tag
    if ($Spoken) { [Windows.Automation.AutomationProperties]::SetName($button, "$Text. $Spoken") }
    $button.Add_Click($Click)
    return $button
}

function New-Stack([string] $Orientation = 'Vertical', $Children, $Margin = 0) {
    $stack = [Windows.Controls.StackPanel]::new()
    $stack.Orientation = $Orientation; $stack.Margin = $Margin
    foreach ($child in $Children) { [void] $stack.Children.Add($child) }
    return $stack
}

# Two parts in one line. The first one takes the room that is left.
function New-Line($Wide, $Narrow, $Margin = 0) {
    $line = [Windows.Controls.Grid]::new()
    $line.Margin = $Margin
    $first = [Windows.Controls.ColumnDefinition]::new()
    $second = [Windows.Controls.ColumnDefinition]::new()
    $second.Width = [Windows.GridLength]::Auto
    $line.ColumnDefinitions.Add($first); $line.ColumnDefinitions.Add($second)
    [Windows.Controls.Grid]::SetColumn($Narrow, 1)
    $Narrow.VerticalAlignment = 'Center'
    [void] $line.Children.Add($Wide); [void] $line.Children.Add($Narrow)
    return $line
}

function New-Card($Content, [string] $Back = '#FFFFFF', [string] $Border = '#DDE1E8') {
    $card = [Windows.Controls.Border]::new()
    $card.Background = Get-Brush $Back; $card.BorderBrush = Get-Brush $Border
    $card.BorderThickness = 1; $card.CornerRadius = 10
    $card.Padding = Get-Edge 18 14 18 14; $card.Margin = Get-Edge 0 0 0 12
    $card.Child = $Content
    return $card
}

function Add-Body($Element) { [void] $Body.Children.Add($Element) }
function Add-Title([string] $Text, [string] $More) {
    Add-Body (New-Text $Text 24 'text' $true (Get-Edge 0 0 0 4))
    if ($More) { Add-Body (New-Text $More 14 'soft' $false (Get-Edge 0 0 0 16)) }
}

# Two answers next to each other. $Value is $true, $false or nothing yet.
function New-Answer([string] $Yes, [string] $No, $Tag, [scriptblock] $Click, [string] $Spoken) {
    $first = New-Button $Yes 'Pill' @{ Item = $Tag; Value = $true } $Click $Spoken
    $second = New-Button $No 'Pill' @{ Item = $Tag; Value = $false } $Click $Spoken
    $second.Margin = Get-Edge 6 0 0 0
    return New-Stack 'Horizontal' @($first, $second)
}

function Set-Answer($Answer, $Value) {
    $Answer.Children[0].Style = $Root.Resources[$(if ($Value -eq $true) { 'PillYes' } else { 'Pill' })]
    $Answer.Children[1].Style = $Root.Resources[$(if ($null -ne $Value -and -not $Value) { 'PillNo' } else { 'Pill' })]
}

function Open-Place([string] $Path) {
    $words = $(if (Test-Path -LiteralPath $Path -PathType Container) { "`"$Path`"" } else { "/select,`"$Path`"" })
    [void] [Diagnostics.Process]::Start("$env:SystemRoot\explorer.exe", $words)
}

# --- Work next to the window ----------------------------------------------------

function Start-Work([string] $Code, [hashtable] $Values) {
    Stop-Work
    $script:Shared = [hashtable]::Synchronized(@{
        Stop = $false; Finished = $false; Error = $null; Trouble = ''; Result = $null; Now = ''; Done = 0L; Total = 0L
        Counted = $false; Near = $false; Again = $null; Busy = $false; Rest = 0; Step = 0; Urgent = [Collections.Queue]::Synchronized((New-Object Collections.Queue))
    })
    $space = [runspacefactory]::CreateRunspace()
    $space.ApartmentState = 'STA'
    $space.Open()
    $space.SessionStateProxy.SetVariable('Shared', $Shared)
    $space.SessionStateProxy.SetVariable('Files', @($Modules | ForEach-Object { Join-Path $PSScriptRoot "$_.ps1" }))
    foreach ($name in $Values.Keys) { $space.SessionStateProxy.SetVariable($name, $Values[$name]) }
    $shell = [powershell]::Create()
    $shell.Runspace = $space
    [void] $shell.AddScript(@"
Set-StrictMode -Version Latest
`$ErrorActionPreference = 'Stop'
try {
    foreach (`$file in `$Files) { . `$file }
    `$Shared.Result = $Code
} catch { `$Shared.Trouble = Get-Trouble `$_; `$Shared.Error = "`$(`$_.Exception.GetBaseException().Message)" }
`$Shared.Finished = `$true
"@)
    $script:Work = @{ Shell = $shell; Space = $space; Handle = $shell.BeginInvoke() }
}

function Stop-Work {
    if (-not $Work) { return }
    $Shared.Stop = $true
    # Counting can be cut off at any point. Writing ends by itself, because it cleans up first.
    if (-not $Shared.Finished) { $Work.Shell.Stop() }
    try { [void] $Work.Shell.EndInvoke($Work.Handle) } catch { }
    $Work.Shell.Dispose(); $Work.Space.Dispose()
    $script:Work = $null
}

function Start-Looking { Start-Work 'Find-Thing $MapFile' @{ MapFile = $MapFile } }
function Start-Counting { Start-Work 'Measure-Thing $Found $Shared' @{ Found = $State.Found } }

# --- Page: welcome --------------------------------------------------------------

function Show-Welcome {
    Add-Title (T 'Move to Universal OS') (T 'Choose what you want to transfer. This program prepares everything for the new system, and Windows remains unchanged.')
    $lines = @(
        (T 'You see the files on every drive and your programs, and you decide about each one.'),
        (T 'Everything you do not decide about is kept. It is never erased.'),
        (T 'The sign-ins of your browsers are transferred in a file that only your password can open.'),
        (T 'Nothing is sent anywhere, and nothing is written until you press the button at the end.')
    )
    $number = 0
    Add-Body (New-Card (New-Stack 'Vertical' @(foreach ($line in $lines) {
        $number++
        New-Text "$number.  $line" 15 'text' $false (Get-Edge 0 4 0 4)
    })))
    if ($State.Failed) {
        Add-Body (New-Text (T 'Your programs and files could not be read. Select "Try again".') 14 'bad' $true)
    } elseif (-not $State.Found) {
        $bar = New-Object Windows.Controls.ProgressBar
        $bar.IsIndeterminate = $true; $bar.Height = 6; $bar.Margin = Get-Edge 0 8 0 8
        Add-Body $bar
        Add-Body (New-Text (T 'Your programs and files are being identified. This takes a moment.') 14 'soft')
    } else {
        Add-Body (New-Text (T '{0} programs were found. You can begin now.' @($State.Found.Programs).Count) 14 'good' $true)
    }
}

# --- Page: files ----------------------------------------------------------------

function Get-NodeName($Node) {
    # The programs that settings belong to say more than the name of the folder.
    if ($Node.Owners.Count) { return (@($Node.Owners | Select-Object -First 3 | ForEach-Object { $_.Name }) -join ', ') }
    # Folders that everybody has, in the language of the window. The path below stays as it is.
    if (-not $Node.Parent -and $Node.Kind -eq 'files' -and $Arabic[$Node.Name]) { return T $Node.Name }
    return $Node.Name
}

function New-NodeRow($Node, [int] $Depth) {
    $view = @{ Node = $Node; Answer = $null; Counted = $Node.Bytes -ge 0 }
    $name = New-Text (Get-NodeName $Node) 14 'text' ($Depth -eq 0)
    $under = New-Text '' 12 'soft'
    if ($Depth -eq 0) {
        $path = New-Text $Node.Path 12 'soft'
        $path.FlowDirection = 'LeftToRight'
        if ($State.Language -eq 'ar') { $path.TextAlignment = 'Right' }
        $left = New-Stack 'Vertical' @($name, $path, $under)
    } else { $left = New-Stack 'Vertical' @($name, $under) }
    $view.Under = $under

    $arrow = New-Button '' 'Flat' $Node { Switch-Node $this.Tag } (T 'Show the contents of {0}' $Node.Name)
    $arrow.Width = 30; $arrow.VerticalAlignment = 'Top'
    if (-not $Node.Folder) { $arrow.Visibility = 'Hidden' }
    $view.Arrow = $arrow
    $start = [Windows.Controls.DockPanel]::new()
    [void] $start.Children.Add($arrow); [void] $start.Children.Add($left)

    if ($Node.Kind -eq 'program') {
        $right = New-Text (T 'This belongs to {0}. You can choose it on the next page.' (Get-Fixed $Node.Owner)) 13 'soft'
        $right.MaxWidth = 300
    } else {
        $right = New-Answer (T 'Keep') (T 'Leave behind') $Node { Set-NodeAnswer $this.Tag.Item $this.Tag.Value } $Node.Name
        $view.Answer = $right
    }
    $line = New-Line $start $right (Get-Edge (26 * $Depth) 5 0 5)
    $inside = New-Stack
    $view.Inside = $inside; $view.Depth = $Depth
    $Views[$Node.Path] = $view
    Update-NodeView $view
    $all = New-Stack 'Vertical' @($line, $inside)
    if ($State.Open[$Node.Path]) { Show-Inside $view }
    return $all
}

function Update-NodeView($View) {
    $node = $View.Node
    $open = [bool] $State.Open[$node.Path]
    $View.Arrow.Content = [string] [char] $(if ($open) { 0x25BE } elseif ($State.Language -eq 'ar') { 0x25C2 } else { 0x25B8 })
    if ($node.Kind -eq 'program') { $View.Under.Visibility = 'Collapsed'; return }
    $decision = Get-Decision $node
    $mixed = Test-Mixed $node
    Set-Answer $View.Answer $(if ($mixed) { $null } else { $decision })
    $isWithProgram = $node.Owners.Count -and $null -eq $node.Keep
    $answer = $(if ($mixed) { T 'contains different choices' }
        elseif ($isWithProgram -and $decision -eq $false) { T 'stays behind, because its program or its data is not transferred' }
        elseif ($isWithProgram) { T 'kept, because its program is transferred' }
        elseif ($null -eq $decision) { T 'not decided, therefore kept' }
        elseif ($decision) { T 'kept' } else { T 'stays behind' })
    $words = T '{0}, {1}' (Get-SizeText $node.Bytes) $answer
    if ($node.Online -gt 0) { $words += '. ' + (T '{0} files are stored online only and remain there.' $node.Online) }
    if ($node.Unread -gt 0) { $words += '. ' + (T '{0} folders could not be opened.' $node.Unread) }
    $View.Under.Text = $words
    $View.Under.Foreground = Get-Brush $Colors[$(if ($decision -eq $false -and -not $mixed) { 'bad' } elseif ($null -eq $decision -and -not $mixed -and -not $isWithProgram) { 'ask' } else { 'soft' })]
}

function Show-Inside($View) {
    $node = $View.Node
    $View.Inside.Children.Clear()
    Open-FileNode $node $State.Found.Owned $State.Found.Personal
    foreach ($child in $node.Children) {
        [void] $View.Inside.Children.Add((New-NodeRow $child ($View.Depth + 1)))
        if ($child.Bytes -lt 0 -and $child.Kind -ne 'program' -and $Shared) { $Shared.Urgent.Enqueue($child) }
    }
    $note = $(if ($node.More) { T 'This folder contains more files. Your choice for the folder applies to them.' } elseif ($node.Children.Count) { '' }
        elseif (Test-Readable $node.Path) { T 'This folder is empty.' } else { T 'This folder could not be opened. It is not known what it contains.' })
    if ($note) { [void] $View.Inside.Children.Add((New-Text $note 13 'soft' $false (Get-Edge (26 * ($View.Depth + 1) + 30) 4 0 4))) }
}

function Switch-Node($Node) {
    $view = $Views[$Node.Path]
    $State.Open[$Node.Path] = -not $State.Open[$Node.Path]
    if ($State.Open[$Node.Path]) { Show-Inside $view } else { $view.Inside.Children.Clear() }
    Update-NodeView $view
}

# Pressing the same answer again takes it back.
function Set-NodeAnswer($Node, $Value) {
    $now = Get-Decision $Node
    if ($now -eq $Value -and $null -ne $Node.Keep -and -not (Test-Mixed $Node)) { $Value = $null }
    Set-Decision $Node $Value
    foreach ($view in $Views.Values) { Update-NodeView $view }
}

# The size of each group of folders.
function Update-Group {
    foreach ($group in $Live.Groups) {
        $sum = 0L; $open = $false
        foreach ($row in $group.Rows) { if ($row.Bytes -lt 0) { $open = $true } else { $sum += $row.Bytes } }
        $size = Get-SizeText $sum
        $group.Text.Text = $(if ($open) { T '{0} so far. The calculation is still in progress.' $size } else { $size })
    }
}

# All temporary files together, and whether all of them are counted.
function Get-TemporaryBytes($Rows) {
    $sum = 0L
    $open = [bool] @($Rows | Where-Object { $_.Bytes -lt 0 -and $_.Kind -eq 'settings' }).Count
    foreach ($node in Get-TemporaryNode $Rows $State.Found.Temporary) { if ($node.Bytes -lt 0) { $open = $true } else { $sum += $node.Bytes } }
    return $sum, $open
}

function Get-TemporaryText($Rows) {
    $sum, $open = Get-TemporaryBytes $Rows
    if ($open) { return T '{0} so far. The calculation is still in progress.' (Get-SizeText $sum) }
    return Get-SizeText $sum
}

function New-TemporaryAnswer {
    $answer = New-Answer (T 'Keep') (T 'Leave behind') $null {
        $State.Found.Temporary.Keep = $this.Tag.Value; $State.Found.Temporary.Decided = $true
        if ($State.Page -eq 'Summary') { $State.Adjusted = $true }
        Show-Page
    } (T 'Temporary files of programs')
    Set-Answer $answer $State.Found.Temporary.Keep
    return $answer
}

function New-TemporaryCard {
    $Live.Temporary = New-Text (Get-TemporaryText $State.Found.Files) 13 'soft'
    $words = New-Stack 'Vertical' @((New-Text (T 'Temporary files of programs') 17 'text' $true), (New-Text (T 'Programs create these files again when they need them. They are left behind unless you keep them.') 13 'soft'), $Live.Temporary)
    $answer = New-TemporaryAnswer
    $answer.Margin = Get-Edge 12 0 0 0
    return New-Card (New-Line $words $answer)
}

function New-Section([string] $Title, [string] $More, $Rows, [bool] $Closed, [string] $Id = $Title) {
    $id = "section:$Id"
    if (-not $State.Open.ContainsKey($id)) { $State.Open[$id] = -not $Closed }
    $list = New-Stack
    $words = New-Stack 'Vertical' @((New-Text $Title 17 'text' $true), (New-Text $More 13 'soft'))
    if ($Closed) {
        $size = New-Text '' 13 'soft'
        [void] $words.Children.Add($size)
        $Live.Groups = @($Live.Groups | Where-Object { $_ }) + @{ Text = $size; Rows = $Rows }
    }
    $buttons = New-Stack 'Horizontal'
    if (-not $Closed) {
        [void] $buttons.Children.Add((New-Button (T 'Keep all') 'Pill' @($Rows) {
            foreach ($row in $this.Tag) { if ($row.Kind -ne 'program') { Set-Decision $row $true } }
            foreach ($view in $Views.Values) { Update-NodeView $view }
        } $Title))
    } else {
        $label = $(if ($State.Open[$id]) { T 'Hide' } else { T 'Show' })
        [void] $buttons.Children.Add((New-Button $label 'Pill' $id { $State.Open[$this.Tag] = -not $State.Open[$this.Tag]; Show-Page } $Title))
    }
    $buttons.Margin = Get-Edge 12 0 0 0
    if ($State.Open[$id]) { foreach ($row in $Rows) { [void] $list.Children.Add((New-NodeRow $row 0)) } }
    $list.Margin = Get-Edge 0 8 0 0
    return New-Card (New-Stack 'Vertical' @((New-Line $words $buttons), $list))
}

function Show-Files {
    $found = $State.Found
    Add-Title (T 'Your files') (T 'Choose whether each item is kept or left behind. Open a folder to decide about its contents.')
    Add-Body (New-Card (New-Text (T 'Everything you do not decide about is kept, except temporary files of programs and the contents of the Recycle Bin.') 14 'good' $true) '#EAF6EF' '#BFE0CC')
    # Documents that lie on another drive stay there.
    $mine = @($found.Files | Where-Object { $_.Kind -eq 'files' -and $_.To -and $_.To -notlike '~/From Windows/*' -and (Test-Inside $_.Path "$($found.System)\") })
    $rest = @($found.Files | Where-Object { $_.Kind -eq 'files' -and $_ -notin $mine })
    if ($mine.Count) { Add-Body (New-Section (T 'Your folders') (T 'They are placed in the same folders on Universal OS.') $mine $false) }
    $others = @($rest | Where-Object { Test-Inside $_.Path "$($found.System)\" })
    if ($others.Count) {
        Add-Body (New-Section (T 'Other files on the Windows drive ({0})' (Get-Fixed $found.System)) (T 'These files belong neither to Windows nor to a program. Check here for a video or a folder that is easily forgotten.') $others $false)
    }
    foreach ($group in $rest | Where-Object { $_ -notin $others } | Group-Object { $_.Path.Substring(0, 2) }) {
        $text = T 'This drive remains unchanged. Your choices here apply only to a trial, in which files are copied.'
        Add-Body (New-Section (T 'Drive {0}' (Get-Fixed $group.Name)) $text $group.Group $false)
    }
    $far = @($found.Personal | Where-Object { $_ -like '\\*' })
    if ($far.Count) {
        $lines = @((New-Text (T 'Folders on your network') 17 'text' $true), (New-Text (T 'These folders are not on this computer. They remain where they are, and you connect to them again on Universal OS.') 13 'soft'))
        $lines += @($far | ForEach-Object { New-Text (Get-Fixed $_) 13 'text' })
        Add-Body (New-Card (New-Stack 'Vertical' $lines))
    }
    Add-Body (New-TemporaryCard)
    $Live.Sorted = [bool] ($Shared -and $Shared.Near)
    $settings = @($found.Files | Where-Object { $_.Kind -eq 'settings' } | Sort-Object { -$_.Bytes }, Path)
    $groups = @{ owned = @(); refused = @(); none = @() }
    foreach ($row in $settings) { $groups[$(if (-not $row.Owners.Count) { 'none' } elseif (Test-Refused $row) { 'refused' } else { 'owned' })] += $row }
    if ($groups.none.Count) { Add-Body (New-Section (T 'Folders that belong to no listed program') (T 'These folders are kept. Leave behind what you no longer need, for example the folder of a program that you removed.') $groups.none $true 'none') }
    if ($groups.refused.Count) { Add-Body (New-Section (T 'Folders of programs that you do not transfer') (T 'These folders are left behind, because you do not transfer the program or its data.') $groups.refused $true 'refused') }
    if ($groups.owned.Count) { Add-Body (New-Section (T 'Folders of programs that you transfer') (T 'These folders are kept. You do not need to open this section.') $groups.owned $true 'owned') }
    Update-Group
}

# --- Page: programs -------------------------------------------------------------

function Get-WayText($Item) {
    # A program that nobody knows has no target.
    $name = Get-Fixed (T "$($Item.Target)")
    if ($Item.Way -eq 'none' -or $Item.Store -and $Item.Way -in 'wine', 'unknown') { $words = T 'On Universal OS: not available' }
    else {
        $words = switch ($Item.Way) {
            'linux' { T 'On Universal OS: {0}, the Linux version' $name }
            'web' { T 'On Universal OS: {0}, in the browser' $name }
            'alternative' { T 'Replacement on Universal OS: {0}' $name }
            default { T 'On Universal OS: the same Windows version' }
        }
    }
    if ($Item.Offer) { $words += '. ' + (T 'Possible replacement: {0}' (Get-Fixed (T $Item.Offer))) }
    if ($Item.Way -eq 'web' -and $Item.Reason) { $words += '. ' + (T $Item.Reason) }
    return $words
}

$States = @{ ready = 'Expected to be ready'; ask = 'Requires one step from you'; no = 'Not transferred' }

function New-ProgramRow($Item) {
    $name = New-Text (Get-Fixed $Item.Name) 15 'text' $true
    $way = New-Text (Get-WayText $Item) 13 'text'
    $why = New-Text '' 13 'soft'
    $left = New-Stack 'Vertical' @($name, $way, $why)
    $keep = New-Answer (T 'Yes') (T 'No') $Item { Set-ProgramAnswer $this.Tag.Item 'Keep' $this.Tag.Value } "$(T 'Transfer the program') $($Item.Name)"
    $data = New-Answer (T 'Yes') (T 'No') $Item { Set-ProgramAnswer $this.Tag.Item 'Data' $this.Tag.Value } "$(T 'Include its data') $($Item.Name)"
    $first = New-Stack 'Vertical' @((New-Text (T 'Transfer the program') 12 'soft'), $keep)
    $second = New-Stack 'Vertical' @((New-Text (T 'Include its data') 12 'soft'), $data) (Get-Edge 18 0 0 0)
    # A program without data of its own has nothing to ask about.
    if (-not @($Item.Bundle.Data).Count) { $second.Visibility = 'Hidden' }
    $view = @{ Item = $Item; Why = $why; Keep = $keep; Data = $data; Counted = $null -ne $Item.Sizes }
    $Views["program:$($Item.Id)"] = $view
    Update-ProgramView $view
    $line = New-Line $left (New-Stack 'Horizontal' @($first, $second) (Get-Edge 16 0 0 0))
    return New-Card $line
}

function Update-ProgramView($View) {
    $item = $View.Item
    Set-Answer $View.Keep $item.Keep
    Set-Answer $View.Data ($item.Keep -and $item.Data)
    $View.Data.IsEnabled = $item.Keep
    $expect, $why = Get-Expectation $item $State
    $View.Why.Inlines.Clear()
    $mark = New-Object Windows.Documents.Run "$(T $States[$expect]). "
    $mark.FontWeight = 'SemiBold'
    $mark.Foreground = Get-Brush $Colors[@{ ready = 'good'; ask = 'ask'; no = 'bad' }[$expect]]
    $View.Why.Inlines.Add($mark)
    $words = T $why
    $bytes = Get-ProgramBytes $item $State.Trial ([bool] $State.Password)
    if ($bytes -ne 0) { $words += " ($(Get-SizeText $bytes))" }
    $View.Why.Inlines.Add((New-Object Windows.Documents.Run $words))
}

function Set-ProgramAnswer($Item, [string] $What, [bool] $Value) {
    $Item.$What = $Value
    $Item.Decided = $true
    Update-ProgramView $Views["program:$($Item.Id)"]
}

function Show-Programs {
    Add-Title (T 'Your programs') (T 'If a program has a Linux version, that version is used. Otherwise, the Windows version is used where possible.')
    foreach ($item in $State.Found.Programs) { Add-Body (New-ProgramRow $item) }
}

# --- Page: sign-ins -------------------------------------------------------------

$BrowserPages = @{ edge = 'edge://extensions'; chrome = 'chrome://extensions'; brave = 'brave://extensions' }

$Export = @{
    edge = @(
        'Open Edge with this profile, press Alt+F and select "Passwords". In some versions, "Passwords" is in the settings under "Passwords and autofill".',
        'Select the three dots on that page, then "Export passwords", and confirm.'
    )
    chrome = @(
        'Open Chrome with this profile, select the three dots at the top right, then "Passwords and autofill" and "Google Password Manager".',
        'Select "Settings" there, then "Download file" next to "Export passwords".'
    )
    brave = @(
        'Open Brave with this profile, select the menu at the top right, then "Passwords and autofill" and "Password Manager".',
        'Select "Settings" there, then "Download file" next to "Export passwords".'
    )
}

function Get-SignInBrowser { @($State.Found.Programs | Where-Object { $_.Id -in $SignInBrowsers -and $_.Keep }) }

# What was chosen for a profile, in SignIns or in Passwords.
function Get-Chosen([string] $List, [string] $Id, [string] $Folder) {
    $State[$List] | Where-Object { $_.Program -eq $Id -and $_.Folder -eq $Folder } | Select-Object -First 1
}

function Remove-Chosen([string] $List, [string] $Id, [string] $Folder) {
    $State[$List] = @($State[$List] | Where-Object { $_.Program -ne $Id -or $_.Folder -ne $Folder })
}

# The newest file that the extension put into the downloads for this profile.
function Find-SignInFile([string] $Id, $Profile, [bool] $Only) {
    $folder = $State.Found.Files | Where-Object { $_.To -eq '~/Downloads' } | Select-Object -First 1
    if (-not $folder) { return }
    # As the extension names it.
    $clean = ($Profile.Name -replace '[\\/:*?"<>|~%\x00-\x1f]', '_').Trim()
    $name = "^$Id( - $([regex]::Escape($clean)))$(if ($Only) { '?' })( \(\d+\))?\.uosmove$"
    Get-ChildItem -LiteralPath $folder.Path -Filter "$Id*.uosmove" -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $name -and (Test-SignInFile $_.FullName) } |
        Sort-Object LastWriteTime | Select-Object -Last 1
}

# Tries the password on a file of the extension. This takes some seconds, so it runs next to the window.
function Start-Check($Item, $Profile, [string] $Path) {
    if ($Check) { return }
    if (-not (Test-SignInFile $Path)) { Show-Message (T 'This file was not created by the extension.'); return }
    $shell = [powershell]::Create()
    [void] $shell.AddScript('param($Lock, $Path, $Password) $ErrorActionPreference = "Stop"; . $Lock; Read-SignInFile $Path $Password')
    [void] $shell.AddArgument((Join-Path $PSScriptRoot 'Lock.ps1')).AddArgument($Path).AddArgument($State.Password)
    $script:Check = @{ Shell = $shell; Handle = $shell.BeginInvoke(); Item = $Item; Profile = $Profile; File = $Path }
    Show-Page
}

function Complete-Check {
    $one = $Check
    $found = @()
    try { $found = @($one.Shell.EndInvoke($one.Handle)) } catch { Add-Log (Get-Trouble $_) }
    Stop-Check
    $problem = $(if (-not $found.Count) { T 'Your password does not open this file. Create the file again with the password that you chose in this window.' }
        elseif ($found[0].Browser -ne $one.Item.Id) { T 'This file belongs to another browser. Select it there.' }
        elseif ($found[0].Profile -ne $one.Profile.Name -and ($one.Item.Profiles.Count -gt 1 -or $found[0].Profile)) {
            T 'This file contains the name of another profile. Create the file again with the name that is shown here.'
        })
    if (-not $problem) {
        Remove-Chosen 'SignIns' $one.Item.Id $one.Profile.Folder
        $State.SignIns += [pscustomobject]@{ Program = $one.Item.Id; Folder = $one.Profile.Folder; Profile = $one.Profile.Name; File = $one.File }
    }
    if ($State.Page -in 'Sign-ins', 'Summary') { Show-Page }
    if ($problem) { Show-Message $problem }
}

function Stop-Check {
    if (-not $Check) { return }
    try { $Check.Shell.Stop() } catch { }
    $Check.Shell.Dispose()
    $script:Check = $null
}

# Looks at the name and the size only. Nobody reads what is in it.
function Set-PasswordFile($Item, $Profile, [string] $Path) {
    $file = New-Object IO.FileInfo $Path
    if ($file.Extension -ne '.csv' -or -not $file.Exists -or $file.Length -eq 0 -or $file.Length -gt 32MB) {
        Show-Message (T 'This is not a file with exported passwords.'); return
    }
    Remove-Chosen 'Passwords' $Item.Id $Profile.Folder
    if ($State.Passwords | Where-Object { $_.File -eq $Path }) { Show-Message (T 'This file is already selected for another profile.'); return }
    $State.Passwords += [pscustomobject]@{ Program = $Item.Id; Folder = $Profile.Folder; File = $Path }
    Show-Page
}

function Set-Password($First, $Second) {
    $problem = $(if ($First.SecurePassword.Length -lt 10) { T 'The password must have at least 10 characters.' }
        elseif ($First.Password -cne $Second.Password) { T 'The two passwords do not match.' })
    if ($problem) { $Live.Told.Text = $problem; return }
    $State.Password = $First.SecurePassword.Copy()
    $State.NoLock = $false
    Show-Page
}

# Files that were locked with the old password cannot be used any more.
function Reset-Password {
    Stop-Check
    $State.Password.Dispose()
    $State.Password = $null; $State.SignIns = @(); $State.Passwords = @()
    Show-Page
}

function New-CopyLine([string] $Text) {
    $box = New-Object Windows.Controls.TextBox
    $box.Text = $Text; $box.IsReadOnly = $true; $box.FlowDirection = 'LeftToRight'; $box.Padding = 5
    $box.BorderBrush = Get-Brush '#C3C8D2'; $box.VerticalContentAlignment = 'Center'
    $button = New-Button (T 'Copy') 'Pill' $Text { [Windows.Clipboard]::SetText($this.Tag); $this.Content = T 'Copied' } $Text
    $button.Margin = Get-Edge 8 0 0 0
    return New-Line $box $button (Get-Edge 0 4 0 8)
}

# A field for a password with a button that shows what was typed. The password itself stays in the first
# field, which is what the rest of the window reads.
function New-PasswordField([string] $Name) {
    $dots = New-Object Windows.Controls.PasswordBox
    $letters = New-Object Windows.Controls.TextBox
    foreach ($box in $dots, $letters) {
        $box.Padding = 6; $box.Width = 320; $box.BorderBrush = Get-Brush '#C3C8D2'; $box.FlowDirection = 'LeftToRight'
        [Windows.Automation.AutomationProperties]::SetName($box, (T $Name))
    }
    $letters.Visibility = 'Collapsed'; $letters.Tag = $dots
    $letters.Add_TextChanged({ if ($this.IsVisible) { $this.Tag.Password = $this.Text } })
    $eye = New-Button (T 'Show') 'Pill' @($dots, $letters) {
        $dots, $letters = $this.Tag
        $isShown = $letters.Visibility -eq 'Visible'
        if ($isShown) { $dots.Visibility = 'Visible'; $letters.Visibility = 'Collapsed'; $letters.Text = '' }
        else { $letters.Text = $dots.Password; $letters.Visibility = 'Visible'; $dots.Visibility = 'Collapsed' }
        $this.Content = $(if ($isShown) { T 'Show' } else { T 'Hide' })
        [void] $(if ($isShown) { $dots } else { $letters }).Focus()
    } (T $Name)
    $eye.Margin = Get-Edge 8 0 0 0
    return New-Stack 'Horizontal' @($dots, $letters, $eye)
}

function New-PasswordCard {
    $parts = @(New-Text (T 'Your password for the move') 17 'text' $true)
    if ($State.Password) {
        $parts += New-Text (T 'The password has been set. You need it once on Universal OS.') 14 'good' $true (Get-Edge 0 4 0 8)
        $parts += New-Stack 'Horizontal' @(New-Button (T 'Change the password') 'Pill' $null { Reset-Password })
        return New-Card (New-Stack 'Vertical' $parts)
    }
    $parts += New-Text (T 'It locks everything that gives access to your accounts. You need it once on Universal OS, and nobody can open these files without it. Use at least 10 characters.') 14 'text' $false (Get-Edge 0 2 0 6)
    $fields = @((New-PasswordField 'Password'), (New-PasswordField 'Repeat the password'))
    $boxes = @($fields | ForEach-Object { $_.Children[0] })
    $parts += (New-Text (T 'Password') 13 'soft'), $fields[0], (New-Text (T 'Repeat the password') 13 'soft' $false (Get-Edge 0 8 0 0)), $fields[1]
    $Live.Told = New-Text '' 14 'bad' $true (Get-Edge 0 6 0 0)
    $use = New-Button (T 'Use this password') 'Main' $boxes { Set-Password $this.Tag[0] $this.Tag[1] }
    $parts += $Live.Told, (New-Stack 'Horizontal' @($use) (Get-Edge 0 6 0 0))
    return New-Card (New-Stack 'Vertical' $parts)
}

function New-GitHubCard($Item) {
    $words = New-Stack 'Vertical' @((New-Text (Get-Fixed $Item.Name) 17 'text' $true),
        (New-Text (T 'This program can hand over its sign-in. If you agree, it is asked once, and its answer is stored only in a locked form.') 13 'soft'))
    $answer = New-Answer (T 'Yes') (T 'No') $null { $State.GitHub = $this.Tag.Value; Show-Page } (T 'Transfer the sign-in')
    Set-Answer $answer $State.GitHub
    return New-Card (New-Line $words (New-Stack 'Vertical' @((New-Text (T 'Transfer the sign-in') 12 'soft'), $answer) (Get-Edge 16 0 0 0)))
}

# One kind of file of a profile: what is chosen, or how to choose it.
function New-FileLine([string] $List, [string] $Title, $Item, $Profile) {
    $tag = @{ List = $List; Item = $Item; Profile = $Profile; File = $null }
    $chosen = Get-Chosen $List $Item.Id $Profile.Folder
    $buttons = New-Stack 'Horizontal' @() (Get-Edge 12 0 0 0)
    $words = T 'not selected yet'; $color = 'soft'
    if ($Check -and $List -eq 'SignIns' -and $Check.Item.Id -eq $Item.Id -and $Check.Profile.Folder -eq $Profile.Folder) { $words = T 'the password is being checked' }
    elseif ($chosen) {
        $words = Get-Fixed (Split-Path $chosen.File -Leaf); $color = 'good'
        [void] $buttons.Children.Add((New-Button (T 'Remove the selection') 'Pill' $tag { Remove-Chosen $this.Tag.List $this.Tag.Item.Id $this.Tag.Profile.Folder; Show-Page } "$Title, $($Profile.Name)"))
    } else {
        $ready = $(if ($List -eq 'SignIns') { Find-SignInFile $Item.Id $Profile ($Item.Profiles.Count -lt 2) })
        if ($ready) {
            $tag.File = $ready.FullName
            $words = T '{0}, saved at {1}' (Get-Fixed $ready.Name) $ready.LastWriteTime.ToString('HH:mm')
            [void] $buttons.Children.Add((New-Button (T 'Use this file') 'PillYes' $tag { Start-Check $this.Tag.Item $this.Tag.Profile $this.Tag.File } $ready.Name))
        }
        $choose = New-Button (T 'Choose the file') 'Pill' $tag {
            $dialog = New-Object Microsoft.Win32.OpenFileDialog
            $dialog.Filter = $(if ($this.Tag.List -eq 'SignIns') { 'UOSMOVE|*.uosmove' } else { 'CSV|*.csv' })
            if (-not $dialog.ShowDialog($Window)) { return }
            if ($this.Tag.List -eq 'SignIns') { Start-Check $this.Tag.Item $this.Tag.Profile $dialog.FileName }
            else { Set-PasswordFile $this.Tag.Item $this.Tag.Profile $dialog.FileName }
        } "$Title, $($Profile.Name)"
        $choose.Margin = Get-Edge 6 0 0 0
        $choose.IsEnabled = -not $Check -or $List -ne 'SignIns'
        [void] $buttons.Children.Add($choose)
    }
    $text = New-Text "${Title}: $words" 14 $color ([bool] $chosen)
    $text.VerticalAlignment = 'Center'
    return New-Line $text $buttons (Get-Edge 0 3 0 3)
}

function New-BrowserCard($Item) {
    $id = $Item.Id
    $several = $Item.Profiles.Count -gt 1
    $parts = New-Object Collections.Generic.List[object]
    $parts.Add((New-Text (Get-Fixed $Item.Name) 17 'text' $true))
    if ($several) { $parts.Add((New-Text (T 'This browser has {0} profiles. Repeat the steps in each profile whose sign-ins you want to transfer.' $Item.Profiles.Count) 13 'ask' $true (Get-Edge 0 2 0 2))) }
    $parts.Add((New-Text (T '1. Open this browser, enter the following in the address bar and press Enter:') 14 'text' $false (Get-Edge 0 8 0 0)))
    $parts.Add((New-CopyLine $BrowserPages[$id]))
    $parts.Add((New-Text (T '2. Turn on "Developer mode" on that page.')))
    $parts.Add((New-Text (T '3. Select "Load unpacked" and choose this folder:') 14 'text' $false (Get-Edge 0 8 0 0)))
    $parts.Add((New-CopyLine $Extension))
    $parts.Add((New-Text (T '4. A page opens automatically. Enter the name of the profile and your password there, and save the file. Then return to this window.')))

    # The official way for saved passwords. Closed at first, because not everybody needs it.
    $key = "passwords:$id"
    $isOpen = [bool] $State.Open[$key]
    $title = New-Text (T 'Saved passwords of this browser') 14 'text' $true
    $title.VerticalAlignment = 'Center'
    $show = New-Button $(if ($isOpen) { T 'Hide the steps' } else { T 'Show the steps' }) 'Pill' $key { $State.Open[$this.Tag] = -not $State.Open[$this.Tag]; Show-Page } $Item.Name
    $parts.Add((New-Line $title $show (Get-Edge 0 12 0 4)))
    if ($isOpen) {
        $number = 0
        foreach ($step in $Export[$id] + 'Windows may ask for the password of this computer. Save the file, return to this window and choose it below.') {
            $number++
            $parts.Add((New-Text "$number. $(T $step)" 14 'text' $false (Get-Edge 0 2 0 2)))
        }
        $parts.Add((New-Text (T 'Anyone who opens the exported file can read your passwords. This program stores them only in a locked form, and offers to delete the file at the end.') 13 'ask' $false (Get-Edge 0 4 0 4)))
    }
    foreach ($one in $Item.Profiles) {
        $lines = @()
        if ($several) {
            $name = New-Text (T 'Profile: {0}' (Get-Fixed $one.Name)) 15 'text' $true
            $copy = New-Button (T 'Copy the name') 'Pill' $one.Name { [Windows.Clipboard]::SetText($this.Tag); $this.Content = T 'Copied' } $one.Name
            $lines += New-Line $name $copy (Get-Edge 0 0 0 2)
        }
        $lines += New-FileLine 'SignIns' (T 'Sign-ins') $Item $one
        if ($isOpen -or (Get-Chosen 'Passwords' $id $one.Folder)) { $lines += New-FileLine 'Passwords' (T 'Saved passwords') $Item $one }
        $edge = [Windows.Controls.Border]::new()
        $edge.BorderBrush = Get-Brush '#DDE1E8'; $edge.BorderThickness = Get-Edge 0 1 0 0; $edge.Padding = Get-Edge 0 8 0 6; $edge.Margin = Get-Edge 0 6 0 0
        $edge.Child = New-Stack 'Vertical' $lines
        $parts.Add($edge)
    }
    return New-Card (New-Stack 'Vertical' $parts)
}

function Show-SignIns {
    Add-Title (T 'Keep your sign-ins') (T 'This step is optional. If you skip it, you must sign in again to your websites and to some programs.')
    Add-Body (New-PasswordCard)
    if (-not $State.Password) {
        Add-Body (New-Card (New-Text (T 'After you have chosen a password, the steps for your browsers are shown here.') 14 'soft') '#F9FAFC')
        return
    }
    foreach ($item in $State.Found.Programs) { if ($item.Id -eq 'github-cli' -and $item.Keep) { Add-Body (New-GitHubCard $item) } }
    $browsers = @(Get-SignInBrowser)
    if ($browsers.Count) { Add-Body (New-Text (T 'A small extension saves the sign-ins of a browser in one file that only your password can open.') 14 'soft' $false (Get-Edge 0 4 0 10)) }
    foreach ($item in $browsers) { Add-Body (New-BrowserCard $item) }
    if (-not $browsers.Count) { Add-Body (New-Card (New-Text (T 'The programs that you transfer do not include Edge, Chrome or Brave.'))) }
    $notes = @(
        (T 'Complete this step last, and do not sign out of websites afterwards. Signing out also ends the sign-ins in the file.'),
        (T 'Use the same password in the extension as in this window.'),
        (T 'Remove the extension when you have finished.')
    )
    Add-Body (New-Card (New-Stack 'Vertical' @(foreach ($note in $notes) { New-Text "-  $note" 13 'soft' $false (Get-Edge 0 2 0 2) })) '#F9FAFC')
}

# --- Page: summary --------------------------------------------------------------

function Get-Choice { @(Get-FileChoice $State.Found.Files $State.Found.Owned $State.Found.Personal) }

# A drive can be pulled out at any moment. Then there is no space on it.
function Get-FreeSpace([string] $Path) {
    try { (New-Object IO.DriveInfo $Path.Substring(0, 2)).AvailableFreeSpace } catch { 0L }
}

function Get-Target {
    foreach ($drive in [IO.DriveInfo]::GetDrives()) {
        try {
            if (-not $drive.IsReady -or $drive.DriveType -notin 'Fixed', 'Removable' -or $drive.DriveFormat -eq 'FAT32') { continue }
            [pscustomobject]@{ Path = $drive.Name; Free = $drive.AvailableFreeSpace; Windows = $drive.Name.StartsWith($State.Found.System) }
        } catch { continue }
    }
}

# $Text makes the line of one item. Only what is shown is asked for, because a list can be very long.
function New-List([string] $Title, [string] $Color, [string] $More, $Items, [scriptblock] $Text) {
    $lines = @($Items)
    if (-not $lines.Count) { return }
    $parts = @((New-Text "$Title ($($lines.Count))" 16 $Color $true), (New-Text $More 13 'soft' $false (Get-Edge 0 0 0 6)))
    $parts += @(foreach ($line in $lines | Select-Object -First 100) { New-Text (& $Text $line) 13 })
    if ($lines.Count -gt 100) { $parts += New-Text (T '{0} more items are not shown.' ($lines.Count - 100)) 13 'soft' }
    Add-Body (New-Card (New-Stack 'Vertical' $parts))
}

function Get-PlaceBytes($Choice, [bool] $Trial) {
    $sum = 0L; $open = $false
    foreach ($item in $State.Found.Programs) {
        $bytes = Get-ProgramBytes $item $Trial ([bool] $State.Password)
        if ($bytes -lt 0) { $open = $true } else { $sum += $bytes }
    }
    if ($Trial) {
        foreach ($node in $Choice) {
            if ($node.Kind -ne 'files' -or (Get-Decision $node) -ne $true) { continue }
            if ($node.Bytes -lt 0) { $open = $true } else { $sum += $node.Bytes }
        }
    }
    return $sum, $open
}

function Update-Need {
    if ($State.Page -ne 'Summary' -or -not $Live.Need) { return }
    $sum, $open = Get-PlaceBytes $Choice $State.Trial
    $Live.Need.Text = $(if ($open) { T 'Required so far: {0}. The calculation is still in progress.' (Get-SizeText ($sum + $Spare)) } else { T 'Required: {0}' (Get-SizeText ($sum + $Spare)) })
    $free = Get-FreeSpace $State.Target
    $enough = $free -ge $sum + $Spare
    $Live.Free.Text = $(if ($enough) { T 'Available: {0}' (Get-SizeText $free) } else { T 'Available: {0}. This is not sufficient.' (Get-SizeText $free) })
    $Live.Free.Foreground = Get-Brush $Colors[$(if ($enough) { 'good' } else { 'bad' })]
    # Without a password, it has to be said that some files stay out. A file whose password is still
    # being tried would not be in the package.
    $Next.IsEnabled = $enough -and ($State.Password -or $State.NoLock) -and -not $Check
    $counted = @($State.Found.Programs | Where-Object { $null -ne $_.Sizes }).Count
    if ($Live.Counted -ne $counted) { $Live.Counted = $counted; Show-Space }
    Update-Fit ($sum + $Spare)
}

# --- Space for the replacement ---

function Get-FitText([long] $Number) { return "$Number $(T 'GB')" }

# Counts first what this page asks for.
function Request-Size {
    $script:Between = @(Get-ProgramNode $State.Found.Files $Choice $State.Found.System)
    if (-not $Shared) { return }
    foreach ($node in $Choice + $Between + @(Get-TemporaryNode $Choice $State.Found.Temporary)) {
        if ($node.Bytes -lt 0 -and (Test-Inside $node.Path "$($State.Found.System)\")) { $Shared.Urgent.Enqueue($node) }
    }
}

# The person was in another window and may have deleted or moved something there: the folders that the
# card names and the temporary files are counted again. $All: everything on the drive of Windows.
function Request-Recount([bool] $All) {
    if ($State.Page -notin 'Summary', 'End' -or $State.Trial -or -not $Live.Fit -or -not $Work) { return }
    if ($All) {
        $things = @($State.Found.Temporary.Nodes) + $Choice + $Between + @($State.Found.Programs | Where-Object { $_.Keep })
    } else { $things = @(Get-TemporaryNode $Choice $State.Found.Temporary) + @(Get-ListedKept | ForEach-Object { $_.Thing }) }
    # What needs space comes first, the small ones before the large ones. Nobody has to wait for the
    # rest. What is not counted yet has its turn anyway.
    $first = @(); $rest = @()
    foreach ($thing in $things) {
        if (-not $thing) { continue }
        if ($thing.PSObject.Properties['Bundle']) { if ($null -ne $thing.Sizes) { $first += @{ Thing = $thing; Count = 0L } }; continue }
        if ($thing.Bytes -lt 0 -or -not (Test-Inside $thing.Path "$($State.Found.System)\")) { continue }
        $counts = $(if ($thing.Kind -eq 'temporary') { $State.Found.Temporary.Keep } else { (Get-Decision $thing) -ne $false })
        if ($counts) { $first += @{ Thing = $thing; Count = $thing.Count } } else { $rest += $thing }
    }
    if (-not $first.Count -and -not $rest.Count) { return }
    $Shared.Rest = $rest.Count
    $Shared.Again = @($first | Sort-Object { $_.Count } | ForEach-Object { $_.Thing }) + $rest
    $Shared.Busy = $true
}

function Open-Program([string] $Name) { [void] (Start-Process $Name) }

function Open-Storage {
    foreach ($name in 'ms-settings:storagesense', 'cleanmgr.exe') { try { Open-Program $name; return } catch { } }
    Show-Message (T 'The storage page of Windows could not be opened. Open the settings of Windows and select "System", then "Storage".')
}

# $Package: what the package will still take from the drive of Windows.
# $Need: what the package still needs on its drive.
function Update-Fit([long] $Need) {
    if (-not $Live.Fit) { return }
    $system = $State.Found.System
    $package = $(if ($Need -and (Test-Inside $State.Target "$system\")) { $Need } else { 0L })
    $extra = @(@($State.SignIns) + @($State.Passwords) | ForEach-Object { $_.File })
    $sum, $open, $later = Get-ComingBytes $Choice $State.Found.Temporary $Between $State.Found.Programs $system ([bool] $State.Password) $extra $State.Found.Internal
    $open = $open -or ($Shared -and $Shared.Busy)
    $fit = Get-Fit (Get-RequiredRoom $sum) (Get-AvailableRoom (Get-FreeSpace "$system\") (Get-PageFileBytes $system) $package)
    $view = $Live.Fit
    $required = Get-FitText $fit.Required
    $view.Need.Text = $(if ($open) { T 'Required so far: {0}. The calculation is still in progress.' $required } else { T 'Required: {0}' $required })
    $view.Free.Text = T 'Can be made available: {0}' (Get-FitText $fit.Available)
    $view.Later.Visibility = $(if ($later) { 'Visible' } else { 'Collapsed' })
    $view.Later.Text = T 'Programs on other drives ({0}) are transferred when there is enough space. Their files remain on those drives.' (Get-SizeText $later)
    $color = $(if ($fit.Missing) { 'bad' } elseif ($open) { 'ask' } else { 'good' })
    $view.State.Text = $(if ($fit.Missing) { T 'Missing: {0}' (Get-FitText $fit.Missing) } elseif ($open) { T 'The space has been sufficient so far.' } else { T 'There is enough space.' })
    $view.State.Foreground = Get-Brush $Colors[$color]
    $view.Card.Background = Get-Brush $(switch ($color) { 'bad' { '#FDF1F0' } 'ask' { 'White' } default { '#EAF6EF' } })
    $view.Card.BorderBrush = Get-Brush $(switch ($color) { 'bad' { '#EDBDB9' } 'ask' { '#E3E6EC' } default { '#BFE0CC' } })
    $view.Count.IsEnabled = -not ($Shared -and $Shared.Busy)
    $view.Help.Visibility = $(if ($fit.Missing) { 'Visible' } else { 'Collapsed' })
    $view.Place.Visibility = $(if ($package) { 'Visible' } else { 'Collapsed' })
    $Live.Fits = -not $fit.Missing
    if ($State.Page -ne 'Summary') { return }
    $isListed = $fit.Missing -or $State.Adjusted
    $view.Large.Visibility = $(if ($isListed) { 'Visible' } else { 'Collapsed' })
    if ($isListed) { Show-FitList }
    $free = @{}
    foreach ($letter in $State.Found.Internal) { $free[$letter] = Get-FreeSpace "$letter\" }
    $rooms = @(Get-OtherRoom $free $State.Target $Need | ForEach-Object { T 'Drive {0} has {1} available.' (Get-Fixed $_.Letter) (Get-SizeText $_.Free) })
    $view.Rooms.Visibility = $(if ($rooms.Count) { 'Visible' } else { 'Collapsed' })
    $view.Rooms.Text = $rooms -join "`n"
}

# The largest folders that can be left out: on the drive of Windows, and programs on other drives.
function Get-LargeKept {
    $sum, $open = Get-TemporaryBytes $Choice
    if ($sum -ge 500MB) {
        [pscustomobject]@{ Thing = $null; Name = T 'Temporary files of programs'; Path = ''; Bytes = $sum; Keep = $State.Found.Temporary.Keep; Settings = $false }
    }
    foreach ($node in $Choice) {
        if ($node.Bytes -lt 500MB -or -not (Test-Inside $node.Path "$($State.Found.System)\")) { continue }
        [pscustomobject]@{ Thing = $node; Name = Get-NodeName $node; Path = $node.Path; Bytes = $node.Bytes; Keep = (Get-Decision $node) -ne $false; Settings = $node.Owners.Count -and -not (Test-Refused $node) }
    }
    foreach ($item in $State.Found.Programs) {
        $away = @($item.Sizes | Where-Object { $_ -and $_.Stays -and -not (Test-Later $_ $State.Found.Internal) -and ($item.Data -or $_.Kind -ne 'data') })
        $bytes = 0L
        foreach ($size in $away) { $bytes += $size.Bytes }
        if ($bytes -ge 500MB) { [pscustomobject]@{ Thing = $item; Name = $item.Name; Path = $away[0].Path; Bytes = $bytes; Keep = $item.Keep; Settings = $false } }
    }
}

function Get-ListedKept { Get-LargeKept | Sort-Object Bytes -Descending | Select-Object -First 8 }

function Show-FitList {
    $all = @(Get-ListedKept)
    # The buttons stay as they are while nothing changes, so that nobody presses beside them.
    $key = @($all | ForEach-Object { "$($_.Path)|$($_.Bytes)|$($_.Keep)" }) -join '?'
    if ($Live.Listed -ceq "+$key") { return }
    $Live.Listed = "+$key"
    $list = $Live.Fit.List
    $list.Children.Clear()
    foreach ($one in $all) {
        $name = New-Text (T '{0}, {1}' (Get-Fixed $one.Name) (Get-SizeText $one.Bytes)) 14
        if (-not $one.Thing) {
            # They have many places.
            $words = New-Stack 'Vertical' @($name, (New-Text (T 'Programs create these files again when they need them.') 12 'soft'))
            [void] $list.Children.Add((New-Line $words (New-TemporaryAnswer) (Get-Edge 0 4 0 4)))
            continue
        }
        $path = New-Text $one.Path 12 'soft'
        $path.FlowDirection = 'LeftToRight'
        if ($State.Language -eq 'ar') { $path.TextAlignment = 'Right' }
        $words = @($name, $path)
        if ($one.Settings) { $words += New-Text (T 'The data of the programs that you transfer is included separately.') 12 'soft' }
        $answer = New-Answer (T 'Keep') (T 'Leave behind') $one.Thing { Set-LargeKept $this.Tag.Item $this.Tag.Value } $one.Path
        Set-Answer $answer $one.Keep
        $answer.Margin = Get-Edge 6 0 0 0
        $show = New-Button (T 'Show in folder') 'Pill' $one.Path { Open-Place $this.Tag } $one.Path
        $show.Margin = Get-Edge 16 0 0 0
        [void] $list.Children.Add((New-Line (New-Stack 'Vertical' $words) (New-Stack 'Horizontal' @($show, $answer)) (Get-Edge 0 4 0 4)))
    }
}

function Set-LargeKept($Thing, [bool] $Value) {
    $State.Adjusted = $true
    if ($Thing.PSObject.Properties['Bundle']) { $Thing.Keep = $Value; $Thing.Decided = $true } else { Set-Decision $Thing $Value }
    Show-Page
}

function New-FitCard {
    $isEnd = $State.Page -eq 'End'
    $view = @{ Need = New-Text '' 14 'text' $true (Get-Edge 0 8 0 0); Free = New-Text '' 14; State = New-Text '' 16 'good' $true (Get-Edge 0 2 0 0) }
    $view.Place = New-Text (T 'The package will also require space on this drive. You can choose another drive for it above.') 13 'soft'
    $view.Later = New-Text '' 13 'soft' $false (Get-Edge 0 4 0 0)
    $view.List = New-Stack
    $view.Rooms = New-Text '' 13 'soft' $false (Get-Edge 0 8 0 0)
    $view.Count = New-Button (T 'Calculate again') 'Pill' $null { Request-Recount $true; $this.IsEnabled = $false }
    $view.Count.Margin = Get-Edge 8 0 0 0
    $help = @((New-Text (T 'Temporary files can be deleted on the storage page of Windows. Universal OS deletes nothing itself.') 14 'text' $false (Get-Edge 0 10 0 6)),
        (New-Stack 'Horizontal' @((New-Button (T 'Open the storage page of Windows') 'Main' $null { Open-Storage }), $view.Count)),
        (New-Text (T 'When you return to this window, the available space, the temporary files and the largest folders are calculated again. If you changed other folders, select "Calculate again".') 13 'soft' $false (Get-Edge 0 6 0 0)))
    if ($isEnd) { $help += New-Text (T 'You can also move large files to another drive. To leave something behind, create the package again.') 14 'text' $false (Get-Edge 0 6 0 0) }
    else {
        $help += New-Text (T 'You can create the package now. The replacement of Windows can start only when there is enough space.') 14 'text' $false (Get-Edge 0 8 0 0)
    }
    $view.Help = New-Stack 'Vertical' $help
    $view.Large = New-Stack 'Vertical' @((New-Text (T 'The largest folders') 15 'text' $true (Get-Edge 0 12 0 0)),
        (New-Text (T 'Leave something behind, or move it to another drive yourself. What you leave behind is not available on Universal OS.') 13 'soft' $false (Get-Edge 0 0 0 4)), $view.List, $view.Rooms)
    if ($isEnd) { $view.Large.Visibility = 'Collapsed' }
    $title = $(if ($isEnd -and $Live.Fits -eq $false) { T 'The replacement of Windows cannot start yet' } else { T 'Space on the Windows drive ({0})' (Get-Fixed $State.Found.System) })
    $about = $(if ($isEnd -and $Live.Fits -eq $false) { T 'It cannot start until the missing space is available on the Windows drive ({0}).' (Get-Fixed $State.Found.System) }
        else { T 'Universal OS is installed next to Windows first. Therefore, this drive needs space for the system and for everything that you transfer.' })
    $view.Card = New-Card (New-Stack 'Vertical' @((New-Text $title 16 'text' $true), (New-Text $about 13 'soft'), $view.Need, $view.Free, $view.State, $view.Later, $view.Place, $view.Help, $view.Large))
    $Live.Fit = $view
    return $view.Card
}

# Everything large that comes along with the programs, the largest first.
function Get-LargePiece {
    foreach ($item in $State.Found.Programs) {
        if (-not $item.Keep -or $null -eq $item.Sizes) { continue }
        foreach ($size in $item.Sizes) {
            if ($size.Bytes -lt $Large -or ($size.Stays -and -not $State.Trial) -or ($size.Kind -eq 'data' -and -not $item.Data)) { continue }
            if ($size.Locked -and -not $State.Password) { continue }
            [pscustomobject]@{ Item = $item; Size = $size; Bytes = $size.Bytes }
        }
    }
}

function Show-Space {
    $Live.Space.Children.Clear()
    $pieces = @(Get-LargePiece | Sort-Object Bytes -Descending)
    if (-not $pieces.Count) { return }
    $parts = @((New-Text (T 'What requires the most space') 16 'text' $true), (New-Text (T 'A folder that you leave out remains on the Windows drive. It is not in the package.') 13 'soft' $false (Get-Edge 0 0 0 6)))
    foreach ($piece in $pieces) {
        $path = New-Text $piece.Size.Path 12 'soft'
        $path.FlowDirection = 'LeftToRight'
        if ($State.Language -eq 'ar') { $path.TextAlignment = 'Right' }
        $words = @((New-Text (T '{0}, {1}' (Get-Fixed $piece.Item.Name) (Get-SizeText $piece.Bytes)) 14), $path)
        if ($piece.Size.Again) { $words += New-Text (T 'It can be downloaded again.') 12 'soft' }
        $left = New-Stack 'Vertical' $words
        if ($piece.Size.Piece) {
            $answer = New-Answer (T 'Include') (T 'Leave out') $piece { Set-Piece $this.Tag.Item $this.Tag.Value } $piece.Size.Path
            Set-Answer $answer ($piece.Item.Out -notcontains $piece.Size.Path)
        } else { $answer = New-Text (T 'Required') 13 'soft' }
        $answer.Margin = Get-Edge 16 0 0 0
        $parts += New-Line $left $answer (Get-Edge 0 4 0 4)
    }
    [void] $Live.Space.Children.Add((New-Card (New-Stack 'Vertical' $parts)))
}

function Set-Piece($Piece, [bool] $Value) {
    $Piece.Item.Out = @($Piece.Item.Out | Where-Object { $_ -ne $Piece.Size.Path }) + @(if (-not $Value) { $Piece.Size.Path })
    $Live.Counted = -1
    Update-Need
}

function New-Radio([string] $Text, [string] $More, [bool] $On, [scriptblock] $Click) {
    $radio = New-Object Windows.Controls.RadioButton
    $radio.Content = New-Stack 'Vertical' @((New-Text $Text 14 'text' $true), (New-Text $More 13 'soft'))
    $radio.IsChecked = $On; $radio.GroupName = 'kind'; $radio.Margin = Get-Edge 0 4 0 6
    [Windows.Automation.AutomationProperties]::SetName($radio, $Text)
    $radio.Add_Click($Click)
    return $radio
}

# Files that open an account travel only locked. Without a password this has to be decided.
function New-LockCard {
    $parts = @((New-Text (T 'Files that give access to your accounts') 16 'ask' $true))
    $parts += New-Text $(if ($State.NoLock) { T 'You chose to continue without a password. These files are not in the package, and you must sign in again.' }
        else { T 'These files are transferred only in a locked form. Choose a password, or continue without these files.' })
    $buttons = @(New-Button (T 'Choose a password') 'Main' $null { Set-Page 'Sign-ins' })
    if (-not $State.NoLock) {
        $skip = New-Button (T 'Continue without these files') 'Base' $null { $State.NoLock = $true; Show-Page }
        $skip.Margin = Get-Edge 8 0 0 0
        $buttons += $skip
    }
    $parts += New-Stack 'Horizontal' $buttons (Get-Edge 0 10 0 0)
    return New-Card (New-Stack 'Vertical' $parts) '#FFF8EB' '#EBD3A4'
}

function Show-Summary {
    $found = $State.Found
    $choice = Get-Choice
    $script:Choice = $choice
    Add-Title (T 'Review your choices') (T 'You can go back and change every choice. Nothing has been written yet.')

    # Where it goes, and whether it is a trial.
    $targets = @(Get-Target)
    if (-not $State.Target) {
        $best = $targets | Sort-Object Windows, @{ Expression = 'Free'; Descending = $true } | Select-Object -First 1
        $State.Target = $(if ($best) { $best.Path } else { "$($State.Found.System)\" })
    }
    $box = New-Object Windows.Controls.ComboBox
    $box.Padding = 7; $box.MinWidth = 320
    $entries = @($targets | ForEach-Object { @{ Path = $_.Path; Text = T 'Drive {0}, {1} available' (Get-Fixed $_.Path.Substring(0, 2)) (Get-SizeText $_.Free) } })
    if ($State.Target -notin @($targets | ForEach-Object { $_.Path })) { $entries += @{ Path = $State.Target; Text = Get-Fixed $State.Target } }
    foreach ($entry in $entries) {
        $one = New-Object Windows.Controls.ComboBoxItem
        $one.Content = $entry.Text; $one.Tag = $entry.Path
        [void] $box.Items.Add($one)
        if ($entry.Path -eq $State.Target) { $box.SelectedItem = $one }
    }
    [Windows.Automation.AutomationProperties]::SetName($box, (T 'Location of the package'))
    $box.Add_SelectionChanged({ if ($this.SelectedItem) { $State.Target = $this.SelectedItem.Tag; Update-Need } })
    $folder = New-Button (T 'Choose another folder') 'Base' $null {
        $dialog = New-Object Windows.Forms.FolderBrowserDialog
        if ($dialog.ShowDialog() -eq 'OK' -and $dialog.SelectedPath -match '^[A-Za-z]:\\') { $State.Target = $dialog.SelectedPath; Show-Page }
    }
    $folder.Margin = Get-Edge 10 0 0 0
    $Live.Need = New-Text '' 14 'text' $true (Get-Edge 0 10 0 0)
    $Live.Free = New-Text '' 14 'good'
    $real = New-Radio (T 'The actual move') (T 'Your files remain in place and are transferred from there. The package contains only programs and sign-ins.') (-not $State.Trial) { $State.Trial = $false; Show-Page }
    $trial = New-Radio (T 'A trial') (T 'The files that you chose to keep are also copied, so that you can test everything in a virtual machine.') $State.Trial { $State.Trial = $true; Show-Page }
    $parts = @((New-Text (T 'What is the purpose of this package?') 16 'text' $true), $real, $trial)
    if ($State.Trial) {
        $disk = New-Object Windows.Controls.CheckBox
        $disk.Content = New-Text (T 'Create a virtual disk (.vhdx). Windows will ask for your permission.')
        $disk.IsChecked = $State.Disk; $disk.Margin = Get-Edge 24 0 0 8
        $disk.Add_Click({ $State.Disk = [bool] $this.IsChecked })
        $parts += $disk
    }
    $parts += New-Text (T 'Location of the package') 16 'text' $true (Get-Edge 0 10 0 6)
    $parts += New-Stack 'Horizontal' @($box, $folder)
    $parts += $Live.Need, $Live.Free
    Add-Body (New-Card (New-Stack 'Vertical' $parts))
    if (-not $State.Trial) { Add-Body (New-FitCard); Request-Size }
    if (-not $State.Password) { Add-Body (New-LockCard) }
    $Live.Space = New-Stack
    Add-Body $Live.Space

    $path = { param($Node) if ($Node -is [string]) { return $Node }; "$(Get-Fixed $Node.Path)  ($(Get-SizeText $Node.Bytes))" }
    $gone = @($choice | Where-Object { (Get-Decision $_) -eq $false })
    if (-not $found.Temporary.Keep) {
        $sum, $isOpen = Get-TemporaryBytes $choice
        $gone = @("$(T 'Temporary files of programs')  ($(Get-SizeText $(if ($isOpen) { -1 } else { $sum })))") + $gone
    }
    New-List (T 'Files that are left behind') 'bad' (T 'These files will not be available on Universal OS.') $gone $path
    $open = @($choice | Where-Object { $_.Kind -eq 'files' -and $null -eq (Get-Decision $_) })
    $text = $(if ($State.Trial) { T 'These files remain in place and are not part of the trial.' } else { T 'These files are kept.' })
    New-List (T 'Files without a decision') 'ask' $text $open $path
    $plain = { param($Line) $Line }
    $states = @{ ready = @(); ask = @(); no = @() }
    foreach ($item in $found.Programs) {
        $expect, $why = Get-Expectation $item $State
        $states[$expect] += "$(Get-Fixed $item.Name): $(T $why)"
    }
    New-List (T 'Programs that require one step from you') 'ask' (T 'Most of these programs require you to sign in again.') $states.ask $plain
    New-List (T 'Programs that are not transferred') 'bad' (T 'The page "Programs" shows what replaces them.') $states.no $plain
    New-List (T 'Programs that are expected to be ready') 'good' (T 'Universal OS checks these programs again after the move.') $states.ready $plain
    Update-Need
}

# --- Writing and the end --------------------------------------------------------

function Get-DiskFile([string] $Folder) {
    $base = Join-Path $Folder $PackageName
    if (-not (Test-Path -LiteralPath "$base.vhdx")) { return "$base.vhdx" }
    $number = 2
    while (Test-Path -LiteralPath "$base $number.vhdx") { $number++ }
    return "$base $number.vhdx"
}

function Start-Writing {
    $move = @{
        Programs = $State.Found.Programs; Files = $Choice; Temporary = $State.Found.Temporary; SignIns = @($State.SignIns); System = $State.Found.System
        Passwords = @($State.Passwords); Password = $State.Password; GitHub = $State.GitHub
        User = $State.Found.User; Folder = (Join-Path $State.Target $PackageName); Trial = $State.Trial
    }
    $disk = $(if ($State.Trial -and $State.Disk) { Get-DiskFile $State.Target } else { '' })
    $State.Page = 'Writing'
    Start-Work 'Write-Thing $Move $Disk $Personal $Shared' @{ Move = $move; Disk = $disk; Personal = $State.Found.Personal }
    Show-Page
}

function Show-Writing {
    Add-Title (T 'The package is being created') (T 'Every copy is read again and compared with the original. You can continue to use the computer, but keep the programs that you transfer closed.')
    $bar = New-Object Windows.Controls.ProgressBar
    $bar.Height = 14; $bar.IsIndeterminate = $true
    $Live.Bar = $bar
    $Live.Now = New-Text '' 13 'soft'
    $Live.Now.TextWrapping = 'NoWrap'; $Live.Now.TextTrimming = 'CharacterEllipsis'
    $Live.Now.FlowDirection = 'LeftToRight'
    if ($State.Language -eq 'ar') { $Live.Now.TextAlignment = 'Right' }
    $Live.HowFar = New-Text (T 'The required space is being calculated.') 15 'text' $true (Get-Edge 0 12 0 2)
    Add-Body (New-Card (New-Stack 'Vertical' @($bar, $Live.HowFar, $Live.Now)))
    Update-Writing
}

function Update-Writing {
    if ($State.Page -ne 'Writing' -or -not $Live.Bar -or -not $Shared) { return }
    $Live.Now.Text = $Shared.Now
    if ($Shared.Stop) { $Live.HowFar.Text = T 'The process is stopping, and the incomplete package is being removed.' }
    elseif ($Shared.Total -gt 0) {
        $Live.Bar.IsIndeterminate = $false
        $Live.Bar.Value = [Math]::Min(100, 100 * $Shared.Done / $Shared.Total)
        $Live.HowFar.Text = T '{0} of {1}' (Get-SizeText $Shared.Done) (Get-SizeText $Shared.Total)
    }
}

function Show-End {
    if ($State.Error) {
        Add-Title (T 'The package was not created') (T 'Windows and your files remain unchanged.')
        $parts = @(New-Text (Get-KnownText $State.Error) 15 'bad' $true)
        if ($State.Running) {
            $parts += New-Text (T 'Some programs continue to run after their window is closed. Right-click the icon of the program next to the clock and choose to exit it. Then try again.') 14 'text' $false (Get-Edge 0 8 0 0)
            $parts += New-Text (T 'If a program cannot be closed, go back and select "No" for its data or for the program itself.') 14 'text' $false (Get-Edge 0 8 0 0)
        }
        Add-Body (New-Card (New-Stack 'Vertical' $parts))
        if (@($State.Passwords).Count) {
            Add-Body (New-Card (New-Text (T 'The files with your exported passwords are still on this computer. Delete them yourself if you do not try again.') 14 'ask') '#FFF8EB' '#EBD3A4')
        }
        return
    }
    $done = $State.Done
    Add-Title (T 'The package is ready') (T 'The package contains {0} files ({1}). Every file was read again and is identical to its original.' $done.Files (Get-SizeText $done.Bytes))
    $open = New-Stack 'Horizontal' @(New-Button (T 'Show in folder') 'Base' $done.Folder { Open-Place $this.Tag }) (Get-Edge 0 8 0 0)
    Add-Body (New-Card (New-Stack 'Vertical' @((New-Text (T 'Location of the package:') 14 'soft'), (New-Text (Get-Fixed $done.Folder) 15 'text' $true), $open)))
    if (-not $State.Trial) {
        # Asked first, because the words of the page depend on it.
        Request-Size
        [void] (New-FitCard); Update-Fit 0
        $fits = $Live.Fits
        Add-Body (New-FitCard)
        Update-Fit 0
        $Live.Fits = $fits
    }
    $todo = @($(if ($State.Trial) { T 'Connect this package to the virtual machine in which you test Universal OS.' }
        elseif ($Live.Fits -eq $false) { T 'When there is enough space on the Windows drive, start this computer from the USB drive that contains Universal OS.' }
        else { T 'Start this computer from the USB drive that contains Universal OS. The installer finds the package.' }))
    $todo += (T 'Do not sign out of your websites, and do not change the files that you keep, until the move is complete.')
    if ($State.Password) { $todo += (T 'Remember your password. Without it, nobody can open the sign-ins in the package.') }
    $todo += (T 'Do not share the package. It contains the data of your programs.')
    Add-Body (New-Card (New-Stack 'Vertical' (@(New-Text (T 'Next steps') 16 'text' $true) + @(foreach ($line in $todo) { New-Text "-  $line" 14 'text' $false (Get-Edge 0 4 0 0) }))))
    if (@(Get-PackedPassword).Count -or $State.Deleted) { Add-Body (New-DeleteCard) }
    $line = { param($One) "$(Get-Fixed $One.From): $(Get-KnownText $One.Why)" }
    New-List (T 'Items that are not in the package') 'ask' (T 'These items are still on the Windows drive.') $done.Left $line
}

# A browser that was left behind after its file was chosen has no passwords in the package.
function Get-PackedPassword {
    $ids = @(Get-SignInBrowser | ForEach-Object { $_.Id })
    $State.Passwords | Where-Object { $_ -and $_.Program -in $ids }
}

# The exported passwords lie open in Windows. They are deleted only when the person presses the button.
function New-DeleteCard {
    if (-not @(Get-PackedPassword).Count) { return New-Card (New-Text (T 'The exported files with your passwords have been deleted.') 14 'good' $true) }
    $parts = @((New-Text (T 'Delete the exported passwords') 16 'ask' $true))
    $parts += New-Text (T 'Anyone who opens these files can read your passwords. The package contains them in a locked form, so the files are no longer required.')
    foreach ($one in Get-PackedPassword) { $parts += New-Text (Get-Fixed $one.File) 13 'soft' }
    $parts += New-Stack 'Horizontal' @(New-Button (T 'Delete these files permanently') 'Main' $null { Remove-PasswordFile }) (Get-Edge 0 10 0 0)
    return New-Card (New-Stack 'Vertical' $parts) '#FFF8EB' '#EBD3A4'
}

function Remove-PasswordFile {
    $packed = @(Get-PackedPassword)
    $still = @(foreach ($one in $packed) {
        try { [IO.File]::Delete($one.File); $State.Deleted++ } catch { $one }
    })
    $State.Passwords = @($State.Passwords | Where-Object { $_ -notin $packed }) + $still
    Show-Page
    if ($still.Count) { Show-Message (T 'Some files could not be deleted. Close other programs and try again.') }
}

# --- The window -----------------------------------------------------------------

function Show-Box([string] $Text) { [void] [Windows.MessageBox]::Show($Window, $Text, (T 'Move to Universal OS')) }

# One box at a time. The timer rests meanwhile, because it would go on behind the box.
function Show-Message([string] $Text) {
    if ($Telling) { return }
    $script:Telling = $true
    if ($Timer) { $Timer.Stop() }
    try { Show-Box $Text }
    finally {
        $script:Telling = $false
        if ($Timer) { $Timer.Start() }
    }
}

# For the makers: where it happened, and nothing about the person or the files.
function Add-Log([string] $Trouble) {
    try { [IO.File]::AppendAllText($LogFile, "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))  $Trouble`r`n") } catch { }
}

function Show-Problem($Exception) {
    Add-Log (Get-Trouble $Exception)
    Show-Message (T 'An unexpected problem occurred. Windows and your files were not changed. If it occurs again, close this window and open it again.')
}

function Show-Page {
    $place = $(if ($State.Shown -eq $State.Page) { $Scroll.VerticalOffset } else { 0 })
    $State.Shown = $State.Page
    $Views.Clear()
    foreach ($name in @($Live.Keys)) { $Live[$name] = $null }
    $Body.Children.Clear()
    $isArabic = $State.Language -eq 'ar'
    $Root.FlowDirection = $(if ($isArabic) { 'RightToLeft' } else { 'LeftToRight' })
    $Window.Title = T 'Move to Universal OS'
    # Each language is named in its own letters.
    $Language.Content = $(if ($isArabic) { 'English' } else { -join [char[]] (0x0627, 0x0644, 0x0639, 0x0631, 0x0628, 0x064A, 0x0629) })

    $Steps.Children.Clear()
    $at = [Array]::IndexOf($Pages, $State.Page)
    if ($at -lt 0) { $at = $Pages.Count }
    for ($i = 0; $i -lt $Pages.Count; $i++) {
        $step = New-Text "$($i + 1)  $(T $Pages[$i])" 14 $(if ($i -eq $at) { 'text' } else { 'soft' }) ($i -eq $at) (Get-Edge 0 0 22 0)
        [void] $Steps.Children.Add($step)
    }
    switch ($State.Page) {
        'Welcome' { Show-Welcome }
        'Files' { Show-Files }
        'Programs' { Show-Programs }
        'Sign-ins' { Show-SignIns }
        'Summary' { Show-Summary }
        'Writing' { Show-Writing }
        'End' { Show-End }
    }
    $Back.Content = T 'Back'
    $Back.Visibility = $(if ($State.Page -in 'Welcome', 'Writing' -or ($State.Page -eq 'End' -and -not $State.Error)) { 'Collapsed' } else { 'Visible' })
    $Next.Content = switch ($State.Page) {
        'Summary' { T 'Create the package' }
        'Writing' { T 'Stop' }
        'End' { if ($State.Error) { T 'Try again' } else { T 'Close' } }
        default { if ($State.Failed) { T 'Try again' } else { T 'Next' } }
    }
    if ($State.Page -ne 'Summary') { $Next.IsEnabled = $State.Failed -or [bool] $State.Found }
    $Foot.Text = $(if ($State.Page -eq 'End' -and -not $State.Error) { '' } else { T 'Nothing in Windows is changed.' })
    $Scroll.ScrollToVerticalOffset($place)
}

function Set-Page([string] $Page) {
    if ($State.Page -eq 'End' -and $Page -eq 'Summary') { Start-Counting }
    $State.Page = $Page
    Show-Page
}

function Step-Next {
    if ($State.Failed) { $State.Failed = $false; Start-Looking; Show-Page; return }
    switch ($State.Page) {
        'Summary' { Start-Writing }
        'Writing' { $Shared.Stop = $true; $Next.IsEnabled = $false }
        'End' { if ($State.Error) { Set-Page 'Summary' } else { $Window.Close() } }
        default { Set-Page $Pages[[Array]::IndexOf($Pages, $State.Page) + 1] }
    }
}

function Step-Back {
    if ($State.Page -eq 'End') { Set-Page 'Summary'; return }
    Set-Page $Pages[[Array]::IndexOf($Pages, $State.Page) - 1]
}

# Looks several times a second at what the work next to the window has done.
# Working out the space takes a moment, so it is done only when something changed, and not all the time.
function Test-Changed {
    if ($Live.Worked -and ([DateTime]::UtcNow - $Live.Worked).TotalSeconds -lt 2) { return $false }
    $system = $State.Found.System
    $target = $(if ($State.Target) { Get-FreeSpace $State.Target })
    $now = "$($Shared.Step)|$($Shared.Busy)|$($Shared.Counted)|$(Get-FreeSpace "$system\")|$(Get-PageFileBytes $system)|$target|$(@($State.Found.Internal | ForEach-Object { Get-FreeSpace "$_\" }) -join ',')"
    if ($Live.Stamp -ceq $now) { return $false }
    $Live.Stamp = $now; $Live.Worked = [DateTime]::UtcNow
    return $true
}

function Update-Window {
    if ($Check -and $Check.Handle.IsCompleted) { Complete-Check; return }
    if (-not $Work) { return }
    if ($Shared.Finished) {
        $result = $Shared.Result; $problem = $Shared.Error; $trouble = $Shared.Trouble
        Stop-Work
        if ($State.Page -eq 'Writing') {
            if ($problem -eq 'Stopped.') { Start-Counting; $State.Page = 'Summary' }
            else {
                $State.Done = $result; $State.Page = 'End'; $State.Error = $null
                $State.Running = "$problem" -like 'Close these programs first*'
                if ($problem) {
                    $State.Error = $problem
                    if (-not (Get-KnownText $problem)) {
                        Add-Log $trouble
                        $State.Error = 'The package could not be created because of an unexpected problem.'
                    }
                }
            }
            # The last page says whether there is room, also after something was deleted.
            if ($State.Page -eq 'End' -and -not $problem -and -not $State.Trial) { Start-Counting }
            Show-Page
        } elseif (-not $State.Found) {
            $State.Failed = [bool] $problem
            if ($problem) { Add-Log $trouble } else { $State.Found = $result; Start-Counting }
            Show-Page
        }
        return
    }
    if ($State.Page -eq 'Writing') { Update-Writing; return }
    if ($State.Page -eq 'Summary') { if (Test-Changed) { Update-Need }; return }
    if ($State.Page -eq 'End') {
        if (-not $State.Found -or -not (Test-Changed)) { return }
        $fits = $Live.Fits
        Update-Fit 0
        # The next steps depend on it.
        if ($fits -ne $Live.Fits) { Show-Page }
        return
    }
    if ($Live.Temporary) {
        # The largest ones come first as soon as the sizes on the drive of Windows are known.
        if (-not $Live.Sorted -and $Shared.Near) { Show-Page; return }
        if (Test-Changed) { $Live.Temporary.Text = Get-TemporaryText $State.Found.Files; Update-Group }
    }
    foreach ($view in @($Views.Values)) {
        if ($view.Counted) { continue }
        $known = $(if ($view.ContainsKey('Node')) { $view.Node.Bytes -ge 0 } else { $null -ne $view.Item.Sizes })
        if (-not $known) { continue }
        $view.Counted = $true
        if ($view.ContainsKey('Node')) { Update-NodeView $view } else { Update-ProgramView $view }
    }
}

# The window with everything that it listens to. Open-MoveWindow shows it.
function New-MoveWindow {
    $script:Window = [Windows.Markup.XamlReader]::Parse($Look)
    foreach ($name in 'Root', 'Language', 'Steps', 'Scroll', 'Body', 'Next', 'Back', 'Foot') {
        Set-Variable -Scope Script -Name $name -Value $Window.FindName($name)
    }
    $Language.Add_Click({ $State.Language = $(if ($State.Language -eq 'ar') { 'en' } else { 'ar' }); Show-Page })
    $Next.Add_Click({ Step-Next })
    $Back.Add_Click({ Step-Back })
    $Window.Dispatcher.Add_UnhandledException({
        param($From, $What)
        $What.Handled = $true
        Show-Problem $What.Exception
    })
    $Window.Add_Closing({
        param($From, $What)
        if ($State.Page -ne 'Writing') { return }
        $What.Cancel = $true
        Show-Message (T 'The package is still being created. Select Stop first.')
    })
    $Window.Add_Deactivated({ $script:Away = $true })
    $Window.Add_Activated({ if ($Away) { $script:Away = $false; Request-Recount } })
    $script:Timer = New-Object Windows.Threading.DispatcherTimer
    $Timer.Interval = [TimeSpan]::FromMilliseconds(300)
    $Timer.Add_Tick({ Update-Window })
}

if ($NoShow) { return }

try {
    New-MoveWindow
    Show-Page
    Start-Looking
    $Timer.Start()
    [void] $Window.ShowDialog()
} catch {
    Add-Log (Get-Trouble $_)
    [void] [Windows.MessageBox]::Show((T 'The program could not start. Nothing was changed.'), (T 'Move to Universal OS'))
} finally {
    if ($Timer) { $Timer.Stop() }
    Stop-Check
    Stop-Work
}
