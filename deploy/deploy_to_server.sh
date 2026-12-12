#!/usr/bin/env bash
set -euo pipefail

SERVER="${1:-ubuntu@122.51.68.31}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "[1/3] Building Release binary locally..."
cd "${ROOT_DIR}"
bazel build -c opt //:cf-recommender

echo "[2/3] Uploading binary to ${SERVER}..."
ssh "${SERVER}" "mkdir -p /opt/cf-recommender/incoming"
scp "${ROOT_DIR}/bazel-bin/cf-recommender" "${SERVER}:/opt/cf-recommender/incoming/cf-recommender.new"

echo "[3/3] Triggering zero-downtime blue-green switch..."
ssh "${SERVER}" "/opt/cf-recommender/deploy_switch.sh"
