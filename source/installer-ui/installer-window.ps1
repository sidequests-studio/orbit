# 0.60 bugs (#6): Orbit's own install window (the update window's design, electron/updater-window.ps1). The Orbit
# installer starts it from installer.nsh and then installs quietly, so the Windows installer box never shows; this
# window shows the progress until the installer (-WaitPid) is done, then closes (the installer opens Orbit). The
# installer writes 'installed' next to this script when the install went in; without it the window says it failed.
# -TestSeconds N pretends the install takes N seconds and -Snapshot <file> saves a picture of the window (tests only).
# Keep this file plain ASCII: Windows PowerShell 5.1 reads it without a BOM in the old code page.
param(
  [int]$WaitPid = 0,
  [string]$App = '',
  [string]$Version = '',
  [int]$TestSeconds = 0,
  [string]$Snapshot = ''
)
$ErrorActionPreference = 'Stop'
$Logo = Join-Path $PSScriptRoot 'orbit.png'
$state = @{ started = Get-Date; done = $false; doneAt = $null; ok = $false }
$Marker = Join-Path $PSScriptRoot 'installed'
function Installing {
  if ($TestSeconds -gt 0) { return ((Get-Date) - $state.started).TotalSeconds -lt $TestSeconds }
  # Never more than 10 minutes, whatever happens to the installer's process.
  if (((Get-Date) - $state.started).TotalMinutes -ge 10) { return $false }
  return [bool]($WaitPid -and (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue))
}
function Finish {
  $state.done = $true
  $state.doneAt = Get-Date
  $state.ok = ($TestSeconds -gt 0) -or (Test-Path -LiteralPath $Marker)
}
# An Orbit that's open now is closed by the installer: say so.
$closing = $false
try { $closing = [bool]($App -and (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $App })) } catch { }

try {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
  [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Installing Orbit" Width="380" Height="232" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" WindowStartupLocation="CenterScreen" Topmost="True" ShowInTaskbar="True">
  <Border CornerRadius="20" Background="#101115" BorderBrush="#262931" BorderThickness="1" Padding="28,24,28,22">
    <Border.Effect><DropShadowEffect BlurRadius="28" ShadowDepth="0" Opacity="0.55" Color="#000000"/></Border.Effect>
    <StackPanel>
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Center">
        <Image x:Name="LogoImage" Width="30" Height="30" Margin="0,0,10,0" RenderOptions.BitmapScalingMode="HighQuality"/>
        <TextBlock Text="Orbit" Foreground="#F3F4F6" FontFamily="Segoe UI" FontSize="22" FontWeight="Bold" VerticalAlignment="Center"/>
      </StackPanel>
      <TextBlock x:Name="TitleText" Margin="0,22,0,12" Foreground="#F3F4F6" FontFamily="Segoe UI" FontSize="15" FontWeight="SemiBold" HorizontalAlignment="Center"/>
      <Grid Height="8">
        <Border CornerRadius="4" Background="#23262D"/>
        <Border x:Name="Fill" CornerRadius="4" HorizontalAlignment="Left" Width="0">
          <Border.Background>
            <LinearGradientBrush StartPoint="0,0" EndPoint="1,0"><GradientStop Color="#C4F24A" Offset="0"/><GradientStop Color="#5EEAD4" Offset="1"/></LinearGradientBrush>
          </Border.Background>
        </Border>
      </Grid>
      <TextBlock x:Name="PercentText" Margin="0,8,0,0" Foreground="#C4F24A" FontFamily="Segoe UI" FontSize="12" FontWeight="SemiBold" HorizontalAlignment="Right"/>
      <TextBlock x:Name="HintText" Margin="0,6,0,0" Foreground="#8A8F98" FontFamily="Segoe UI" FontSize="12" HorizontalAlignment="Center"/>
    </StackPanel>
  </Border>
</Window>
"@
  $window = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
  $title = $window.FindName('TitleText'); $fill = $window.FindName('Fill'); $percent = $window.FindName('PercentText'); $hint = $window.FindName('HintText')
  $title.Text = if ($Version -match '^[0-9.a-z-]{1,32}$') { "Installing Orbit $Version" } else { 'Installing Orbit' }
  $hint.Text = if ($closing) { 'Closing Orbit to update it - it opens again by itself' } else { "Orbit opens by itself when it's ready" }
  if (Test-Path -LiteralPath $Logo) {
    $image = New-Object System.Windows.Media.Imaging.BitmapImage
    $image.BeginInit(); $image.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $image.UriSource = New-Object System.Uri $Logo; $image.EndInit()
    $window.FindName('LogoImage').Source = $image
  }
  # 0.61.3: no click-to-drag - DragMove throws when the click is handled after the button is already up (the timer
  # keeps the window busy), which closed the window ("it crashes when I click it").
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(100)
  $timer.Add_Tick({
    try { if (-not $state.done -and -not (Installing)) { Finish } } catch { Finish }
    # The installer doesn't report its progress: ease towards 92 % (about 20 s), then finish when it's done.
    $seconds = ((Get-Date) - $state.started).TotalSeconds
    # On top while it appears, then like any window (so a question from Windows is never hidden under it).
    if ($window.Topmost -and $seconds -ge 3) { $window.Topmost = $false }
    $value = if ($state.done) { if ($state.ok) { 1 } else { 0 } } else { 0.04 + 0.88 * (1 - [Math]::Exp(-$seconds / 7)) }
    $fill.Width = [Math]::Max(0, 322 * $value)
    $percent.Text = '{0:0} %' -f ($value * 100)
    if ($Snapshot -and $seconds -ge 2.5) {
      $bitmap = New-Object System.Windows.Media.Imaging.RenderTargetBitmap ([int]$window.ActualWidth), ([int]$window.ActualHeight), 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
      $bitmap.Render($window)
      $encoder = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
      $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
      $stream = [System.IO.File]::Create($Snapshot); $encoder.Save($stream); $stream.Close()
      $Snapshot = ''
    }
    if ($state.done) {
      if ($state.ok) { $title.Text = 'Orbit is installed'; $hint.Text = 'Opening Orbit...' }
      else { $title.Text = "Orbit didn't install"; $hint.Text = 'Run the installer again.' }
      $wait = if ($state.ok) { 1.2 } else { 4 }
      if (((Get-Date) - $state.doneAt).TotalSeconds -ge $wait) { $timer.Stop(); $window.Close() }
    }
  })
  $window.Add_ContentRendered({ $timer.Start() })
  [void]$window.ShowDialog()
} catch {
  # No window possible: the install goes on without it.
}
# The window's own folder in TEMP (made by the installer, named like 'nsa1B2C.tmp') goes away with it.
$folder = Split-Path -Leaf $PSScriptRoot
$parent = Split-Path -Parent $PSScriptRoot
if ($folder -like 'ns*.tmp' -and $parent.TrimEnd('\') -ieq [System.IO.Path]::GetTempPath().TrimEnd('\')) {
  Remove-Item -LiteralPath $PSScriptRoot -Recurse -Force -ErrorAction SilentlyContinue
}
