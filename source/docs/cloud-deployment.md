# Orbit on an online server (free pilot)

This is the deployment path for friends on different networks without using your home PC as the host. The Oracle VM stores Orbit accounts, messages, and files. Caddy serves its HTTPS address. LiveKit Cloud carries calls. Each Windows PC connects to the same address in the Orbit desktop app. The Cloudflare Tunnel on your home PC is not part of this setup.

**Status:** this is a prepared deployment procedure, not a live server. The Oracle, DuckDNS, and LiveKit accounts have not been connected to Orbit, and calls across different networks have not passed a real-device test. You create these accounts in your own browser. Never put payment details, an SSH private key, a DuckDNS token, or a LiveKit API secret in chat, a screenshot, or the Windows client. Replace every uppercase example value below with your own value.

**Start here:** complete section 1 first and record the VM's public IPv4 address, your `*.duckdns.org` hostname, and the LiveKit project URL beginning `wss://`. Sections 2–5 use those addresses. Keep the Oracle login, downloaded SSH private key, DuckDNS token, LiveKit API key, and LiveKit API secret private; you can follow the remaining steps yourself without sharing them.

The free services have limits. Oracle can run out of Always Free VM capacity in the chosen home region and may reclaim idle VMs. [Oracle says](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm) most people need a phone number and payment card to create an account, and that the card is not charged unless the account is upgraded. Choose only resources labeled **Always Free**, and do not upgrade to Pay As You Go for this zero-cost pilot. LiveKit's free Build plan currently includes 5,000 WebRTC participant-minutes and 50 GB of downstream data per calendar month; [new use stops at the free cap](https://docs.livekit.io/deploy/admin/quotas-and-limits/). Two people consume two participant-minutes per minute of call. DuckDNS provides a free subdomain, but it is a third-party address you do not own. These conditions make this a friends pilot rather than a guaranteed always-on service. Check current limits before creating resources: [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [LiveKit Cloud quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/), [DuckDNS](https://www.duckdns.org/why.jsp).

## 1. Create the three accounts and record the addresses

