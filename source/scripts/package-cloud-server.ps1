param(
  [string]$OutputPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
if (-not $OutputPath) {
  $OutputPath = Join-Path (Split-Path -Parent $projectRoot) "Orbit-$($package.version)-cloud-server.zip"
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $OutputPath) {
  throw "Cloud server archive already exists: $OutputPath"
}

$requiredFiles = @(
  'package.json', 'branding.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'README.md', 'ROADMAP.md',
  'dist/index.html', 'dist/asset-manifest.json', 'dist/sw.js', 'dist-server/index.cjs',
  'docs/cloud-deployment.md', 'docs/registration-invites.md',
  'scripts/backup.mjs', 'scripts/restore.mjs', 'scripts/create-registration-invite.mjs',
  'ops/cloud/nexus.service', 'ops/cloud/nexus.env.example', 'ops/cloud/Caddyfile.example',
  'ops/livekit/README.md', 'ops/coturn/turnserver.conf.example',
  'shared/branding.mjs', 'scripts/verify-branding.mjs'
)
foreach ($relativePath in $requiredFiles) {
  if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $relativePath) -PathType Leaf)) {
    throw "Missing cloud server file: $relativePath. Run pnpm build first."
  }
}
$files = @(
  foreach ($relativePath in @('package.json', 'branding.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'README.md', 'ROADMAP.md')) {
    Get-Item -LiteralPath (Join-Path $projectRoot $relativePath)
  }
  foreach ($relativePath in @('dist', 'dist-server', 'docs', 'ops/cloud')) {
    Get-ChildItem -LiteralPath (Join-Path $projectRoot $relativePath) -Recurse -File
  }
  foreach ($relativePath in @('scripts/backup.mjs', 'scripts/restore.mjs', 'scripts/create-registration-invite.mjs')) {
    Get-Item -LiteralPath (Join-Path $projectRoot $relativePath)
  }
  foreach ($relativePath in @('ops/livekit/README.md', 'ops/coturn/turnserver.conf.example')) {
    Get-Item -LiteralPath (Join-Path $projectRoot $relativePath)
  }
  foreach ($relativePath in @('shared/branding.mjs', 'scripts/verify-branding.mjs')) {
    Get-Item -LiteralPath (Join-Path $projectRoot $relativePath)
  }
)

# 0.71.2: the desktop app patch (scripts/make-app-patch.mjs), only when it was made for this version - the server
# offers it to installed apps of the same shell, so they update with a few MB instead of the installer.
$patchManifest = Join-Path $projectRoot 'dist-patch/patch.json'
if (Test-Path -LiteralPath $patchManifest -PathType Leaf) {
  $patchVersion = (Get-Content -LiteralPath $patchManifest -Raw | ConvertFrom-Json).payload.version
  if ($patchVersion -eq $package.version) {
    $files += Get-ChildItem -LiteralPath (Join-Path $projectRoot 'dist-patch') -File
  } else {
    Write-Warning "dist-patch is for $patchVersion, not $($package.version): the package has no app patch"
  }
} else {
  Write-Warning 'No dist-patch: the package has no app patch (run scripts/make-app-patch.mjs after package:win)'
}

$temporaryPath = "$OutputPath.$([guid]::NewGuid().ToString('N')).tmp"
try {
  $archive = [IO.Compression.ZipFile]::Open($temporaryPath, [IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($file in ($files | Sort-Object FullName)) {
      if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "Refusing to archive a linked file: $($file.FullName)"
      }
      $relativePath = $file.FullName.Substring($projectRoot.Length).TrimStart([char]'\') -replace '\\', '/'
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive,
        $file.FullName,
        "Orbit/$relativePath",
        [IO.Compression.CompressionLevel]::Optimal
      )
    }
  } finally {
    $archive.Dispose()
  }
  [IO.File]::Move($temporaryPath, $OutputPath)
} finally {
  if (Test-Path -LiteralPath $temporaryPath) {
    Remove-Item -LiteralPath $temporaryPath -Force
  }
}

Write-Output "Cloud server archive: $OutputPath"
Write-Output "Files: $($files.Count)"
$hashAlgorithm = [Security.Cryptography.SHA256]::Create()
$archiveStream = [IO.File]::OpenRead($OutputPath)
try {
  $digest = [BitConverter]::ToString($hashAlgorithm.ComputeHash($archiveStream)).Replace('-', '')
} finally {
  $archiveStream.Dispose()
  $hashAlgorithm.Dispose()
}
Write-Output "SHA-256: $digest"
