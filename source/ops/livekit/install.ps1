param(
  [string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
$version = '1.13.7'
$archiveName = "livekit_${version}_windows_amd64.zip"
$archiveSha256 = 'E539E7D2F75807B9C9202CD2A0BF2CB3D52FC4C52978A6953E0F47BC339FE77F'
$executableSha256 = '951F9466CD4450B3C3C7F1A5830A05A9BB97CC11D93CF1BE9EBCD3B47CC316D1'
$vendorDirectory = Join-Path $PSScriptRoot 'vendor'
$destination = Join-Path $vendorDirectory 'win32-x64'
New-Item -ItemType Directory -Force -Path $vendorDirectory | Out-Null

$downloaded = -not $ArchivePath
if ($downloaded) {
  $ArchivePath = Join-Path $vendorDirectory $archiveName
  $uri = "https://github.com/livekit/livekit/releases/download/v${version}/${archiveName}"
  Invoke-WebRequest -Uri $uri -OutFile $ArchivePath
}

try {
  $actualArchiveHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $ArchivePath).Hash
  if ($actualArchiveHash -ne $archiveSha256) {
    throw "LiveKit archive checksum mismatch. Expected $archiveSha256, received $actualArchiveHash."
  }

  New-Item -ItemType Directory -Force -Path $destination | Out-Null
  Expand-Archive -LiteralPath $ArchivePath -DestinationPath $destination -Force

  $executable = Join-Path $destination 'livekit-server.exe'
  $license = Join-Path $destination 'LICENSE'
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf) -or
      -not (Test-Path -LiteralPath $license -PathType Leaf)) {
    throw 'The verified LiveKit archive did not contain the expected executable and license.'
  }
  $actualExecutableHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $executable).Hash
  if ($actualExecutableHash -ne $executableSha256) {
    throw "LiveKit executable checksum mismatch. Expected $executableSha256, received $actualExecutableHash."
  }
  Write-Output "Installed verified LiveKit v$version for Windows x64 to $destination"
} finally {
  if ($downloaded -and (Test-Path -LiteralPath $ArchivePath -PathType Leaf)) {
    Remove-Item -LiteralPath $ArchivePath -Force
  }
}
