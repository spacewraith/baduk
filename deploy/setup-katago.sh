#!/usr/bin/env bash
# EC2에 KataGo AI 설치 (setup-ec2.sh로 서버를 설치한 뒤 한 번 실행)
#   sudo bash deploy/setup-katago.sh
#
# - KataGo(CPU 버전, 단일 실행 파일)와 신경망(87MB)을 /opt/baduk/katago 에 받는다
# - KataGo는 메모리를 약 500MB 쓰므로, 메모리가 2GB보다 작은 인스턴스(t3.micro 등)에는 2GB 스왑 파일을 만든다
# - 서버를 다시 켜면 자동으로 KataGo를 찾아 '중급·고급·최강(AI)' 봇에 쓴다
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "sudo로 실행해 주세요: sudo bash deploy/setup-katago.sh"; exit 1; fi

APP=/opt/baduk
SRC="$(cd "$(dirname "$0")/.." && pwd)"

echo "== 1. 필요한 프로그램 (unzip) =="
command -v unzip >/dev/null || { apt-get update; apt-get install -y unzip; }

echo "== 2. 메모리 확인 =="
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
SWAP_MB=$(awk '/SwapTotal/ {print int($2/1024)}' /proc/meminfo)
echo "   메모리 ${MEM_MB}MB, 스왑 ${SWAP_MB}MB"
if [ "$MEM_MB" -lt 1900 ] && [ "$SWAP_MB" -lt 1000 ]; then
  echo "   메모리가 작아서 2GB 스왑 파일을 만듭니다 (/swapfile)"
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 3. KataGo + 신경망 내려받기 =="
mkdir -p "$APP/katago" "$APP/data/katago_logs"
cp "$SRC/katago/analysis.cfg" "$APP/katago/analysis.cfg"
cp "$SRC/scripts/install-katago.js" "$APP/scripts/install-katago.js"
cd "$APP"
node scripts/install-katago.js
chown -R baduk:baduk "$APP/katago" "$APP/data"

echo "== 4. 서버 다시 시작 =="
systemctl restart baduk
echo "   KataGo가 신경망을 읽는 데 10~30초 걸립니다…"
for i in $(seq 1 40); do
  sleep 2
  if curl -s http://localhost/health | grep -q '"status":"ready"'; then
    echo "   준비 완료!"
    curl -s http://localhost/api/bot-info; echo
    exit 0
  fi
done
echo "   아직 준비 중이거나 실패했습니다. 로그를 확인하세요: journalctl -u baduk -n 50 | grep katago"
