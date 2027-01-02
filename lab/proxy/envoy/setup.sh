#!/usr/bin/env bash
# From the repository root. The image is only used to extract the pinned binary.
set -euo pipefail
mkdir -p lab/cache
if [[ ! -x lab/cache/envoy ]]; then
  image=envoyproxy/envoy@sha256:93e25ef06d87a908a1114e8dff9a2b3a3046fbbfda7e644d448d752332633de6
  cid=$(docker create "$image")
  trap 'docker rm "$cid" >/dev/null' EXIT
  docker cp "$cid:/usr/local/bin/envoy" "lab/cache/envoy.$cid"
  mv "lab/cache/envoy.$cid" lab/cache/envoy
fi
lab/cache/envoy --version
uv sync --script bench/pi-harness-eval/deep.py
