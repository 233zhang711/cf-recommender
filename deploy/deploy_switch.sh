#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/cf-recommender"
INCOMING_BIN="${APP_DIR}/incoming/cf-recommender.new"
ACTIVE_PORT_FILE="${APP_DIR}/active_port"
UPSTREAM_CONF="/etc/nginx/conf.d/cf-recommender-upstream.conf"

if [[ ! -f "${INCOMING_BIN}" ]]; then
    echo "[ERROR] Missing incoming binary: ${INCOMING_BIN}" >&2
    exit 1
fi

CURRENT_PORT="8010"
if [[ -f "${ACTIVE_PORT_FILE}" ]]; then
    CURRENT_PORT="$(tr -d '[:space:]' < "${ACTIVE_PORT_FILE}")"
fi

if [[ "${CURRENT_PORT}" == "8010" ]]; then
    NEXT_PORT="8011"
else
    CURRENT_PORT="8011"
    NEXT_PORT="8010"
fi

echo "[DEPLOY] Blue-Green switch: active=${CURRENT_PORT} -> standby=${NEXT_PORT}"

# 1. 原子更新备槽二进制（绝不动当前线上槽位二进制）
mkdir -p "${APP_DIR}/bin"
cp "${INCOMING_BIN}" "${APP_DIR}/bin/cf-recommender-${NEXT_PORT}.tmp"
chmod +x "${APP_DIR}/bin/cf-recommender-${NEXT_PORT}.tmp"
mv -f "${APP_DIR}/bin/cf-recommender-${NEXT_PORT}.tmp" "${APP_DIR}/bin/cf-recommender-${NEXT_PORT}"

# 可选：若 incoming 目录带了新数据文件也原子更新
for fname in cf_problems_cache.json cf_item_sim.json config.json; do
    if [[ -f "${APP_DIR}/incoming/${fname}" ]]; then
        mv -f "${APP_DIR}/incoming/${fname}" "${APP_DIR}/${fname}"
        echo "[DEPLOY] Updated ${fname}"
    fi
done

# 2. 启动备槽新版本
sudo systemctl enable "cf-recommender@${NEXT_PORT}" >/dev/null 2>&1 || true
sudo systemctl restart "cf-recommender@${NEXT_PORT}"

# 3. 健康探测（最多等 15 秒）
HEALTHY=0
for i in $(seq 1 30); do
    RESP="$(curl -s --max-time 2 -X POST "http://127.0.0.1:${NEXT_PORT}/HttpService/Echo" \
        -H "Content-Type: application/json" \
        -d '{"rating":1600,"count":1}' || true)"
    if [[ "${RESP}" == *"feedList"* ]]; then
        HEALTHY=1
        echo "[DEPLOY] Slot ${NEXT_PORT} health check PASSED (attempt ${i})"
        break
    fi
    sleep 0.5
done

if [[ "${HEALTHY}" -ne 1 ]]; then
    echo "[ERROR] Slot ${NEXT_PORT} failed health check! Aborting switch; live slot ${CURRENT_PORT} untouched." >&2
    sudo journalctl -u "cf-recommender@${NEXT_PORT}" -n 30 --no-pager >&2 || true
    sudo systemctl stop "cf-recommender@${NEXT_PORT}" || true
    exit 1
fi

# 4. 原子改写 Nginx upstream 并平滑 reload（零丢包切换流量）
TMP_UPSTREAM="$(mktemp)"
cat > "${TMP_UPSTREAM}" <<EOF
upstream cfrec_backend {
    server 127.0.0.1:${NEXT_PORT};
    keepalive 32;
}
EOF
sudo mv -f "${TMP_UPSTREAM}" "${UPSTREAM_CONF}"
sudo chmod 644 "${UPSTREAM_CONF}"

if ! sudo nginx -t; then
    echo "[ERROR] nginx -t failed! Restoring upstream to ${CURRENT_PORT}" >&2
    cat <<EOF | sudo tee "${UPSTREAM_CONF}" >/dev/null
upstream cfrec_backend {
    server 127.0.0.1:${CURRENT_PORT};
    keepalive 32;
}
EOF
    sudo systemctl stop "cf-recommender@${NEXT_PORT}" || true
    exit 1
fi

sudo nginx -s reload
echo "${NEXT_PORT}" > "${ACTIVE_PORT_FILE}"
echo "[DEPLOY] Nginx smoothly reloaded -> now serving via slot ${NEXT_PORT}"

# 5. 等待旧槽位在途请求排空后优雅停机
sleep 3
if sudo systemctl is-active --quiet "cf-recommender@${CURRENT_PORT}"; then
    sudo systemctl stop "cf-recommender@${CURRENT_PORT}"
    sudo systemctl disable "cf-recommender@${CURRENT_PORT}" >/dev/null 2>&1 || true
    echo "[DEPLOY] Gracefully stopped old slot ${CURRENT_PORT}"
fi

rm -f "${INCOMING_BIN}"
echo "[DEPLOY] Zero-downtime switch complete! Active slot: ${NEXT_PORT}"
