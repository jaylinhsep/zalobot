#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ZALO_DIR="/root/zalo-tg"
VSV_DIR="/root/vsv-bot"

echo "=== 1. Cai dat goi he thong & Node.js 20 ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ffmpeg nano ca-certificates
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v\([0-9]*\).*/\1/')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

echo "=== 2. Tai va build zalo-tg (da tich hop 1 chieu + LocalPush + Recall) ==="
if [ ! -d "$ZALO_DIR/.git" ]; then
  git clone https://github.com/williamcachamwri/zalo-tg.git "$ZALO_DIR"
else
  cd "$ZALO_DIR" && git checkout -- . && git pull origin main
fi
cd "$ZALO_DIR"
npm ci
node "$SCRIPT_DIR/zalo-tg-patches/apply.mjs" "$ZALO_DIR"
npm run build
if [ ! -f "$ZALO_DIR/.env" ]; then
  cp "$ZALO_DIR/.env.example" "$ZALO_DIR/.env"
fi

echo "=== 3. Cai dat vsv-bot ==="
mkdir -p "$VSV_DIR"
cp "$SCRIPT_DIR/vsv-bot/package.json" "$VSV_DIR/"
cp "$SCRIPT_DIR/vsv-bot/index.js" "$VSV_DIR/"
cp "$SCRIPT_DIR/vsv-bot/dashboard.js" "$VSV_DIR/"
cp "$SCRIPT_DIR/vsv-bot/.env.example" "$VSV_DIR/.env.example"
if [ ! -f "$VSV_DIR/.env" ]; then
  cp "$VSV_DIR/.env.example" "$VSV_DIR/.env"
fi
cd "$VSV_DIR"
npm install

echo ""
echo "================================================================"
echo "CAI DAT XONG! Hay dien 2 file .env sau roi khoi chay PM2:"
echo "  1) nano $ZALO_DIR/.env   (dien TG_TOKEN va TG_GROUP_ID)"
echo "  2) nano $VSV_DIR/.env    (dien BOT_TOKEN va ADMIN_IDS)"
echo ""
echo "Sau khi dien xong, chay:"
echo "  pm2 start /root/zalo-tg/dist/index.js --name zalo-tg --cwd /root/zalo-tg --node-args='--disable-warning=DEP0205'"
echo "  pm2 start /root/vsv-bot/index.js --name vsv-bot --cwd /root/vsv-bot --node-args='--dns-result-order=ipv4first'"
echo "  pm2 save && pm2 startup"
echo "================================================================"
