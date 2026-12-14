# 0.60 (Day 2 #2): Orbit's own update window. Orbit copies this script next to the downloaded installer, starts it,
# and quits; this window waits for Orbit to close, runs the installer silently (/S, so the Windows installer box
# never shows), shows the progress, and opens Orbit again. If anything fails, it opens the old Orbit as it was.
# testSeconds N (in the settings) pretends the install takes N seconds instead of running the installer, and snapshot
# (a file path) saves a picture of this window only (tests only).
# Orbit starts it through Windows (WMI), not as its own child, so closing Orbit doesn't close this window; its
# settings come in a JSON file (-Settings) so no paths need quoting on the command line.
param([Parameter(Mandatory = $true)][string]$Settings)
$ErrorActionPreference = 'Stop'
$run = Get-Content -LiteralPath $Settings -Raw -Encoding UTF8 | ConvertFrom-Json
$Installer = [string]$run.installer; $Version = [string]$run.version; $App = [string]$run.app; $AppArgs = [string]$run.appArgs
$WaitPid = [int]$run.waitPid; $Logo = [string]$run.logo; $Log = [string]$run.log
$TestSeconds = [int]$run.testSeconds; $Snapshot = [string]$run.snapshot
function Note([string]$text) {
  if ($Log) { Add-Content -LiteralPath $Log -Value ("{0:HH:mm:ss.fff} {1}" -f (Get-Date), $text) -Encoding UTF8 }
}
function Open-Orbit {
  Note 'opening Orbit'
  if ($run.profile) { $env:NEXUS_PROFILE_DIR = [string]$run.profile }
  if ($AppArgs) { Start-Process -FilePath $App -ArgumentList $AppArgs -PassThru } else { Start-Process -FilePath $App -PassThru }
}

# 0.71.2: puts the verified new app.asar in place of the old one, which is kept as app.asar.previous. The copy goes next
# to the old file first, then Windows swaps the two in one step, so a failure never leaves half a file. Orbit's other
# processes may hold the file for a moment after it closes: it tries for about 10 s. If it can't, the old app stays
# and the next update uses the installer (failedFile names the version).
function Swap-App {
  $target = [string]$run.target; $next = [string]$run.patch
  $staged = "$target.new"; $backup = "$target.previous"
  # The file Orbit unpacked and checked is still the one it handed over (it sat in the user's folder meanwhile).
  $tries = 20
  if ((Get-FileHash -LiteralPath $next -Algorithm SHA256).Hash -ne ([string]$run.patchSha256).ToUpperInvariant()) {
    Note 'app patch changed after Orbit checked it: not used'
    $tries = 0
  }
  for ($try = 1; $try -le $tries; $try++) {
    try {
      [IO.File]::Copy($next, $staged, $true)
      [IO.File]::Replace($staged, $target, $backup)
      Remove-Item -LiteralPath $next -Force -ErrorAction SilentlyContinue
      Note 'app patch in'
      if ($run.startedFile) { Remove-Item -LiteralPath ([string]$run.startedFile) -Force -ErrorAction SilentlyContinue }
      return $true
    } catch {
      Note "app patch try $try failed: $_"
      Start-Sleep -Milliseconds 500
    }
  }
  Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
  if ($run.failedFile) { Set-Content -LiteralPath ([string]$run.failedFile) -Value $Version -Encoding UTF8 }
  return $false
}

$state = @{ phase = 'waiting'; started = $null; process = $null; ok = $false; shownAt = Get-Date; doneAt = $null; failed = $false }
function Step {
  switch ($state.phase) {
    'waiting' {
      # Orbit must be gone before its files can be replaced (at most 20 s).
      $alive = $WaitPid -and (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)
      if (-not $alive -or ((Get-Date) - $state.shownAt).TotalSeconds -gt 20) {
        $state.started = Get-Date
        if ($run.patch) {
          # 0.71.2: an app patch - swap in the new app.asar (a few MB), no installer.
          $state.ok = Swap-App
          $state.phase = 'done'
          $state.doneAt = Get-Date
          return
        }
        if ($TestSeconds -gt 0) { Note "test install for $TestSeconds s" }
        else {
          Note "running $Installer"
          $state.process = Start-Process -FilePath $Installer -ArgumentList '/S', '--updated' -PassThru
        }
        $state.phase = 'installing'
      }
    }
    'installing' {
      $finished = if ($TestSeconds -gt 0) { ((Get-Date) - $state.started).TotalSeconds -ge $TestSeconds } else { $state.process.HasExited }
      if ($finished) {
        $state.ok = ($TestSeconds -gt 0) -or ($state.process.ExitCode -eq 0)
        Note ("installer finished, ok={0}" -f $state.ok)
        $state.phase = 'done'
        $state.doneAt = Get-Date
      }
    }
  }
}
function Progress {
  if ($state.phase -eq 'waiting') { return 0.03 }
  if ($state.phase -eq 'done') { return $(if ($state.ok) { 1 } else { 0 }) }
  # The installer doesn't report its progress: ease towards 92 % (about 20 s), then finish when it's done.
  $seconds = ((Get-Date) - $state.started).TotalSeconds
  return 0.05 + 0.87 * (1 - [Math]::Exp(-$seconds / 7))
}

