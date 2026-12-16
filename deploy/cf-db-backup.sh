#!/usr/bin/env bash
set -euo pipefail

# 每日 PostgreSQL 压缩备份（保留 14 天）+ 清理 7 天前头像磁盘缓存
BACKUP_DIR="/opt/cf-recommender/backups/pg"
AVATAR_DIR="/tmp/cf_avatar_cache"
KEEP_DAYS=14
TS="$(date +%Y%m%d-%H%M%S)"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

if [ -f /opt/cf-recommender/.env ]; then
    set -a
    # shellcheck disable=SC1091
    source /opt/cf-recommender/.env
    set +a
fi

if [ -n "${DATABASE_URL:-}" ]; then
    OUT_FILE="${BACKUP_DIR}/cf_recommender_${TS}.sql.gz"
    pg_dump "${DATABASE_URL}" --no-owner --no-privileges | gzip -9 > "${OUT_FILE}.tmp"
    mv -f "${OUT_FILE}.tmp" "${OUT_FILE}"
    chmod 600 "${OUT_FILE}"
    echo "[cf-db-backup] Saved backup: ${OUT_FILE} ($(du -h "${OUT_FILE}" | cut -f1))"
    find "${BACKUP_DIR}" -type f -name 'cf_recommender_*.sql.gz' -mtime +"${KEEP_DAYS}" -delete
else
    echo "[cf-db-backup] WARN: DATABASE_URL empty, skipping pg_dump" >&2
fi

if [ -d "${AVATAR_DIR}" ]; then
    REMOVED="$(find "${AVATAR_DIR}" -type f -mtime +7 -print -delete | wc -l || true)"
    echo "[cf-db-backup] Pruned ${REMOVED} expired avatar cache files (>7d)"
fi
