param(
  [Parameter(Mandatory = $true)]
  [string]$ServerUrl
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

try {
  $targetUri = $null
  if (-not [Uri]::TryCreate($ServerUrl, [UriKind]::Absolute, [ref]$targetUri) -or
      $targetUri.Scheme -ne 'https' -or
      -not $targetUri.Host -or
      $targetUri.UserInfo -or
      $targetUri.AbsolutePath -ne '/' -or
      $targetUri.Query -or
      $targetUri.Fragment) {
    throw 'Enter only a complete HTTPS server origin, without credentials, path, query, or fragment.'
  }

  $origin = $targetUri.GetLeftPart([UriPartial]::Authority)
  $addresses = [System.Net.Dns]::GetHostAddresses($targetUri.DnsSafeHost)
  if ($addresses.Count -eq 0) { throw 'Name resolution returned no IP addresses.' }
  Write-Output "PASS DNS: $($targetUri.DnsSafeHost) -> $(($addresses | ForEach-Object { $_.IPAddressToString }) -join ', ')"

  $tcp = [System.Net.Sockets.TcpClient]::new()
  try {
    $connect = $tcp.ConnectAsync($targetUri.DnsSafeHost, $targetUri.Port)
    if (-not $connect.Wait(5000)) { throw 'TCP connection timed out after five seconds.' }
    $connect.GetAwaiter().GetResult()
    Write-Output "PASS TCP: $($targetUri.DnsSafeHost):$($targetUri.Port)"
  } finally {
    $tcp.Dispose()
  }

  $response = Invoke-WebRequest -Uri "$origin/api/health" -Method Get -UseBasicParsing -TimeoutSec 12 -MaximumRedirection 0
  $health = $response.Content | ConvertFrom-Json
  if ($response.StatusCode -ne 200 -or $health.ok -ne $true -or $null -eq $health.time) {
    throw 'HTTPS responded, but /api/health was not a valid Nexus health response.'
  }
  Write-Output "PASS HTTPS and Nexus health: $origin/api/health (certificate/name trusted by Windows)"
} catch {
  [Console]::Error.WriteLine("FAIL: $($_.Exception.Message)")
  exit 1
}
