param(
  [string]$OutputPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
if (-not $OutputPath) {
  $OutputPath = Join-Path (Split-Path -Parent $projectRoot) "Orbit-$($package.version)-source.zip"
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $OutputPath) {
  throw "Source archive already exists: $OutputPath"
}

$rootFiles = @(
  '.gitignore', '.prettierrc.json', '.prettierignore', 'eslint.config.mjs', 'index.html',
  'package.json', 'branding.json', 'playwright.config.ts', 'pnpm-lock.yaml',
  'pnpm-workspace.yaml', 'README.md', 'ROADMAP.md', 'tsconfig.json',
  'vite.config.ts', 'vitest.config.ts'
)
$sourceDirectories = @('assets', 'client', 'docs', 'electron', 'ops', 'public', 'scripts', 'server', 'shared', 'tests')
$files = @(
  foreach ($relativePath in $rootFiles) {
    $path = Join-Path $projectRoot $relativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Missing source file: $path"
    }
    Get-Item -LiteralPath $path
  }
  foreach ($relativePath in $sourceDirectories) {
    $path = Join-Path $projectRoot $relativePath
    if (-not (Test-Path -LiteralPath $path -PathType Container)) {
      throw "Missing source directory: $path"
    }
    Get-ChildItem -LiteralPath $path -Recurse -File | Where-Object {
      $_.FullName -notmatch '[\\/]vendor[\\/].*\.exe$'
    }
  }
)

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

Write-Output "Source archive: $OutputPath"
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
