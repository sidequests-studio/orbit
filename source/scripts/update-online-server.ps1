# Updates the online Orbit server (the Oracle VM) to a cloud-server ZIP — SERVER-UPDATE.md "Steps", done for you:
# checks the ZIP's SHA-256, uploads it with update-online-server.sh, and runs that on the VM (install next to the
# running copy, stop, backup, swap, start, health check; the previous version comes back by itself if the new one
# doesn't answer).
#   powershell -ExecutionPolicy Bypass -File scripts/update-online-server.ps1 -Zip <Orbit-X-cloud-server.zip> -Sha256File <Orbit-X-SHA256.txt>
# Where the server is: %USERPROFILE%\.orbit-server.json on this PC — never in the project:
#   { "host": "<the VM's public IP or name>", "user": "ubuntu", "key": "C:\\path\\to\\the-oracle-ssh.key" }
# ssh runs in batch mode: a key with a passphrase, or a VM whose fingerprint isn't in known_hosts yet, stops it with
# a message instead of a prompt (connect once by hand with ssh -i to check and accept the fingerprint).
param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Sha256File
)
$ErrorActionPreference = 'Stop'

$configPath = Join-Path $env:USERPROFILE '.orbit-server.json'
if (-not (Test-Path -LiteralPath $configPath)) { throw "No server settings: make $configPath (see the top of this script)." }
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
foreach ($name in @('host', 'key')) {
  if (-not $config.$name) { throw "$configPath needs a `"$name`"." }
}
if (-not (Test-Path -LiteralPath $config.key)) { throw "The SSH key named in $configPath isn't there." }
$user = if ($config.user) { $config.user } else { 'ubuntu' }
$target = "$user@$($config.host)"

$zipName = Split-Path -Leaf $Zip
if ($zipName -notmatch '^Orbit-(.+)-cloud-server\.zip$') { throw 'The ZIP must be named Orbit-<version>-cloud-server.zip.' }
$version = $Matches[1]
$line = Get-Content -LiteralPath $Sha256File | Where-Object { $_ -match ('\s' + [regex]::Escape($zipName) + '$') } | Select-Object -First 1
if (-not $line) { throw "$Sha256File has no line for $zipName." }
if ((Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash -ne ($line -split '\s+')[0]) {
  throw "The ZIP's SHA-256 doesn't match $Sha256File. Nothing was uploaded."
}

# The VM runs it with bash: Unix line endings, whatever this checkout has.
$script = Join-Path ([IO.Path]::GetTempPath()) 'orbit-update.sh'
$text = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'update-online-server.sh') -Raw) -replace "`r`n", "`n"
[IO.File]::WriteAllText($script, $text, (New-Object System.Text.UTF8Encoding($false)))

$options = @('-i', $config.key, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=20')
Write-Output "Uploading $zipName to $($config.host)..."
& scp @options $Zip "${target}:nexus-cloud-server.zip"
if ($LASTEXITCODE -ne 0) { throw 'The upload failed (the ssh message above says why). The server was not touched.' }
& scp @options $script "${target}:orbit-update.sh"
if ($LASTEXITCODE -ne 0) { throw 'The upload failed (the ssh message above says why). The server was not touched.' }
Remove-Item -LiteralPath $script

& ssh @options $target "bash ~/orbit-update.sh '$version'"
if ($LASTEXITCODE -ne 0) { throw 'The server update did not finish: the lines above say what happened and whether the previous version runs.' }
Write-Output "Done: the online server runs Orbit $version."
