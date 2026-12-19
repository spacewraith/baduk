#!/usr/bin/env bash
# EC2에 KataGo AI 설치 (setup-ec2.sh로 서버를 설치한 뒤 한 번 실행)
#   sudo bash deploy/setup-katago.sh
#
# - KataGo(CPU 버전)와 신경망(87MB)을 /opt/baduk/katago 에 받는다
# - 리눅스판 KataGo는 AppImage라서 systemd 서비스(baduk 사용자)에서는 FUSE 마운트 권한이 없어 그대로 실행되지 않는다.
#   설치 스크립트가 katago/squashfs-root/ 에 미리 풀어 두고, 서버는 그 안의 AppRun을 자동으로 쓴다 (KATAGO_PATH 설정 불필요)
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

echo "== 3-1. 서비스 계정(baduk)으로 실행되는지 확인 =="
KATAGO_RUN="$APP/katago/squashfs-root/AppRun"
[ -x "$KATAGO_RUN" ] || KATAGO_RUN="$APP/katago/katago"
if KATAGO_VER=$(sudo -u baduk "$KATAGO_RUN" version 2>&1); then
  echo "   ${KATAGO_VER%%$'\n'*}"
  echo "   실행 확인: $KATAGO_RUN"
else
  echo "   baduk 사용자로 KataGo를 실행하지 못했습니다: $KATAGO_RUN"
  echo "   ls $APP/katago/squashfs-root/usr/bin/ 에서 katago를 찾아 /etc/baduk.env에 KATAGO_PATH=그경로 를 넣어 보세요."
  exit 1
fi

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
