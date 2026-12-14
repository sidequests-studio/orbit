# Orbit two-Windows-PC validation

Use this guide to record what Orbit actually does on two separate Windows computers. **PC A** hosts the standalone Orbit server and can also run the desktop client. **PC B** runs a second desktop client. Both clients must choose the **same remote HTTPS address**; choosing **Use this computer** on either client opens a different database. This is a test plan, not evidence that the checks have passed.

## What you can check now

With a trusted HTTPS certificate and a reachable private network, you can test remote sign-in, nearby-server discovery on one LAN, two-account messaging, attachments, offline recovery, and two-person peer-to-peer calls. The standalone server uses peer-to-peer fallback for voice channels until a separate secure LiveKit service is configured. Keep a voice-channel fallback test to four peers or fewer.

The following need additional setup or a separate test environment: a private VPN route between the PCs, a self-hosted TURN relay for networks where direct WebRTC fails, and an HTTPS/WSS frontend plus media ports for remote LiveKit. No part of this guide assumes those services already exist. Hardware capture, system audio, reconnect quality, and external traffic still require real-device observation; automated fake-device tests cannot settle them.

**Your Cloudflare Tunnel is a separate path.** Both PCs are on the same LAN, so use PC A's direct private IP or LAN hostname for the primary test below. A [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) carries application traffic through Cloudflare; success on its public HTTPS URL does not prove direct LAN connectivity. A [Cloudflare Origin CA certificate](https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/troubleshooting/) is meant for Cloudflare-to-origin traffic and normally fails direct browser/Windows trust checks. Record any Tunnel test separately from the direct LAN results.

## Temporary certificate quickstart, if you do not have one

