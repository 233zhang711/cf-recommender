#!/usr/bin/env bash
set -euo pipefail

BASE_DIR="/opt/cf-recommender"
RELEASES_DIR="${BASE_DIR}/releases"
STAGING_DIR="${BASE_DIR}/staging"
CURRENT_LINK="${BASE_DIR}/current"
KEEP_RELEASES=5

log() { echo "[cf-release] $*"; }
die() { echo "[cf-release] ERROR: $*" >&2; exit 1; }

wait_health() {
    local port="$1"
    local name="$2"
    for i in $(seq 1 15); do
        if curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1; then
            log "${name} (:${port}) health OK"
            return 0
        fi
        sleep 0.5
    done
    return 1
}

cmd_status() {
    local cur_target="(not initialized)"
    if [ -L "${CURRENT_LINK}" ]; then
        cur_target="$(basename "$(readlink -f "${CURRENT_LINK}")")"
    fi
    local stg_ver="(none)"
    if [ -f "${STAGING_DIR}/VERSION" ]; then
        stg_ver="$(cat "${STAGING_DIR}/VERSION")"
    fi
    echo "=== CF-Recommender Release Status ==="
    echo "Production active : ${cur_target}"
    echo "Staging build     : ${stg_ver}"
    echo "Prod API (:8020)  : $(curl -fsS --max-time 2 http://127.0.0.1:8020/api/v1/health 2>/dev/null || echo 'DOWN')"
    echo "Stage API (:8021) : $(curl -fsS --max-time 2 http://127.0.0.1:8021/api/v1/health 2>/dev/null || echo 'DOWN')"
    echo "Saved releases (newest first):"
    ls -1t "${RELEASES_DIR}" 2>/dev/null | head -n 10 | sed 's/^/  - /'
}

cmd_deploy_staging() {
    local archive="${1:-}"
    local ver_label="${2:-stg-$(date +%Y%m%d-%H%M%S)}"
    [ -n "${archive}" ] && [ -f "${archive}" ] || die "Archive not found: ${archive}"

    mkdir -p "${STAGING_DIR}/web" "${STAGING_DIR}/JS" "${STAGING_DIR}/cloud_api"
    tar -xzf "${archive}" -C "${STAGING_DIR}"
    echo "${ver_label}" > "${STAGING_DIR}/VERSION"
    log "Extracted ${archive} -> ${STAGING_DIR} (${ver_label})"

    sudo systemctl restart cf-cloud-api-staging
    wait_health 8021 "cf-cloud-api-staging" || die "Staging Cloud API failed health check!"
    log "Staging deployed successfully -> http://122.51.68.31/staging/"
}

cmd_promote() {
    local note="${1:-}"
    [ -d "${STAGING_DIR}/web" ] && [ -f "${STAGING_DIR}/cloud_api/app.py" ] || die "Staging directory incomplete"
    wait_health 8021 "cf-cloud-api-staging" || die "Refusing to promote: staging API is not healthy!"

    local ts
    ts="$(date +%Y%m%d-%H%M%S)"
    local rel_name="prod-${ts}"
    [ -n "${note}" ] && rel_name="prod-${ts}-${note//[^a-zA-Z0-9._-]/}"
    local rel_path="${RELEASES_DIR}/${rel_name}"
    local prev_target=""
    if [ -L "${CURRENT_LINK}" ]; then
        prev_target="$(readlink -f "${CURRENT_LINK}")"
    fi

    mkdir -p "${rel_path}"
    cp -a "${STAGING_DIR}/web" "${rel_path}/web"
    cp -a "${STAGING_DIR}/JS" "${rel_path}/JS"
    cp -a "${STAGING_DIR}/cloud_api" "${rel_path}/cloud_api"
    echo "${rel_name}" > "${rel_path}/VERSION"

    ln -sfn "${rel_path}" "${CURRENT_LINK}"
    log "Switched ${CURRENT_LINK} -> ${rel_name}"

    sudo systemctl restart cf-cloud-api
    if ! wait_health 8020 "cf-cloud-api"; then
        log "Prod health check FAILED! Rolling back..."
        if [ -n "${prev_target}" ] && [ -d "${prev_target}" ]; then
            ln -sfn "${prev_target}" "${CURRENT_LINK}"
            sudo systemctl restart cf-cloud-api
            wait_health 8020 "cf-cloud-api (rollback)" || true
        fi
        die "Promote aborted and rolled back to ${prev_target}"
    fi

    # Prune old releases beyond KEEP_RELEASES
    local count=0
    for d in $(ls -1t "${RELEASES_DIR}"); do
        count=$((count + 1))
        if [ "${count}" -gt "${KEEP_RELEASES}" ]; then
            local full="${RELEASES_DIR}/${d}"
            if [ "${full}" != "$(readlink -f "${CURRENT_LINK}")" ]; then
                rm -rf "${full}"
                log "Pruned old release: ${d}"
            fi
        fi
    done

    log "PROMOTE COMPLETE: ${rel_name} is now live at http://122.51.68.31/"
}

cmd_rollback() {
    local target_name="${1:-}"
    local cur_real=""
    [ -L "${CURRENT_LINK}" ] && cur_real="$(readlink -f "${CURRENT_LINK}")"

    local target_path=""
    if [ -n "${target_name}" ]; then
        target_path="${RELEASES_DIR}/${target_name}"
    else
        for d in $(ls -1t "${RELEASES_DIR}"); do
            local full="${RELEASES_DIR}/${d}"
            if [ "${full}" != "${cur_real}" ]; then
                target_path="${full}"
                break
            fi
        done
    fi

    [ -n "${target_path}" ] && [ -d "${target_path}" ] || die "No previous release available to roll back to"
    ln -sfn "${target_path}" "${CURRENT_LINK}"
    log "Rolling back ${CURRENT_LINK} -> $(basename "${target_path}")"
    sudo systemctl restart cf-cloud-api
    wait_health 8020 "cf-cloud-api" || die "Rollback health check failed!"
    log "ROLLBACK COMPLETE: live on $(basename "${target_path}")"
}

case "${1:-status}" in
    status)         cmd_status ;;
    deploy-staging) shift; cmd_deploy_staging "$@" ;;
    promote)        shift; cmd_promote "$@" ;;
    rollback)       shift; cmd_rollback "$@" ;;
    *)              die "Usage: cf-release {status|deploy-staging <tar.gz> [label]|promote [tag]|rollback [release]}" ;;
esac
