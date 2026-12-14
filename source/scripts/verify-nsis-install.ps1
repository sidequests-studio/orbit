<#
.SYNOPSIS
  Guarded install/uninstall check for a freshly built Orbit NSIS installer.
.DESCRIPTION
  Dry-run by default. -Execute installs only into a new temporary directory, checks
  packaged files and the uninstall registration, then runs that installation's own
  uninstaller. It refuses to begin if registry entries, standard install/data folders,
  shortcuts, or a process of any existing install already exist, under the current
  Orbit names or the Nexus names used before 0.50.0 (package name nexus-local and
  appId app.nexus.local are unchanged). It never deletes existing user files or
  registry keys directly. Any unexpected leftovers are preserved for inspection
  instead of being removed by this script.
.EXAMPLE
  $version = (Get-Content -LiteralPath '.\package.json' -Raw | ConvertFrom-Json).version
  $installer = ".\release\Orbit Setup $version.exe"
  $sha = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  .\scripts\verify-nsis-install.ps1 -InstallerPath $installer -ExpectedSha256 $sha
  # After reviewing the preflight and the newly built installer:
  .\scripts\verify-nsis-install.ps1 -InstallerPath $installer -ExpectedSha256 $sha -Execute
#>
param(
  [Parameter(Mandatory = $true)] [string] $InstallerPath,
  [Parameter(Mandatory = $true)] [ValidatePattern('^[a-fA-F0-9]{64}$')] [string] $ExpectedSha256,
  [switch] $Execute
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This check requires Windows.' }

function Get-StringProperty($item, [string] $name) {
  $property = $item.PSObject.Properties[$name]
  if ($null -eq $property -or $null -eq $property.Value) { return '' }
  return [string] $property.Value
}

function Get-OrbitUninstallEntries {
  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    Get-ItemProperty -Path (Join-Path $root '*') -ErrorAction SilentlyContinue |
      Where-Object {
        (Get-StringProperty $_ 'PSChildName') -match '(?i)Nexus|Orbit' -or
        (Get-StringProperty $_ 'DisplayName') -match '(?i)Nexus|Orbit' -or
        (Get-StringProperty $_ 'InstallLocation') -match '(?i)[\\/](?:Nexus|Orbit|nexus-local)(?:[\\/]|$)' -or
        (Get-StringProperty $_ 'UninstallString') -match '(?i)Nexus|Orbit'
      }
  }
}

