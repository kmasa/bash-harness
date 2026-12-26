#!/bin/bash
set -euo pipefail
mkdir -p /pi-agent/extensions
cp -R /pi-setup/extensions/bash-harness /pi-agent/extensions/
cd /pi-agent/extensions/bash-harness
npm ci --ignore-scripts --omit=dev --no-audit --no-fund