1. At [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/), create your own account and complete its identity verification. Pick a **home region** deliberately: Oracle's Always Free compute is available only in that region, and capacity can vary. Keep the account on Free Tier. The 30-day promotional credit is different from Always Free; a resource that works during the trial can become unavailable when the trial ends if it is not Always Free eligible.
2. In the Oracle console, open **Navigation menu → Compute → Instances → Create instance**. Name it `nexus`. Under **Image and shape**, choose an **Always Free eligible Ubuntu 24.04 LTS Arm platform image** and **VM.Standard.A1.Flex**, with **2 OCPUs and 12 GB RAM** (within the Always Free A1 allowance for one continuously running VM). Choose the standard Ubuntu image, **not Minimal Ubuntu**; [Oracle specifies the standard image for Arm shapes](https://docs.oracle.com/en-us/iaas/Content/Compute/References/images.htm). Under **Networking**, use or create a VCN with internet connectivity and a **public subnet**, and leave **Automatically assign a public IPv4 address** on. Under **Storage**, use an **Always Free eligible boot volume**, for example 50 GB. Choose **Generate a key pair for me** and download the **private key** to your Windows PC. Keep it private. If the console shows a paid price, lacks the stated Ubuntu image/shape, or says A1 is out of capacity, stop; do not select a paid replacement. Oracle's [instance guide](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/launchinginstance.htm), [public-IP option](https://docs.oracle.com/en-us/iaas/Content/Network/Tasks/assign-public-ip-instance-launch.htm), and [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) document these choices.
3. In the VM's VCN security list or network security group, allow **stateful inbound TCP 80 and 443 from `0.0.0.0/0`**. Keep SSH/TCP 22 limited to your own current public IP where practical. Do **not** open Orbit port 3497 or LiveKit media ports on this VM. The VM must also allow outbound HTTPS. Oracle's Ubuntu image has a second, guest OS firewall, which section 3 configures separately. Record the VM's public IPv4 address from its instance details. [Oracle security-list guide](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securitylists.htm).
4. At [DuckDNS](https://www.duckdns.org/), sign in, choose an available subdomain, and set its **IPv4** record explicitly to the VM's public IPv4 address. If DuckDNS suggests the current IP of the Windows PC you are using, replace it with the **VM** IP; [automatic IP detection](https://www.duckdns.org/spec.jsp) would point to your home connection instead. Record the resulting address, such as `YOURNAME.duckdns.org`. An [Oracle ephemeral public IP](https://docs.oracle.com/en-us/iaas/Content/Network/Tasks/managingpublicIPs.htm) remains assigned when the VM is stopped but disappears when that VM is terminated; if you replace the VM, update DuckDNS to the new IP. Check from Windows with `nslookup YOURNAME.duckdns.org` and wait until it returns the VM's IP.
5. At [LiveKit Cloud](https://cloud.livekit.io/), create a project on the **Build** free plan. Open that project's **Settings → Keys** (or its **API keys** page), select **Create key**, and record the project URL beginning `wss://`, API key, and secret. [LiveKit documents](https://docs.livekit.io/reference/telephony/connectors-api/) the API keys page and Create key action. The matching server API URL is the same hostname with `https://`. For example, `wss://abc.livekit.cloud` corresponds to `https://abc.livekit.cloud`. Keep the API secret only on the VM, never in the Windows app or a screenshot. [LiveKit project credentials](https://docs.livekit.io/reference/developer-tools/livekit-cli/projects/).

Cloudflare's free DNS/Tunnel features do not give you a registered domain. A [Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) has a changing temporary address and is unsuitable for a stable Orbit login. This guide uses DuckDNS and Caddy instead. If the hostname on your existing Cloudflare Tunnel belongs to a domain you already own, you can use that domain instead of DuckDNS by pointing a **DNS-only** A record at the VM and replacing the hostname examples throughout this guide. [DNS-only](https://developers.cloudflare.com/dns/proxy-status/) sends visitors directly to the VM, where Caddy must provide a publicly trusted certificate. The home-PC Tunnel is still not used. No home router change is needed.

## 2. Upload the server bundle to the VM

Use the **current Orbit cloud-server ZIP** produced by `pnpm package:cloud-server` and its matching Windows installer. It contains built browser/server code but no account data, credentials, Windows executable, or bundled local LiveKit server. Before uploading, compare the ZIP's SHA-256 from `Get-FileHash` with the cloud-server line in the matching `Orbit-<VERSION>-SHA256.txt` file. In Windows PowerShell, set the three paths below to your real download locations and VM IP. Run the commands from any folder:

```powershell
$sshKey = 'C:\Users\YOUR_WINDOWS_NAME\Downloads\YOUR_ORACLE_PRIVATE_KEY.key'
$serverZip = 'C:\PATH\TO\Orbit-<VERSION>-cloud-server.zip'
$vmIp = 'YOUR_VM_PUBLIC_IP'
Get-FileHash -LiteralPath $serverZip -Algorithm SHA256
scp -i $sshKey $serverZip "ubuntu@${vmIp}:~/nexus-cloud-server.zip"
ssh -i $sshKey "ubuntu@${vmIp}"
```

The prompt should change to an `ubuntu@...` shell on the VM. The default Ubuntu image uses `ubuntu`; if Oracle displays another SSH username on your instance, use that instead. From this point, run Linux commands **on the VM**:

```sh
sudo apt-get update
sudo apt-get install -y unzip curl ca-certificates gnupg
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup_24.x
sudo bash /tmp/nodesource_setup_24.x
sudo apt-get install -y nodejs
sudo npm install -g pnpm@11.25.0
node --version
pnpm --version
test ! -e ~/Orbit || { echo 'Stop: ~/Orbit already exists'; exit 1; }
unzip nexus-cloud-server.zip
cd Orbit
pnpm install --prod --frozen-lockfile --ignore-scripts
test -f dist/index.html && test -f dist-server/index.cjs
```

`node --version` must show Node.js 24.15 or newer in the 24.x line, or Node.js 26 or newer, and the production dependency install must finish successfully. `--ignore-scripts` skips the desktop Electron post-install step; the cloud bundle is already built and needs no compiler on the VM. The matching full source ZIP remains available for source inspection. NodeSource's [Node 24 install instructions](https://github.com/nodesource/distributions) support Ubuntu on Arm64.

## 3. Install the Orbit service and HTTPS proxy

Run these on the VM from the built `~/Orbit` directory. The first command refuses to replace an existing `/opt/nexus`; upgrades need a backup and a separate procedure.

```sh
test ! -e /opt/nexus || { echo 'Stop: /opt/nexus already exists'; exit 1; }
cd ~
sudo mv Orbit /opt/nexus
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin nexus
sudo install -d -m 700 /etc/nexus
sudo install -o root -g root -m 600 /opt/nexus/ops/cloud/nexus.env.example /etc/nexus/nexus.env
sudo nano /etc/nexus/nexus.env
```

In `nano`, replace `REPLACE.duckdns.org` with your exact DuckDNS hostname, replace both LiveKit project hostnames with the exact hostname from the LiveKit project URL, and replace the API key and secret. Keep the `https://` and `wss://` prefixes exactly as shown; Orbit refuses unencrypted nonlocal LiveKit endpoints. Save with **Ctrl+O**, Enter, then **Ctrl+X**. `NEXUS_HOST=127.0.0.1` means only Caddy on this VM can reach the Orbit server directly. The file is root-only. Do not paste its content into chat or logs. Optional: remove the `#` in front of `NEXUS_OWNER` and put your Orbit username there to receive problem reports (Settings → Help).

If this is a replacement VM with an existing Orbit backup, install the service file below but **skip `sudo systemctl enable --now nexus`** until you have restored the backup as described in [Backups and later changes](#backups-and-later-changes). Starting Orbit first creates a new data directory and prevents the restore command from using that path.

```sh
sudo install -o root -g root -m 644 /opt/nexus/ops/cloud/nexus.service /etc/systemd/system/nexus.service
sudo systemctl daemon-reload
sudo systemctl enable --now nexus
sudo systemctl status nexus --no-pager
curl --fail --show-error --silent http://127.0.0.1:3497/api/health
```

The last command should return JSON containing `"ok":true`. If it does not, inspect `sudo journalctl -u nexus -n 80 --no-pager`. The first launch creates `/var/lib/nexus/nexus.db`; systemd owns that state directory as the `nexus` user. Keep `/var/lib/nexus` when updating application code.

Install Caddy using its [official Ubuntu package instructions](https://caddyserver.com/docs/install/):

```sh
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update
sudo apt-get install -y caddy
sudo cp /opt/nexus/ops/cloud/Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
```

Replace `YOURNAME.duckdns.org` with your DuckDNS hostname and save. **Before asking Caddy to obtain a certificate**, open TCP 80 and 443 in the VM's guest firewall too. Oracle's Ubuntu image normally starts with only SSH allowed. Preserve its existing link-local boot-volume rules: do not flush the firewall or enable UFW. Oracle's [image rules](https://docs.oracle.com/en-us/iaas/Content/Compute/References/images.htm) and [UFW warning](https://docs.oracle.com/en-us/iaas/Content/Compute/known-issues.htm) explain why.

Keep the `header_up X-Nexus-Client-IP {remote_host}` line in the Caddyfile. Caddy overwrites any client-supplied value with the connection's IP; Orbit uses it only from this same-VM HTTPS proxy to give each visitor a separate login and request limit. The Orbit service must stay bound to `127.0.0.1`.

```sh
test -f /etc/iptables/rules.v4 || { echo 'Stop: inspect this VM firewall before continuing'; exit 1; }
sudo cp -p /etc/iptables/rules.v4 /etc/iptables/rules.v4.before-nexus
sudo nano /etc/iptables/rules.v4
```

In the `*filter` section, insert this one line **before** the final unconditional `INPUT` `REJECT` or `DROP` rule, leaving every existing line intact:

```text
-A INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
```

Save, then validate and apply the exact saved file. If validation fails, restore the backup instead of applying it. This file is also loaded on reboot.

```sh
sudo sh -c 'iptables-restore --test < /etc/iptables/rules.v4'
sudo sh -c 'iptables-restore < /etc/iptables/rules.v4'
sudo iptables -C INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
```

Now start public HTTPS:

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo systemctl status caddy --no-pager
curl --fail --show-error --silent https://YOURNAME.duckdns.org/api/health
curl --fail --show-error --silent https://YOURNAME.duckdns.org/api/auth/config
```

The public health endpoint should return `"ok":true`; the auth config should return `"registrationMode":"invite"`. Caddy obtains and renews a publicly trusted certificate automatically when DuckDNS points to the VM and ports 80/443 are reachable. It also proxies Socket.IO WebSockets. Do not bypass a certificate warning. If certificate issuance fails, check DNS, the VM's cloud ingress rules, local firewall, and `sudo journalctl -u caddy -n 80 --no-pager`. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https/).

## 4. Make accounts and connect Windows clients

The public host requires one invitation code per new account, including yours. Run on the VM:

```sh
sudo -u nexus node /opt/nexus/scripts/create-registration-invite.mjs /var/lib/nexus
```

The command prints a single-use code and expiration time. Copy it privately, then create another code for each friend. See [registration invites](registration-invites.md). On each Windows PC, install the matching Orbit desktop release, open it, choose **Another Orbit server**, and enter exactly `https://YOURNAME.duckdns.org` with no extra path or port. Choose **Create an account**, enter that person's invitation code, and complete sign-up. Each account is on the VM; choosing **Use this computer** creates a separate local account store.

When a call starts, the Windows app connects to LiveKit Cloud for media using a short-lived room token issued by your Orbit VM. Your API key and secret stay on the VM. Each account can have one active connection in a given call; joining the same call from a second device replaces the first connection. Messages and file storage stay on the VM. Since 0.68 the apps encrypt chats end to end, so the VM keeps only sealed messages and files; profiles, who talks to whom and when, reactions and the other things listed in the Privacy Policy (Settings → Help → Legal) stay readable to anyone with access to the VM data, and the database is not encrypted at rest. Treat the Oracle and LiveKit accounts as infrastructure for private friends use, not as a promise of absolute privacy.

## 5. Prove it works across different networks

First check both clients can open the same HTTPS address without a certificate warning and remain signed in after a restart. Send a message, read receipt, reaction, and a small file. Download the file on the receiving PC, then run `Get-FileHash -LiteralPath 'C:\PATH\TO\FILE' -Algorithm SHA256` in PowerShell on both copies and compare the `Hash` values. Then put one PC on a **different internet connection**, such as a mobile hotspot, and repeat the checks. Start a DM voice/video call and a voice-channel call; check that both people hear and see each other. Test mute, deafen, screen sharing, and reconnect after briefly interrupting one PC's connection. Use real cameras and microphones for this final check. The automated local tests use fake devices and cannot prove this path.

Record whether each check passed, failed, or was not run. A reachable `/api/health` proves only HTTPS/proxy access, not LiveKit media or real-device quality. In the LiveKit dashboard, watch free participant-minute and bandwidth usage. The free plan hard-stops new use after its allowance. LiveKit Server API polling for participant revocation runs roughly every five seconds; monitor API failures and call behavior on the actual cloud project before relying on it.

## Backups and later changes

Back up **both** `nexus.db` and `uploads/` before replacing code or changing the VM. Orbit includes a [backup and restore guide](../README.md#local-backups). For a consistent snapshot, run `sudo systemctl stop nexus`, then `sudo -u nexus node /opt/nexus/scripts/backup.mjs /var/lib/nexus`, then `sudo systemctl start nexus`. Copy the resulting snapshot off the VM to storage you control. The VM's own boot volume is not an independent backup. Keep your SSH key, LiveKit credentials, `/etc/nexus/nexus.env`, and backup files private.

On a replacement VM, copy a complete snapshot (the folder containing `manifest.json`, `nexus.db`, and `uploads/` when present) to the VM and install the server as above. **Before the first `sudo systemctl enable --now nexus`**, restore it into the service's expected data directory. For example, if the snapshot is at `/home/ubuntu/nexus-backup`:

```sh
sudo node /opt/nexus/scripts/restore.mjs /home/ubuntu/nexus-backup --verify-only
sudo test ! -e /var/lib/nexus || { echo 'Stop: /var/lib/nexus already exists'; exit 1; }
sudo node /opt/nexus/scripts/restore.mjs /home/ubuntu/nexus-backup /var/lib/nexus
sudo chown -R nexus:nexus /var/lib/nexus
sudo chmod 700 /var/lib/nexus
```

Use the actual snapshot path if different. The restore checks hashes and SQLite integrity, and refuses to overwrite an existing folder. If Orbit has already started on the replacement VM, stop and inspect or back up its existing `/var/lib/nexus` before planning a migration; do not delete it to make this command pass. After restoration, start the service, update DuckDNS to the new public IP, and recheck HTTPS and calls.

If the public address changes, remote desktop profiles and offline caches are tied to the old origin; users may need to sign in again and old unsent items may remain in that profile. Keep the DuckDNS name stable and update only its IP when moving the VM.