function Get-OrbitFootprints {
  foreach ($entry in @(Get-OrbitUninstallEntries)) {
    "registry: $(Get-StringProperty $entry 'PSPath') [$(Get-StringProperty $entry 'DisplayName')]"
  }

  # The real per-user install and data folders follow the package name, not the product name.
  $folders = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\nexus-local'),
    (Join-Path $env:LOCALAPPDATA 'nexus-local'),
    (Join-Path $env:APPDATA 'nexus-local')
  )
  foreach ($name in @('Nexus', 'Orbit')) {
    $folders += Join-Path $env:LOCALAPPDATA "Programs\$name"
    $folders += Join-Path $env:LOCALAPPDATA $name
    $folders += Join-Path $env:APPDATA $name
    $folders += Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$name"
    if ($env:ProgramFiles) { $folders += Join-Path $env:ProgramFiles $name }
    if (${env:ProgramFiles(x86)}) { $folders += Join-Path ${env:ProgramFiles(x86)} $name }
    if ($env:ProgramData) { $folders += Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\$name" }
  }
  foreach ($folder in ($folders | Sort-Object -Unique)) {
    if (Test-Path -LiteralPath $folder) { "folder: $folder" }
  }

  $shortcutFolders = @(
    [Environment]::GetFolderPath('Desktop'),
    [Environment]::GetFolderPath('CommonDesktopDirectory'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
  )
  if ($env:ProgramData) { $shortcutFolders += Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs' }
  foreach ($folder in ($shortcutFolders | Where-Object { $_ } | Sort-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $folder)) { continue }
    foreach ($shortcut in @(Get-ChildItem -LiteralPath $folder -File -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(?:Nexus|Orbit)' })) {
      "shortcut: $($shortcut.FullName)"
    }
  }

  foreach ($process in @(Get-Process -Name Nexus, Orbit -ErrorAction SilentlyContinue)) {
    "process: $($process.ProcessName) PID $($process.Id)"
  }
}

function Assert-NoPreexistingOrbit {
  $footprints = @(Get-OrbitFootprints)
  if ($footprints.Count) {
    throw "Existing Orbit (or older Nexus) footprint detected; refusing to install or uninstall anything:`n$($footprints -join "`n")"
  }
}

function Get-TemporaryLiveKitProcesses {
  param([Parameter(Mandatory = $true)] [string] $InstallRoot)

  $prefix = [IO.Path]::GetFullPath($InstallRoot).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
  foreach ($process in @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'livekit-server.exe'" -ErrorAction Stop)) {
    $executable = Get-StringProperty $process 'ExecutablePath'
    if (-not $executable) { continue }
    try { $fullPath = [IO.Path]::GetFullPath($executable) }
    catch { continue }
    if ($fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
      "process: livekit-server.exe PID $($process.ProcessId) from $fullPath"
    }
  }
}

$installer = (Resolve-Path -LiteralPath $InstallerPath).ProviderPath
if (-not [IO.Path]::IsPathRooted($installer) -or -not (Test-Path -LiteralPath $installer -PathType Leaf)) {
  throw 'InstallerPath must identify an existing installer file.'
}
if ([IO.Path]::GetFileName($installer) -notmatch '^Orbit Setup .+\.exe$') {
  throw 'Expected a newly built Orbit Setup .exe installer.'
}
$actualSha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
if ($actualSha256 -ine $ExpectedSha256) { throw 'Installer SHA-256 does not match ExpectedSha256.' }

Assert-NoPreexistingOrbit
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
$testRoot = [IO.Path]::GetFullPath((Join-Path $tempParent ('OrbitNsis-' +[guid]::NewGuid().ToString('N'))))
$installDir = Join-Path $testRoot 'installed'
$dataDir = Join-Path $testRoot 'data'
$profileDir = Join-Path $testRoot 'profile'
if (-not $testRoot.StartsWith($tempParent + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Temporary install path escaped the Windows temporary directory.'
}

Write-Output "Installer: $installer"
Write-Output "SHA-256: $actualSha256"
Write-Output "Temporary installation: $installDir"
Write-Output "Reserved app data/profile paths: $dataDir ; $profileDir"
Write-Output 'Expected temporary side effects: an HKCU uninstall entry and Orbit desktop/Start Menu shortcuts. The installer inherits temporary app-data/profile paths if it starts the app.'
if (-not $Execute) {
  Write-Output 'Preflight passed. Nothing was installed or changed. Supply -Execute only for the freshly built installer.'
  return
}

# Repeat the guard immediately before making changes. A partial failure leaves all
# evidence intact so the caller can inspect it; this script does not guess what to delete.
Assert-NoPreexistingOrbit
if (Test-Path -LiteralPath $testRoot) { throw 'The unique temporary test directory already exists.' }
[void](New-Item -ItemType Directory -Path $testRoot)
$marker = Join-Path $testRoot '.nexus-installer-test'
Set-Content -LiteralPath $marker -Value $actualSha256 -NoNewline
Write-Output 'Installing into the temporary directory...'
$priorDataDir = $env:NEXUS_DATA_DIR
$priorProfileDir = $env:NEXUS_PROFILE_DIR
try {
  $env:NEXUS_DATA_DIR = $dataDir
  $env:NEXUS_PROFILE_DIR = $profileDir
  $installed = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$installDir") -PassThru -Wait -WindowStyle Hidden
} finally {
  if ($null -eq $priorDataDir) { Remove-Item Env:NEXUS_DATA_DIR -ErrorAction SilentlyContinue }
  else { $env:NEXUS_DATA_DIR = $priorDataDir }
  if ($null -eq $priorProfileDir) { Remove-Item Env:NEXUS_PROFILE_DIR -ErrorAction SilentlyContinue }
  else { $env:NEXUS_PROFILE_DIR = $priorProfileDir }
}
if ($installed.ExitCode -ne 0) { throw "Installer failed with exit code $($installed.ExitCode). Test artifacts remain at $testRoot" }

if (-not (Test-Path -LiteralPath $installDir -PathType Container)) {
  throw "Installer ignored the temporary installation directory. Inspect standard install locations; no automatic cleanup was attempted. Test root: $testRoot"
}
$installItem = Get-Item -LiteralPath $installDir
if ($installItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw "Installed path is a reparse point; refusing to run an uninstaller. Test root: $testRoot"
}
$resolvedInstall = (Resolve-Path -LiteralPath $installDir).ProviderPath
if (-not $resolvedInstall.StartsWith($testRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Installed path escaped the temporary test root. Test root: $testRoot"
}

$appExe = Join-Path $installDir 'Orbit.exe'
$appAsar = Join-Path $installDir 'resources\app.asar'
$mediaExe = Join-Path $installDir 'resources\livekit\livekit-server.exe'
$mediaLicense = Join-Path $installDir 'resources\livekit\LICENSE'
foreach ($file in @($appExe, $appAsar, $mediaExe, $mediaLicense)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing packaged file: $file. Test root: $testRoot" }
}
$expectedMediaSha256 = '951f9466cd4450b3c3c7f1a5830a05a9bb97cc11d93cf1be9ebcd3b47cc316d1'
if ((Get-FileHash -LiteralPath $mediaExe -Algorithm SHA256).Hash -ine $expectedMediaSha256) {
  throw "Packaged LiveKit executable differs from the pinned release. Test root: $testRoot"
}

$entries = @(Get-OrbitUninstallEntries)
if ($entries.Count -ne 1) { throw "Expected one new Orbit uninstall entry, found $($entries.Count). Test root: $testRoot" }
$registryPath = Get-StringProperty $entries[0] 'PSPath'
if ($registryPath -notmatch '(?i)HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\') {
  throw "Orbit uninstall entry is not registered under HKCU: $registryPath. Test root: $testRoot"
}
$recordedPath = Get-StringProperty $entries[0] 'InstallLocation'
if (-not $recordedPath) { throw "Orbit uninstall entry has no InstallLocation. Test root: $testRoot" }
$registeredLocation = [IO.Path]::GetFullPath($recordedPath).TrimEnd([IO.Path]::DirectorySeparatorChar)
if ($registeredLocation -ine [IO.Path]::GetFullPath($installDir).TrimEnd([IO.Path]::DirectorySeparatorChar)) {
  throw "Uninstall registration points outside the temporary installation: $registeredLocation. Test root: $testRoot"
}
$uninstallers = @(Get-ChildItem -LiteralPath $installDir -File -Filter '*uninstall*.exe')
if ($uninstallers.Count -ne 1) { throw "Expected one local uninstaller, found $($uninstallers.Count). Test root: $testRoot" }
$uninstaller = $uninstallers[0].FullName
if (-not $uninstaller.StartsWith($resolvedInstall + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Uninstaller path escaped the temporary installation. Test root: $testRoot"
}

Write-Output "Installed files and HKCU uninstall registration verified. Running $uninstaller /S ..."
$uninstalled = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru -Wait -WindowStyle Hidden
if ($uninstalled.ExitCode -ne 0) { throw "Uninstaller failed with exit code $($uninstalled.ExitCode). Test root: $testRoot" }
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ([DateTime]::UtcNow -lt $deadline -and ((Test-Path -LiteralPath $installDir) -or @(Get-OrbitUninstallEntries).Count)) {
  Start-Sleep -Milliseconds 250
}
$leftovers = @(Get-OrbitFootprints)
$leftovers += @(Get-TemporaryLiveKitProcesses -InstallRoot $resolvedInstall)
if (Test-Path -LiteralPath $installDir) { $leftovers += "folder: $installDir" }
if ($leftovers.Count) {
  throw "Uninstall left Orbit files, registry entries, shortcuts, or processes; no cleanup was attempted:`n$($leftovers -join "`n")`nTest root: $testRoot"
}
$otherFiles = @(Get-ChildItem -LiteralPath $testRoot -Force | Where-Object { $_.FullName -ne $marker })
if ($otherFiles.Count) {
  throw "Uninstall succeeded but test files remain at $testRoot. They were preserved for inspection."
}
Remove-Item -LiteralPath $marker -Force
Remove-Item -LiteralPath $testRoot -Force
Write-Output 'PASS: isolated install, packaged media, uninstall registration, and uninstall cleanup verified.'
