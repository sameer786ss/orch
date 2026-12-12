#!/usr/bin/env bash
# One-time provisioning script for Ubuntu 24.04 LTS Google Cloud VM hosting @orch/cloud.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

echo "==> Installing system dependencies, Node 24 LTS, and Caddy..."
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https

# Node.js 24 LTS (Nodesource)
if ! node -v 2>/dev/null | grep -q '^v24\.'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y -qq nodejs
fi
echo "Node version: $(node -v)"

# Caddy
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.tar.gz' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq caddy
fi

# System service account and directories
if ! id -u orch >/dev/null 2>&1; then
  sudo useradd --system --no-create-home --shell /usr/sbin/nologin orch
fi
sudo mkdir -p /opt/orch
sudo chown -R orch:orch /opt/orch

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sudo install -o root -g root -m 644 "${SCRIPT_DIR}/orch.service" /etc/systemd/system/orch.service
sudo install -o root -g root -m 644 "${SCRIPT_DIR}/Caddyfile" /etc/caddy/Caddyfile

if [ ! -f /etc/orch.env ]; then
  echo "WARNING: /etc/orch.env does not exist yet. Populate secrets before starting orch.service."
fi

sudo systemctl daemon-reload
sudo systemctl enable orch.service caddy.service
sudo systemctl restart caddy.service

echo "==> Provisioning complete."
