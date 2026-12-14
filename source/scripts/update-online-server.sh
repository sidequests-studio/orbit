#!/usr/bin/env bash
# Runs ON the online server (the Oracle VM); update-online-server.ps1 uploads it with the ZIP and starts it.
# SERVER-UPDATE.md "Steps" in one go: install the new code next to the running copy, stop, back up, swap, start,
# wait for /api/health. If the new code doesn't answer, the previous code is put back and started again.
#   bash ~/orbit-update.sh <version>        (the ZIP is already at ~/nexus-cloud-server.zip)
set -euo pipefail
version="${1:?usage: orbit-update.sh <version>}"

health() {
  for _ in $(seq 1 45); do
    curl --fail --silent --max-time 5 http://127.0.0.1:3497/api/health >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

echo "1/4 Installing Orbit $version next to the running copy (the server keeps running)..."
rm -rf ~/nexus-update && mkdir ~/nexus-update && cd ~/nexus-update
unzip -q ~/nexus-cloud-server.zip
cd Orbit
packaged="$(node -p "require('./package.json').version")"
if [ "$packaged" != "$version" ]; then
  echo "The ZIP holds Orbit $packaged, not $version. Nothing was changed."
  exit 1
fi
pnpm install --prod --frozen-lockfile --ignore-scripts >/dev/null
test -f dist/index.html && test -f dist-server/index.cjs
# The backup copies the database and every upload: stop here, untouched, if the disk can't hold it (+1 GB spare).
used_kb=$(sudo du -sk /var/lib/nexus/uploads /var/lib/nexus/nexus.db 2>/dev/null | awk '{s+=$1} END {print s+0}') || true
free_kb=$(df -Pk /var/lib/nexus | awk 'NR==2 {print $4}')
if [ "$free_kb" -lt $((used_kb + 1048576)) ]; then
  echo "Not enough disk space for the backup: it needs about $(((used_kb + 1048576) / 1024)) MB, $((free_kb / 1024)) MB are free."
  echo "Old backups are in /var/lib/nexus/backups. Nothing was changed."
  exit 1
fi

echo "2/4 Stopping the server and taking a backup..."
sudo systemctl stop nexus
# From here a failed step must not leave the server stopped: put the old code back (if it was moved) and start it.
trap 'echo "A step failed: starting the previous version again."; [ -d /opt/nexus ] || sudo mv /opt/nexus-previous /opt/nexus; sudo systemctl start nexus' ERR
sudo -u nexus node /opt/nexus/scripts/backup.mjs /var/lib/nexus

echo "3/4 Swapping the code and starting Orbit $version..."
sudo rm -rf /opt/nexus-previous
sudo mv /opt/nexus /opt/nexus-previous
sudo mv ~/nexus-update/Orbit /opt/nexus
sudo systemctl start nexus
trap - ERR

echo "4/4 Waiting for the server to answer (new database changes run on the first start)..."
if health; then
  rm -f ~/nexus-cloud-server.zip
  # Keep the newest 3 update backups (each one holds every upload; a design choice, 4 Dec 2026). Only after a
  # good update, and only finished ones (dated names): .creating-* folders from an interrupted backup stay.
  sudo find /var/lib/nexus/backups -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T*' -printf '%f\n' | sort |
    head -n -3 | while read -r old; do
      sudo rm -rf -- "/var/lib/nexus/backups/$old"
      echo "Removed an old backup: $old"
    done
  echo "OK: the online server runs Orbit $version. The previous code is in /opt/nexus-previous."
  exit 0
fi
echo "Orbit $version didn't answer: putting the previous version back. Its last log lines:"
sudo journalctl -u nexus -n 40 --no-pager || true
sudo systemctl stop nexus || true
sudo rm -rf /opt/nexus-broken
sudo mv /opt/nexus /opt/nexus-broken
sudo mv /opt/nexus-previous /opt/nexus
sudo systemctl start nexus
if health; then
  echo "The previous version is running again. The failed one is in /opt/nexus-broken."
else
  echo "The previous version didn't answer either: check the server by hand (SERVER-UPDATE.md, 'If something goes wrong')."
fi
exit 1
