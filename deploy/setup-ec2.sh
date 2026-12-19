#!/usr/bin/env bash
# EC2(Ubuntu 22.04 / 24.04) 한 대에 바둑 서버를 설치한다.
#   - Node.js 22, Nginx 설치
#   - 코드를 /opt/baduk 에 복사하고 npm ci
#   - RDS SSL 인증서 묶음 다운로드
#   - /etc/baduk.env (설정 파일) 만들기 — 처음 한 번만, 값은 직접 채워야 함
#   - systemd 서비스 + Nginx 설정 등록
#
# 사용법 (EC2에 SSH로 접속해서, 이 저장소를 clone한 폴더에서):
#   sudo bash deploy/setup-ec2.sh
# 코드를 고친 뒤 다시 배포할 때도 같은 명령 (설정 파일은 그대로 둠)
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "sudo로 실행해 주세요: sudo bash deploy/setup-ec2.sh"; exit 1; fi

SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP=/opt/baduk
ENV_FILE=/etc/baduk.env

echo "== 1. 패키지 설치 (Node.js 22, Nginx) =="
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  apt-get update
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
apt-get install -y nginx postgresql-client
node -v

echo "== 2. 실행용 사용자와 폴더 =="
id baduk >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin baduk
mkdir -p "$APP/data" "$APP/certs"

echo "== 3. 코드 복사 + 패키지 설치 =="
if [ "$SRC" != "$APP" ]; then
  rm -rf "$APP/server" "$APP/public" "$APP/scripts" "$APP/deploy"
  cp -r "$SRC/server" "$SRC/public" "$SRC/scripts" "$SRC/deploy" "$SRC/package.json" "$SRC/package-lock.json" "$APP/"
  # 예전 대국 기록(jsonl)과 SQLite 파일은 처음 한 번만 복사 (RDS로 옮길 때 사용)
  for f in games.jsonl baduk.db; do
    if [ -f "$SRC/data/$f" ] && [ ! -f "$APP/data/$f" ]; then cp "$SRC/data/$f" "$APP/data/"; fi
  done
fi
# KataGo AI 설정 파일 (실행 파일·신경망은 setup-katago.sh로 따로 받고, 다시 배포해도 지우지 않음)
mkdir -p "$APP/katago"
cp "$SRC/katago/analysis.cfg" "$APP/katago/analysis.cfg"
cd "$APP"
npm ci --omit=dev

echo "== 4. RDS SSL 인증서 묶음 =="
curl -fsSL -o "$APP/certs/global-bundle.pem" https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
chown -R baduk:baduk "$APP"

echo "== 5. 설정 파일 $ENV_FILE =="
if [ ! -f "$ENV_FILE" ]; then
  cp "$SRC/.env.example" "$ENV_FILE"
  chown root:baduk "$ENV_FILE"
  chmod 640 "$ENV_FILE"
  NEED_EDIT=1
  echo "   새로 만들었습니다. RDS 엔드포인트·사용자·비밀번호를 채워 주세요: sudo nano $ENV_FILE"
else
  NEED_EDIT=0
  echo "   이미 있어서 그대로 둡니다."
fi

echo "== 6. systemd 서비스 =="
cp "$APP/deploy/baduk.service" /etc/systemd/system/baduk.service
systemctl daemon-reload
systemctl enable baduk >/dev/null

echo "== 7. Nginx (80번 → 3000번, 웹소켓 포함) =="
cp "$APP/deploy/nginx-baduk.conf" /etc/nginx/sites-available/baduk
ln -sf /etc/nginx/sites-available/baduk /etc/nginx/sites-enabled/baduk
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx || systemctl restart nginx

if [ "$NEED_EDIT" = 1 ]; then
  echo
  echo "다음 단계:"
  echo "  1) sudo nano $ENV_FILE   (DB_HOST, DB_USER, DB_PASSWORD 채우기)"
  echo "  2) sudo systemctl restart baduk"
  echo "  3) curl http://localhost/health   → \"db\":{\"kind\":\"postgres\",\"ok\":true}"
else
  systemctl restart baduk
  sleep 2
  systemctl --no-pager --lines=5 status baduk || true
  curl -s http://localhost/health || true
  echo
fi
echo "로그 보기: journalctl -u baduk -f"
if [ ! -f "$APP/katago/katago" ]; then
  echo "AI(KataGo)도 켜려면: sudo bash deploy/setup-katago.sh"
fi
