#!/usr/bin/env bash
# 一键为 CF-Recommender 绑定域名并签发 Let's Encrypt 免费 HTTPS 证书（含自动续期）
# 用法: sudo bash deploy/setup_https.sh <your-domain.com> <your-email@example.com>
set -euo pipefail

if [ "$#" -lt 2 ]; then
    echo "用法: sudo bash $0 <域名> <邮箱>"
    echo "示例: sudo bash $0 cf.example.com admin@example.com"
    exit 1
fi

DOMAIN="$1"
EMAIL="$2"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROUTES_SRC="${SCRIPT_DIR}/nginx-cf-recommender-routes.conf"
TEMPLATE="${SCRIPT_DIR}/nginx-cf-recommender-https.conf.example"
NGINX_ROUTES="/etc/nginx/snippets/cf-recommender-routes.conf"
NGINX_SITE="/etc/nginx/sites-available/cf-recommender"
NGINX_LINK="/etc/nginx/sites-enabled/cf-recommender"

if [ "$(id -u)" -ne 0 ]; then
    echo "请使用 sudo 运行本脚本"
    exit 1
fi

if [ ! -f "$TEMPLATE" ] || [ ! -f "$ROUTES_SRC" ]; then
    echo "找不到模板文件: $TEMPLATE 或 $ROUTES_SRC"
    exit 1
fi

echo "[1/5] 安装 certbot（如未安装）..."
if ! command -v certbot >/dev/null 2>&1; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq certbot
fi

echo "[2/5] 准备 ACME 验证目录与共享路由片段..."
mkdir -p /var/www/certbot /etc/nginx/snippets /etc/letsencrypt/renewal-hooks/deploy
cp -f "$ROUTES_SRC" "$NGINX_ROUTES"

echo "[3/5] 使用 webroot 签发 Let's Encrypt 免费证书 (${DOMAIN})..."
certbot certonly --webroot -w /var/www/certbot \
    -d "${DOMAIN}" \
    -d "www.${DOMAIN}" \
    --email "${EMAIL}" \
    --agree-tos \
    --non-interactive \
    --keep-until-expiring

echo "[4/5] 渲染统一 Nginx HTTPS 配置并切换..."
sed "s/233zhang\.top/${DOMAIN}/g" "$TEMPLATE" > "$NGINX_SITE"
ln -sf "$NGINX_SITE" "$NGINX_LINK"
printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
nginx -t
systemctl reload nginx

echo "[5/5] 启用 certbot 自动续期定时器..."
systemctl enable --now certbot.timer >/dev/null 2>&1 || true

echo "================================================================"
echo "✅ HTTPS 配置完成！"
echo "   正式版: https://${DOMAIN}/"
echo "   预发版: https://${DOMAIN}/staging/"
echo "   运维台: https://${DOMAIN}/ops.html"
echo "   油猴脚本: https://${DOMAIN}/codeforces.user.js"
echo "提示: 请确保云服务器防火墙已放行 TCP 443 端口，并将 .env 中 CORS_ALLOW_ORIGINS 加入 https://${DOMAIN}"
echo "================================================================"