This is for a private development test. Create `%LOCALAPPDATA%\NexusTwoPcTest\tools` on PC A, download the Windows binary for its architecture from [mkcert's official releases](https://github.com/FiloSottile/mkcert/releases), and save it there as `mkcert.exe`. Run these commands in PowerShell on **PC A**. Use a new test folder, and replace `192.168.1.25` with the IPv4 address of PC A's active Wi-Fi/Ethernet adapter shown by `ipconfig`. If you also have a LAN hostname that both PCs resolve, add it after `$serverIp` in the `mkcert` command. mkcert puts the chosen IP/hostname in the certificate's Subject Alternative Name. Its [official guide](https://github.com/FiloSottile/mkcert#mkcert) documents the certificate/key options and local CA; setting a dedicated `CAROOT` keeps this test CA separate from any existing mkcert CA.

```powershell
$testRoot = Join-Path $env:LOCALAPPDATA 'NexusTwoPcTest'
$certDir = Join-Path $testRoot 'certs'
$env:CAROOT = Join-Path $testRoot 'ca'
$mkcert = Join-Path $testRoot 'tools\mkcert.exe'
$serverIp = '192.168.1.25'
New-Item -ItemType Directory -Force -Path $certDir, $env:CAROOT | Out-Null
& $mkcert -cert-file (Join-Path $certDir 'host-cert.pem') -key-file (Join-Path $certDir 'host-key.pem') $serverIp
$caCer = Join-Path $testRoot 'rootCA.cer'
certutil -decode (Join-Path $env:CAROOT 'rootCA.pem') $caCer
Get-FileHash -Algorithm SHA256 $caCer
$installedCa = Import-Certificate -FilePath $caCer -CertStoreLocation 'Cert:\CurrentUser\Root'
$installedCa | Select-Object Subject, Thumbprint
```

Record the SHA-256 and CA thumbprint. `mkcert` may report that the CA is not installed yet; importing the **public CA certificate** in the last step is deliberate. Keep `host-key.pem` and `%LOCALAPPDATA%\NexusTwoPcTest\ca\rootCA-key.pem` **only on PC A**. The CA private key can issue trusted certificates for other sites, so never copy or share it. The `rootCA.cer` file contains only the public CA certificate. The [Windows `Import-Certificate` command](https://learn.microsoft.com/en-us/powershell/module/pki/import-certificate) allows importing it into the current user's root store without changing the machine-wide store.

Copy **only** `rootCA.cer` to PC B, for example to its Downloads folder. In PowerShell on **PC B**, check that its SHA-256 matches PC A's recorded value **before** importing it:

```powershell
$caCer = Join-Path $env:USERPROFILE 'Downloads\rootCA.cer'
Get-FileHash -Algorithm SHA256 $caCer
$installedCa = Import-Certificate -FilePath $caCer -CertStoreLocation 'Cert:\CurrentUser\Root'
$installedCa | Select-Object Subject, Thumbprint
```

The CA thumbprint should also match PC A. Use `https://192.168.1.25:3497` everywhere in the following steps, replacing the example IP with `$serverIp`. If using a hostname instead, it must be listed when generating the certificate, resolve to PC A on **both** PCs, and be the exact hostname in the URL. Start the server, then run the health check on both PCs to verify certificate chain and address matching. Do not accept certificate warnings. See [Microsoft's certificate-store guide](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/about/about_certificate_provider) for inspecting and removing a specific trusted certificate.

**After testing, remove this temporary trust on both PCs.** In PowerShell on each PC, replace the placeholder with the exact thumbprint recorded above, inspect the certificate, then confirm removal. This removes only that CA from that Windows user's trusted roots; it does not delete Orbit account data or other certificates.

```powershell
$caThumbprint = 'PASTE_RECORDED_CA_THUMBPRINT'
if ($caThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'Check the recorded CA thumbprint.' }
Get-Item -Path "Cert:\CurrentUser\Root\$caThumbprint" | Format-List Subject, Thumbprint
Remove-Item -Path "Cert:\CurrentUser\Root\$caThumbprint" -Confirm
Test-Path -Path "Cert:\CurrentUser\Root\$caThumbprint" # should return False
```

## 1. Prepare PC A and the private network

1. Use a LAN you control or a private VPN. Choose PC A's private IP, for example `192.168.1.25`, or a host name such as `nexus-host.example.internal` that **both PCs resolve to PC A**. Replace the example address everywhere. Include port 3497: `https://192.168.1.25:3497`.
2. Obtain a PEM private key and certificate for that address using the quickstart above or another trusted CA. The certificate's Subject Alternative Name must contain the exact host name or IP in the URL, and the issuing CA must be trusted on **both** Windows PCs. Keep the private key on PC A. Do not bypass certificate warnings or use Electron's certificate-ignore flags. A certificate for `localhost` does not validate a different LAN address.
3. On PC A, have the Orbit **source archive**, Node.js 24 or newer, and pnpm. Extract the archive to a folder you control. Use a **new, empty** data folder for this test; it is a separate account store from the installed desktop app's local data. Do not replace an existing Orbit profile or data folder.
4. Allow inbound **TCP 3497 from PC B only** in PC A's firewall for the selected private network/VPN. Keep router port forwarding and public exposure off. If you need to add a Windows rule, run an elevated PowerShell on PC A, replacing the example address with PC B's private IP:

   ```powershell
   New-NetFirewallRule -DisplayName 'Orbit two-PC HTTPS test' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3497 -RemoteAddress '192.168.1.42' -Profile Private
   ```

   If the VPN uses another Windows network profile, scope the rule to that VPN interface/profile instead of broadening it to every network. Remove this temporary rule after testing with `Remove-NetFirewallRule -DisplayName 'Orbit two-PC HTTPS test'`. If an existing scoped rule already covers the port, do not add another one. mDNS discovery also needs multicast UDP 5353 on the LAN; a working direct address is enough to continue when discovery is blocked.

5. In PowerShell **from the extracted Orbit source folder** on PC A, run:

   ```powershell
   pnpm install --frozen-lockfile
   pnpm build
   $env:NEXUS_HOST = '0.0.0.0'
   $env:NEXUS_PORT = '3497'
   $testRoot = Join-Path $env:LOCALAPPDATA 'NexusTwoPcTest'
   $env:NEXUS_DATA_DIR = Join-Path $testRoot 'data'
   $env:NEXUS_TLS_KEY = Join-Path $testRoot 'certs\host-key.pem'
   $env:NEXUS_TLS_CERT = Join-Path $testRoot 'certs\host-cert.pem'
   $env:NEXUS_DISCOVERY = '1'
   $env:NEXUS_DISCOVERY_URL = 'https://192.168.1.25:3497'
   $env:NEXUS_DISCOVERY_NAME = 'Orbit on PC A'
   pnpm start
   ```

   Put the trusted PEM key and certificate at the example `certs` paths first, or replace those paths with their actual locations. The new data folder is under the current Windows user's writable `LOCALAPPDATA`; replace the example IP with the exact address in the certificate. Set discovery only for the same-LAN test; it is optional and may not cross a VPN. Leave this terminal open. The standalone server serves the built UI, API, and WebSocket signaling over the same HTTPS origin. It does **not** start the bundled LiveKit sidecar.

## 2. Check the address and connect both clients

On **each** PC, run the read-only check from a copy of the source folder. If you copy only the script, change the `-File` path accordingly:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-two-pc-connection.ps1 -ServerUrl 'https://192.168.1.25:3497'
```

It checks name resolution, TCP connection, OS-trusted HTTPS, and Orbit's `/api/health` response. It changes no settings and sends no credentials. A pass is a prerequisite, not proof that the desktop app or calls work. If it fails, record which stage failed; check the host name, certificate trust/name, server terminal, and scoped firewall rule. Do not click through a browser certificate error.

Install/open the Orbit desktop app on both PCs. In the first-run chooser, select **Another Orbit server**, enter the exact HTTPS origin above (no path), and click **Connect to server**. If Orbit is already open, choose **Connection → Choose connection…** (Ctrl+Shift+L). On PC A, connect the desktop app to its **remote** HTTPS address too; do not start its separate local server on port 3497. Create a distinct test account on each client; accounts live on PC A's standalone server. The remote desktop app asks for microphone/camera permission when a call requests them. Approve only for your own test call.

## 3. Run and record each check

Use short, non-sensitive test messages/files. In the table, mark **Pass**, **Fail**, or **Not run**, with the local time, both app versions, PC names, and a short observation. Capture screenshots only with information you are comfortable sharing. Do not include passwords, TURN secrets, certificate private keys, session cookies, or full logs.

| Check                       | Action on the two PCs                                                                                                                                                                                                                   | Expected result / evidence                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Remote HTTPS session        | Sign in on both clients through the same URL; reload PC B.                                                                                                                                                                              | Both accounts reappear on the same host; PC B reconnects without certificate warning; server has one shared conversation store. Record URL host/port, app version, and health-check result.                                                                                                                                                      |
| Nearby discovery (same LAN) | With `NEXUS_DISCOVERY=1` on PC A, open **Connection → Choose connection…** on PC B and click **Find nearby servers**.                                                                                                                   | Within the 10-second scan, the PC A name/address may appear. Compare the filled address with PC A's known HTTPS URL **before** clicking Connect. Record present/absent separately from direct connectivity. Unverified advertisements can be spoofed.                                                                                            |
| Messages and receipts       | Start a DM or shared text channel; send one unique message from A to B; reply from B, react, and reload both.                                                                                                                           | Exactly one copy on each PC; edits/replies/reactions persist. In a DM, check Sent/Delivered/Read as PC B receives/opens it. Record timestamps, not private message text.                                                                                                                                                                         |
| File sync                   | Send a small harmless file (under 25 MiB) from A; open/download on B and compare `Get-FileHash -Algorithm SHA256` for original and downloaded copies.                                                                                   | Same SHA-256 digest, attachment shown in the conversation and **Details → Shared files**. Record sizes and digests.                                                                                                                                                                                                                              |
| Offline cache and queue     | After B has viewed the conversation and attachment online, disconnect **PC B only** from the LAN/VPN. Reopen the visited conversation, queue a unique text and a small file, then reconnect B.                                          | Previously viewed content remains available where cached; queued items show pending state, then deliver once after reconnection. Confirm no duplicate on A. Unvisited content is not expected offline. If the remote shell does not reopen after a full app restart, record that separately. Do not sign out or clear site data during the test. |
| Direct voice and video      | Sign in to different accounts and open their DM on both PCs. On A click **Start voice call**; on B click **Accept** in the incoming-call banner. Leave the call, then repeat with **Start video call**. Toggle **Mute** and **Deafen**. | Each person can hear/see the intended remote stream; mute/deafen behavior matches controls. Record device model, permission prompt, latency/quality observations, and **Connection details** values or errors. Use headphones to avoid acoustic feedback.                                                                                        |
| Voice channel fallback      | Join the same voice channel from both clients.                                                                                                                                                                                          | Both can talk and see video if enabled. On the standalone host this is peer-to-peer fallback, **not** proof of remote LiveKit. Record participant count and call mode/warnings.                                                                                                                                                                  |
| Screen and system audio     | In a desktop call, click **Share screen**, select a harmless test window/screen in the native picker, and play a short, non-sensitive audio clip on the sharing PC. Keep its microphone muted while checking audio on the other PC.     | Remote screen updates; if Windows loopback capture is supported, the other PC hears the clip independently of microphone sound. Record selected source, whether audio was requested/offered, and any silent or missing track. Do not share private windows.                                                                                      |
| Reconnect                   | During a call, briefly disconnect PC B from the private network, then reconnect. Separately close/reopen PC B's app.                                                                                                                    | Record whether messaging resumes, whether the call recovers itself or must be rejoined, and any duplicated/missing participants. A need to rejoin is a product gap, not a pass for seamless recovery.                                                                                                                                            |

### Optional private VPN and TURN checks

First make the same HTTPS name and certificate work over the private VPN and repeat the read-only connection check. mDNS can be absent across VPN/routed subnets; enter the URL manually. Repeat messaging, file, and call checks. Note whether direct peer-to-peer ICE succeeds and whether `Connection details` shows packet loss/round-trip changes.

If a **self-hosted coturn** relay is available and reachable by both clients, follow [`../ops/coturn/turnserver.conf.example`](../ops/coturn/turnserver.conf.example) and the main README. On **both** Orbit accounts open **Settings**, scroll to **Call network settings**, and enter the relay's TURN JSON in **ICE SERVERS (JSON)**, then click **Save changes**. Repeat a DM call on a network path that needs a relay. Record whether the call connects, relay IP/port only, and whether it recovers after a brief interruption. Keep credentials out of screenshots and reports. These client ICE settings affect peer-to-peer calls and fallback rooms, not LiveKit.

Remote SFU validation needs an independently secured LiveKit instance with trusted WSS signaling, reachable WebRTC media ports, and all four `NEXUS_LIVEKIT_*` server variables from the README. The Windows desktop's bundled loopback LiveKit server is not exposed by connecting its UI to a remote Orbit server. Do not mark remote SFU as passed merely because a two-person fallback room worked.

### Network traffic and installer evidence

To claim the calls remain on the chosen private network, capture and review actual DNS/network packets on both PCs during a call. Identify destination IPs and ports, including any TURN or VPN endpoint. A private VPN itself can use external relay infrastructure; describe that accurately. The app has no built-in proof of zero external egress. Do not claim the installer is production ready from this plan: a clean-profile install/uninstall check and code signing remain separate release gates.

## Result record

Copy this compact record for each run:

```text
Date/time and time zone:
Orbit version on PC A / PC B:
PC A / PC B Windows versions and audio/video devices:
Host URL (host and port only); LAN or private VPN:
Certificate trusted on both: yes/no; health check on A / B: pass/fail:
Firewall rule scope and discovery on/off:
Remote HTTPS / discovery / messages / file hash / offline queue: pass/fail/not run:
Voice / video / screen / system audio / reconnect / VPN / TURN / remote SFU: pass/fail/not run:
Observed errors and repeat steps:
Screenshots or redacted logs, if any:
Open issues and next action:
```