try {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
  [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Updating Orbit" Width="380" Height="232" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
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
      <TextBlock x:Name="HintText" Margin="0,6,0,0" Foreground="#8A8F98" FontFamily="Segoe UI" FontSize="12" HorizontalAlignment="Center" Text="Orbit opens again by itself"/>
    </StackPanel>
  </Border>
</Window>
"@
  $window = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
  $title = $window.FindName('TitleText'); $fill = $window.FindName('Fill'); $percent = $window.FindName('PercentText'); $hint = $window.FindName('HintText')
  $title.Text = "Updating Orbit to $Version"
  if ($Logo -and (Test-Path -LiteralPath $Logo)) {
    $window.FindName('LogoImage').Source = New-Object System.Windows.Media.Imaging.BitmapImage (New-Object System.Uri $Logo)
  }
  # 0.61.3: no click-to-drag - DragMove throws when the click is handled after the button is already up (the timer
  # keeps the window busy), which closed the window ("it crashes when I click it").
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(100)
  $timer.Add_Tick({
    try { Step } catch { Note "step failed: $_"; $state.phase = 'done'; $state.ok = $false; $state.doneAt = Get-Date }
    # 0.61.3: on top only while it appears, so it is not hidden behind other windows, then like any window.
    if ($window.Topmost -and ((Get-Date) - $state.shownAt).TotalSeconds -ge 3) { $window.Topmost = $false }
    $value = Progress
    $fill.Width = [Math]::Max(0, 322 * $value)
    $percent.Text = '{0:0} %' -f ($value * 100)
    if ($Snapshot -and $state.phase -eq 'installing' -and ((Get-Date) - $state.started).TotalSeconds -ge 2.5) {
      $bitmap = New-Object System.Windows.Media.Imaging.RenderTargetBitmap ([int]$window.ActualWidth), ([int]$window.ActualHeight), 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
      $bitmap.Render($window)
      $encoder = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
      $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
      $stream = [System.IO.File]::Create($Snapshot); $encoder.Save($stream); $stream.Close()
      $Snapshot = ''
    }
    if ($state.phase -eq 'done') {
      if ($state.ok) { $title.Text = 'Orbit is updated'; $hint.Text = 'Opening Orbit...' }
      elseif (-not $state.failed) { $state.failed = $true; $title.Text = "The update didn't go in"; $hint.Text = 'Orbit opens as it was. Try again later.' }
      $wait = if ($state.ok) { 0.7 } else { 3 }
      if (((Get-Date) - $state.doneAt).TotalSeconds -ge $wait) { $timer.Stop(); $window.Close() }
    }
  })
  $window.Add_ContentRendered({ $timer.Start() })
  Note 'window shown'
  [void]$window.ShowDialog()
} catch {
  # No window possible: still update, quietly.
  Note "window failed: $_"
  while ($state.phase -ne 'done') { Step; Start-Sleep -Milliseconds 200 }
}
$orbit = try { Open-Orbit } catch { Note "opening Orbit failed: $_"; $null }

# 0.71.2: a patched Orbit says it started (startedFile holds its version once it has run 10 s). If it closes before
# that, the patch broke it: the old app goes back, the next update uses the installer, and the old Orbit opens.
function Started { (Test-Path -LiteralPath $run.startedFile) -and ((Get-Content -LiteralPath $run.startedFile -Raw).Trim() -eq $Version) }
if ($run.patch -and $state.ok -and $run.startedFile) {
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and $orbit -and -not $orbit.HasExited -and -not (Started)) { Start-Sleep -Milliseconds 500 }
  if (Started) { Note 'the patched Orbit started' }
  elseif ($orbit -and -not $orbit.HasExited) { Note 'the patched Orbit is still starting; left as it is' }
  else {
    Note 'the patched Orbit closed before it started: putting the old app back'
    try {
      $target = [string]$run.target
      # [NullString]: PowerShell would pass $null as "" (no backup of the broken one).
      [IO.File]::Replace("$target.previous", $target, [NullString]::Value)
      Set-Content -LiteralPath ([string]$run.failedFile) -Value $Version -Encoding UTF8
      [void](Open-Orbit)
    } catch { Note "putting the old app back failed: $_" }
  }
}
