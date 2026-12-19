# 온라인 바둑 대국 서비스

브라우저에서 상대를 찾아 바로 두는 2인 실시간 바둑. 클라우드 컴퓨팅 기말 대체 프로젝트용 1차 구현본입니다.

## 구현된 기능 (발표 자료의 필수 기능)

| 기능 | 내용 |
|---|---|
| 바둑판 · 규칙 | 19줄 판, 착수, 돌 따내기, 금지수(이미 돌 있음 · 자충수 · 패), 통과 2번 시 계가, 기권 |
| 빠른 대전 | 버튼을 누르면 대기열에 들어가 먼저 기다리던 사람과 자동 매칭, 흑백 무작위 |
| 방 초대 | 방을 만들면 6자리 코드와 초대 링크 생성 → 친구가 링크로 입장하면 시작 |
| 실시간 대국 | 웹소켓으로 착수 즉시 양쪽 화면에 반영, 차례·남은 시간 표시, 시간 초과 시 패 |
| 재접속 | 새로고침하거나 연결이 끊겨도 다시 접속하면 하던 대국 그대로 복구 |
| 대국 기록 | 끝난 대국을 데이터베이스에 저장, 로비에 최근 대국 표시 |

### 3단계: 계정 · 레이팅 · 시간 설정 · 소리

| 기능 | 내용 |
|---|---|
| 데이터베이스 | 운영은 **AWS RDS for PostgreSQL**, 내 컴퓨터에서는 Node.js 내장 **SQLite**(`data/baduk.db`). 테이블 3개: `users`(계정·레이팅·전적), `sessions`(로그인 상태), `games`(대국 기록·기보·레이팅 변화). 예전 `data/games.jsonl` 기록은 처음 실행할 때 자동으로 옮겨짐 (`server/db.js`) |
| 계정 | 회원가입 · 로그인 · 로그아웃. 비밀번호는 **scrypt 해시**로만 저장(원문 저장 안 함). 로그인 상태는 `HttpOnly` 쿠키로 유지(30일), 웹소켓 연결 때 쿠키로 사용자 확인. 로그인 시도는 IP당 5분에 20번으로 제한. 로그인 안 해도 손님으로 대국 가능 |
| 레이팅 | **Elo** 방식. 처음 1500점, 처음 20판은 K=40 그 뒤 K=24. 회원 두 명이 둔 **빠른 대전**만 반영(방 초대=친선, 봇=연습). 결과 화면에 `1500 → 1520 (+20)` 표시, 로비에 랭킹 Top 10, 이름을 누르면 프로필(레이팅·전적·승률·최근 대국). 빠른 대전은 같은 설정을 고른 사람 중 레이팅이 가장 가까운 사람과 연결 |
| 시간 설정 | 로비의 **대국 설정**에서 판 크기(9·13·19줄), 기본 시간(없음·1·3·5·10·20·30분), 초읽기(없음·10초/20초/30초 3회·30초 5회·60초 3회)를 고름. 빠른 대전·방 만들기·봇 대전 모두 적용. 빠른 대전은 같은 설정끼리만 매칭. 시간 규칙은 서버와 화면이 같은 파일(`public/clock.js`)을 씀 |
| 초읽기 음성 | 내 차례에 시간이 얼마 안 남으면 소리 내어 세어 줌: "삼십 초", "이십 초", 10초부터 "열, 아홉, … 하나". 초읽기에 들어가면 "초읽기 시작, 3회", 횟수를 쓰면 "초읽기 2회 남았습니다", 마지막이면 "마지막 초읽기입니다". 브라우저의 한국어 음성(TTS)을 쓰고, 한국어 음성이 없으면 '삐' 소리로 셈 |
| 바둑돌 소리 | 돌을 놓을 때 '딱' 소리, 돌을 따내면 '달그락' 소리. 음원 파일 없이 Web Audio로 합성 (`public/sound.js`). 대국 패널에서 효과음·초읽기 음성을 각각 끄고 켤 수 있음 |

### 4단계: AI (KataGo)

| 기능 | 내용 |
|---|---|
| KataGo AI 봇 | 오픈소스 바둑 AI **[KataGo](https://github.com/lightvector/KataGo)**를 서버에서 따로 실행해 두고, 봇 차례마다 지금까지의 수순을 보내 둘 수를 받아옴 (`server/katago.js`). 신경망은 프로 기사 수준의 `g170e-b20c256x2` |
| 난이도 5단계 | **입문 · 초급**: 내장 봇(규칙 기반) / **중급**: KataGo 신경망의 직감(정책)에서 상위 후보 중 확률적으로 골라 가끔 실수 / **고급**: 16번 탐색 / **최강**: 40번 탐색. CPU 2개 기준 고급 약 1초, 최강 약 3초 |
| AI 형세 판단 | KataGo 봇 대국에서 매 수마다 **흑·백 승률 막대**와 **몇 집 앞서는지** 표시 |
| 자동 대체 | KataGo가 없거나 꺼지면 로비에 "KataGo AI 꺼짐"이 뜨고 중급·고급·최강은 선택 불가, 입문·초급(내장 봇)은 그대로 동작. 대국 중 KataGo 오류가 나면 그 수만 내장 봇이 둠 |

**연결 방식:** KataGo를 '분석 엔진' 모드(`katago analysis`)로 띄우고 표준 입출력으로 JSON을 한 줄씩 주고받습니다. 분석 엔진은 질문 여러 개를 동시에 처리하므로 봇 대국이 여러 판이어도 KataGo 하나로 충분합니다. 우리 서버와 규칙(면적 계산·자충수 금지·동형반복 금지)을 맞추고, `friendlyPassOk: false`로 KataGo가 상대의 죽은 돌을 다 따낸 뒤에만 통과하게 해서 우리 계가(죽은 돌 자동 판단 없음)와 결과가 맞도록 했습니다.

```
서버 ──{"moves":[["B","E5"],["W","C5"]],"rules":{...},"komi":6.5,"maxVisits":40}──▶ KataGo
서버 ◀──{"moveInfos":[{"move":"D4","order":0,...}],"rootInfo":{"winrate":0.34,"scoreLead":-1.5}}── KataGo
```

### AI(KataGo) 설치

**내 컴퓨터 (윈도우·리눅스 공통, 한 번만):**

```bash
npm run katago:install      # KataGo v1.16.4(CPU) + 신경망(87MB)을 GitHub에서 받아 katago/ 폴더에 넣음
node server/index.js        # 서버 창에 "[katago] 준비 완료"가 뜨면 성공
```

**EC2 (setup-ec2.sh로 서버를 설치한 뒤 한 번만):**

```bash
cd ~/baduk && git pull
sudo bash deploy/setup-ec2.sh       # 새 코드 배포
sudo bash deploy/setup-katago.sh    # KataGo + 신경망 설치, 메모리 2GB 미만이면 스왑 2GB 자동 생성, 재시작
curl -s http://localhost/health      # "ai":{"status":"ready",...} 이면 성공
```

- KataGo는 메모리를 약 **500MB** 씁니다. `t3.micro`(1GB)에서는 스크립트가 스왑을 만들어 주지만, 여유 있게 쓰려면 **`t3.small`(2GB)**을 추천합니다.
- 리눅스용 KataGo는 **AppImage** 형식입니다. AppImage는 실행할 때 FUSE로 자기 자신을 마운트하는데, systemd 서비스(`baduk` 사용자)에는 그 권한이 없어 `fusermount3: mount failed: Operation not permitted`와 함께 종료됩니다(code 127). 그래서 설치 스크립트가 `katago --appimage-extract`로 `katago/squashfs-root/`에 미리 풀어 두고, 서버는 그 안의 `AppRun`을 자동으로 찾아 실행합니다. 따로 라이브러리를 설치하거나 `KATAGO_PATH`를 지정할 필요는 없습니다.
- 이미 설치된 서버라면 `sudo bash deploy/setup-katago.sh`를 다시 실행하면 압축만 풀고 재시작합니다. 손으로 고치려면 `/opt/baduk/katago`에서 `sudo ./katago --appimage-extract && sudo chown -R baduk:baduk squashfs-root`를 실행하세요.
- 실행 파일·신경망은 용량이 커서 GitHub에 올리지 않습니다(`.gitignore`). 각자 설치 스크립트로 받습니다.
- 속도 조절(환경변수, `/etc/baduk.env`): `KATAGO_VISITS_NORMAL`(고급, 기본 16), `KATAGO_VISITS_HARD`(최강, 기본 40). 위치를 바꾸려면 `KATAGO_PATH`, `KATAGO_MODEL`, `KATAGO_CONFIG`.

### API (데이터베이스와 연결된 주소)

| 주소 | 설명 |
|---|---|
| `POST /api/signup` `{username, password}` | 회원가입 + 로그인 쿠키 발급 |
| `POST /api/login` `{username, password}` | 로그인 |
| `POST /api/logout` | 로그아웃 (세션 삭제) |
| `GET /api/me` | 지금 로그인한 사용자 |
| `GET /api/leaderboard` | 레이팅 순위 |
| `GET /api/users/아이디` | 프로필 + 최근 대국 |
| `GET /api/games` | 전체 최근 대국 |
| `GET /health` | 서버 상태 (접속자·진행 중 대국·대기열) |

### 심화 기능 (2단계)

| 기능 | 내용 |
|---|---|
| 봇 대전 | 로비의 **봇과 연습하기**에서 난이도를 골라 혼자 대국. 사람이 흑. 입문·초급은 내장 봇(`server/bot.js`), 중급·고급·최강은 KataGo AI (4단계 참고) |
| 3D 대국 장면 | 네온 조명이 비치는 어두운 바의 둥근 테이블에서 대국. 건너편에 상대 캐릭터 **돌돌이**가 앉아 있음. 드래그로 시점 회전, 휠·두 손가락으로 확대, 클릭(탭)으로 착수. 패널의 체크박스로 2D 판과 전환 |
| 기보 | 대국 패널에 수순을 `12. ○ D4` 형식으로 표시 |
| 캐릭터 반응 | 돌을 따내거나 따이면 놀라거나 기뻐하고, 상대 차례엔 생각하는 표정, 대국이 끝나면 승패에 따라 반응 (말풍선 대사 포함). 사람끼리 둘 때는 상대의 아바타 역할 |

**내장 봇의 원리 (입문·초급):** 수읽기(탐색) 없이 모든 빈 자리를 한 번씩 검토해 점수를 매기는 규칙 기반 봇입니다. 따내기 · 단수 탈출 · 단수 몰기에 가산점, 자충 · 1선 · 내 집 메우기는 감점하고, 세력 지도(돌마다 주변 3칸에 영향력)를 그려 경계선에 두도록 합니다. '쉬움'은 세력 판단을 빼고 무작위성을 크게 줘서 실수를 자주 합니다. 한 수 계산은 19줄에서도 1ms 이내라 서버 부담이 거의 없습니다. 봇끼리 대국시켜 보면 '보통'이 '쉬움'을 9줄 28/30, 13줄 9/10, 19줄 6/6으로 이깁니다. 바둑을 둘 줄 아는 사람에게는 '보통'도 쉬운 수준입니다.

**3D 장면 (`public/scene3d.js`):** 외부 라이브러리 없이 브라우저의 WebGL로 직접 구현했습니다. 기본 도형(구·원기둥·상자·평면)을 만들어 조합하고, 셰이더에서 조명 5개(천장 램프, 분홍·청록 네온, 촛불, TV)와 안개를 계산합니다. 바둑판 무늬·캐릭터 얼굴·TV 화면은 캔버스에 그린 그림을 텍스처로 입힙니다. 클릭한 화면 좌표에서 광선을 쏴서 바둑판 면과 만나는 점을 구해 교차점을 찾습니다(레이캐스팅). WebGL을 지원하지 않는 브라우저에서는 자동으로 2D 판만 나옵니다.

**캐릭터 돌돌이:** 흰 바둑돌 몸에 검은 바둑돌 모자를 쓴 오리지널 캐릭터입니다. 표정(기본 · 생각 · 기쁨 · 놀람 · 슬픔)은 얼굴 텍스처를 다시 그려 바꾸고, 기분에 따라 몸을 기울이거나 들썩이고 팔을 움직입니다. 가끔 눈을 깜빡입니다.

**규칙 판정은 모두 서버에서** 합니다. 화면은 서버가 보내 준 판 상태를 그리기만 하므로 두 사람의 판이 어긋나지 않습니다.

## 서비스 구성 (AWS EC2 + RDS)

```
 브라우저 ──HTTP/WebSocket(80, 443)──▶ EC2 (Ubuntu)
                                        ├─ Nginx        80/443 → 127.0.0.1:3000, /ws 웹소켓 중계
                                        └─ Node.js 서버  server/index.js  (systemd 서비스 'baduk')
                                               │  매칭 · 방 · 진행 중 대국: 서버 메모리
                                               ├─ KataGo AI (자식 프로세스, JSON으로 대화) — 봇 대전·형세 판단
                                               │
                                               └──5432 (SSL)──▶ RDS for PostgreSQL (사설 서브넷, 외부 접속 불가)
                                                                 users · sessions · games
```

- **EC2**: 웹 화면 배포, 매칭, 실시간 대국(웹소켓)을 맡습니다. 진행 중인 대국은 서버 메모리에 있습니다.
- **RDS (PostgreSQL)**: 계정, 로그인 세션, 끝난 대국 기록, 레이팅을 저장합니다. EC2를 다시 만들거나 재시작해도 데이터가 남습니다. 자동 백업도 됩니다.
- DB는 환경변수로 고릅니다. `DB_HOST`(또는 `DATABASE_URL`)가 있으면 **PostgreSQL(RDS)**을 쓰고, 없으면 내 컴퓨터용 **SQLite 파일**(`data/baduk.db`)을 씁니다. 코드는 한 벌이고, SQL은 `server/db.js`에 있습니다.

## 실행 방법 (내 컴퓨터)

Node.js **22.13 이상**이 필요합니다.

```bash
npm install          # PostgreSQL 드라이버(pg) 설치
node server/index.js # 또는 npm start  → DB 설정이 없으면 SQLite(data/baduk.db) 사용
```

`ExperimentalWarning: SQLite is an experimental feature` 경고가 한 줄 나올 수 있는데, 정상입니다.

브라우저에서 http://localhost:3000 을 두 개(일반 창 + 시크릿 창) 열고, 양쪽에서 **빠른 대전**을 누르면 대국이 시작됩니다.

테스트: `npm test` (SQLite). PostgreSQL로도 확인하려면 테스트 전용 DB를 만들고 아래처럼 실행합니다. 이 DB의 표는 테스트가 비우니 주의하세요.

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/baduk_test npm test
```

### 설정 (환경변수)

| 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` | 3000 | 서버 포트 |
| `HOST` | 0.0.0.0 | 받을 주소. EC2에서 Nginx 뒤에 둘 때는 `127.0.0.1` |
| `KOMI` | 6.5 | 덤 |
| `DATA_DIR` | `./data` | SQLite 파일, 예전 `games.jsonl` 위치 |
| `DB_HOST` | (없음) | RDS 엔드포인트. **있으면 PostgreSQL 사용** |
| `DB_PORT` / `DB_NAME` | 5432 / baduk | |
| `DB_USER` / `DB_PASSWORD` | | RDS 마스터(또는 앱 전용) 사용자 |
| `DATABASE_URL` | | `postgres://user:pass@host:5432/baduk`. `DB_*` 대신 한 줄로 쓸 때 |
| `DB_SSL` | 자동 | `verify`(인증서 확인, 권장), `require`(암호화만), `off` 중 하나. `DB_SSL_CA`가 있으면 verify, 원격 호스트면 require, localhost면 off |
| `DB_SSL_CA` | | RDS 인증서 묶음 파일 (`global-bundle.pem`) |
| `DB_POOL_MAX` | 10 | DB 연결 수 |

예시는 [`.env.example`](.env.example)에 있습니다.

## 폴더 구조

```
server/
  index.js        게임 서버: 화면 파일 배포, 매칭, 방 관리, 실시간 동기화
  game.js         바둑 규칙 엔진 (착수·따내기·금지수·계가·시계)
  bot.js          내장 바둑 봇 (입문/초급)
  katago.js       KataGo AI 연동 (분석 엔진 실행 · 질문 · 대답 해석 · 형세)
  ws.js           웹소켓 서버 (외부 라이브러리 없이 구현)
  db.js           데이터베이스: 계정·세션·대국 기록·레이팅 (SQL 한 벌, 아래 드라이버 중 하나로 실행)
  db-postgres.js  PostgreSQL(RDS) 드라이버 — 연결 풀, SSL, 트랜잭션
  db-sqlite.js    SQLite 드라이버 (개발용)
public/
  index.html, style.css, app.js   브라우저 화면 (로비 / 대기 / 대국)
  clock.js     시간 규칙 (기본 시간 + 초읽기) — 서버도 같은 파일을 씀
  sound.js     바둑돌 소리 · 초읽기 음성
  scene3d.js   3D 대국 장면 (WebGL)
scripts/
  sqlite-to-postgres.js   기존 SQLite 데이터를 RDS로 옮기기 (한 번만)
  install-katago.js       KataGo + 신경망 내려받기 (npm run katago:install)
katago/
  analysis.cfg            KataGo 설정 (여기에 실행 파일·신경망이 설치됨)
tools/
  fake-katago.js          테스트용 가짜 KataGo (같은 JSON 형식으로 대답, 실력 없음)
deploy/
  setup-ec2.sh        EC2 설치 스크립트 (Node.js·Nginx·systemd·RDS 인증서)
  setup-katago.sh     EC2에 KataGo AI 설치 (AppImage 풀기, 스왑 자동 생성)
  baduk.service       systemd 서비스 (자동 시작·재시작)
  nginx-baduk.conf    Nginx 설정 (80 → 3000, 웹소켓)
test/
  game.test.js   규칙 · 초읽기 시계 테스트
  db.test.js     회원가입 · 로그인 · Elo 레이팅 테스트 (SQLite, 선택적으로 PostgreSQL)
  bot.test.js    봇 테스트 (따내기·단수 탈출·끝까지 두기·난이도 차이)
  katago.test.js KataGo 연동 테스트 (좌표 변환·규칙·가짜 엔진과 통신·설치돼 있으면 진짜 KataGo로 한 수)
```

### 한 수가 전달되는 과정 (발표 슬라이드 8번과 같은 흐름)

1. 사용자가 바둑판을 클릭 → `app.js`가 `{e:"move", d:{x,y}}`를 웹소켓으로 전송
2. `index.js`가 받아서 `game.js`의 `play()` 호출
3. `game.js`가 차례·금지수 검사, 따낸 돌 계산 (규칙 위반이면 그 사람에게만 알림)
4. `index.js`가 두 사람에게 새 판 상태(`state`) 전송 → 양쪽 화면 갱신
5. 대국이 끝나면 `db.js`가 RDS에 레이팅을 반영하고(트랜잭션 + 행 잠금) 기록을 저장

## AWS 배포 (EC2 + RDS)

리전은 서울(`ap-northeast-2`) 기준입니다. 프리 티어 범위에서 할 수 있습니다.

### 1. 보안 그룹 2개 만들기 (VPC → 보안 그룹)

| 이름 | 인바운드 규칙 |
|---|---|
| `baduk-web-sg` (EC2용) | HTTP 80: 0.0.0.0/0 · HTTPS 443: 0.0.0.0/0 · SSH 22: **내 IP만** |
| `baduk-db-sg` (RDS용) | PostgreSQL 5432: 소스 = **`baduk-web-sg`** (IP가 아니라 보안 그룹 지정) |

이렇게 하면 DB에는 EC2만 접속할 수 있습니다.

### 2. RDS 만들기 (RDS → 데이터베이스 생성)

- 엔진: **PostgreSQL** (16 이상), 템플릿: **프리 티어**
- DB 인스턴스 식별자: `baduk-db`, 마스터 사용자: `baduk_admin`, 비밀번호를 정해서 적어 두기
  (`$`, `'`, `"`, 공백이 없는 비밀번호를 권장합니다. 설정 파일에서 문제가 될 수 있습니다.)
- 인스턴스 클래스: `db.t4g.micro` (또는 `db.t3.micro`), 스토리지 20GB
- 연결: 퍼블릭 액세스 **아니요**, VPC 보안 그룹은 `baduk-db-sg`
- 추가 구성 → **초기 데이터베이스 이름: `baduk`** (꼭 입력하세요. 비우면 DB가 만들어지지 않습니다)
- 자동 백업은 켜 둡니다 (기본 7일).
- 만들어지면 **엔드포인트**를 복사합니다. 예: `baduk-db.xxxxxxxx.ap-northeast-2.rds.amazonaws.com`

표(users, sessions, games)는 서버가 처음 켜질 때 자동으로 만듭니다.

### 3. EC2 만들기 (EC2 → 인스턴스 시작)

- AMI: **Ubuntu Server 24.04 LTS**, 유형: `t3.micro` (또는 `t2.micro`). KataGo AI까지 켤 거면 `t3.small` 추천
- 키 페어 생성, 보안 그룹은 `baduk-web-sg`, **RDS와 같은 VPC**
- (권장) 탄력적 IP를 할당해 연결하면, 인스턴스를 껐다 켜도 주소가 바뀌지 않습니다.

### 4. EC2에 설치

```bash
ssh -i 내키.pem ubuntu@<EC2 퍼블릭 IP>
git clone <우리 저장소 주소> baduk && cd baduk
sudo bash deploy/setup-ec2.sh
```

스크립트가 Node.js 22, Nginx, psql을 설치합니다. 그다음 코드를 `/opt/baduk`에 복사하고, RDS 인증서를 내려받고, systemd 서비스와 Nginx 설정을 등록합니다.
처음 실행하면 설정 파일 `/etc/baduk.env`를 만들어 줍니다. 이 파일에 RDS 정보를 채웁니다.

```bash
sudo nano /etc/baduk.env    # DB_HOST=엔드포인트, DB_USER, DB_PASSWORD 채우기
sudo systemctl restart baduk
curl http://localhost/health
# {"ok":true,"db":{"kind":"postgres","ok":true},...}  ← RDS 연결 성공
```

브라우저에서 `http://<EC2 퍼블릭 IP>` 로 접속합니다. 포트 번호는 붙이지 않습니다. 80번 포트의 Nginx가 요청을 받습니다.

**연결이 안 될 때**: `journalctl -u baduk -n 50`으로 로그를 봅니다. 대부분 원인은 둘 중 하나입니다.
- `baduk-db-sg`의 인바운드 소스가 `baduk-web-sg`가 아닌 경우
- 엔드포인트·비밀번호 오타

직접 확인하려면 다음 명령을 씁니다.
`psql "host=<엔드포인트> dbname=baduk user=baduk_admin sslmode=verify-full sslrootcert=/opt/baduk/certs/global-bundle.pem"`

### 5. 기존 데이터 옮기기 (선택, 한 번만)

내 컴퓨터에서 쓰던 `data/baduk.db`의 계정, 레이팅, 대국 기록을 RDS로 옮깁니다. 스크립트는 RDS의 표가 비어 있을 때만 동작합니다.

```bash
cd /opt/baduk
sudo -u baduk bash -c 'set -a; . /etc/baduk.env; set +a; node scripts/sqlite-to-postgres.js data/baduk.db'
sudo systemctl restart baduk
```

### 6. 코드 업데이트 배포

```bash
cd ~/baduk && git pull && sudo bash deploy/setup-ec2.sh   # 설정 파일은 그대로 두고 코드만 바꾼 뒤 재시작
```

### 7. HTTPS (도메인이 있을 때)

Route 53 등에서 도메인 A 레코드를 EC2 탄력적 IP로 연결한 뒤 아래 명령을 실행합니다.

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d 내도메인.com
```

화면은 자동으로 `wss://`로 웹소켓에 연결하고, 로그인 쿠키에는 `Secure`가 붙습니다(Nginx가 `X-Forwarded-Proto`를 전달).

### 운영 · 모니터링

- 서버 로그: `journalctl -u baduk -f`, 재시작: `sudo systemctl restart baduk`
- `GET /health`는 DB 연결까지 확인합니다. DB가 끊기면 **503**을 돌려주므로 ALB 헬스체크나 CloudWatch Synthetics에 쓸 수 있습니다.
- RDS 화면의 모니터링 탭에서 CPU, 연결 수, 저장 공간을 확인합니다. 백업과 스냅샷은 RDS가 자동으로 합니다.
- 비밀번호는 `/etc/baduk.env`(권한 640, root:baduk)에만 있고 git에는 올라가지 않습니다(`.gitignore`). 더 안전하게 하려면 AWS Secrets Manager에 두고 EC2 IAM 역할로 읽게 할 수 있습니다.

### Docker로 실행할 때

```bash
docker build -t baduk-online .
docker run -d -p 80:3000 --env-file /etc/baduk.env -e HOST=0.0.0.0 \
  -v /opt/baduk/certs:/opt/baduk/certs:ro --name baduk baduk-online
```

## 다음 단계 (아이디어)

- **서버 여러 대로 확장 (ALB + Auto Scaling)**: DB는 이미 RDS로 공유됩니다. 남은 건 진행 중인 방과 대기열입니다. 이 상태를 ElastiCache(Redis)로 옮기거나, ALB 스티키 세션으로 같은 방 사람을 같은 서버에 묶어야 합니다.
- **HTTPS를 ALB + ACM 인증서로**: EC2 여러 대 앞에 둘 때
- **비밀번호 관리**: Secrets Manager + IAM 역할, 또는 RDS IAM 인증
- **3D 캐릭터 모델 교체**: VRoid Studio 등으로 직접 만든 3D 모델(VRM)을 Three.js로 불러와 돌돌이 대신 앉힙니다. 표정은 지금처럼 `react()`에 기분(idle/think/happy/surprised/sad)만 넘겨주면 됩니다.
- **AI 서버 분리**: KataGo를 GPU 인스턴스(예: `g4dn.xlarge`) 한 대에 두고 게임 서버 여러 대가 함께 쓰기
- **대국 후 AI 복기**: 끝난 대국의 기보를 KataGo로 분석해 승률 그래프와 실수한 수 표시

## 현재 한계

- 계가 시 **죽은 돌을 자동으로 판단하지 않습니다.** 끝내기 전에 죽은 돌은 따내고 통과해야 정확합니다. (중국식 면적 계산)
- 진행 중인 방은 EC2 서버 메모리에 있습니다. 그래서 서버를 재시작하면 진행 중이던 대국은 사라집니다. 계정, 레이팅, 끝난 대국 기록은 RDS에 남습니다. 같은 이유로 지금은 **EC2 한 대** 구성입니다.
- 비밀번호 찾기·변경 기능은 아직 없습니다.

## 직접 확인해 보기 (체크리스트)

같은 컴퓨터에서 **일반 창 + 시크릿 창**(Ctrl+Shift+N)을 열면 두 사람처럼 테스트할 수 있습니다. 로그인 쿠키가 창마다 따로라서 서로 다른 계정으로 로그인됩니다.

1. 서버 실행 → `[db] 예전 대국 기록 3개를 데이터베이스로 옮겼습니다` (처음 한 번) → 로비 '최근 대국'에 예전 기록이 보이는지
2. 일반 창에서 회원가입(예: 재희 / 6자 이상 비밀번호) → 오른쪽 위 카드에 `재희 님 · 레이팅 1500`
3. 시크릿 창에서 다른 아이디로 회원가입 (같은 아이디로 하면 "이미 있는 아이디" 오류)
4. 두 창 모두 대국 설정을 **9줄 · 기본 시간 없음(초읽기만) · 10초 3회**로 맞추고 **빠른 대전** → 대국 패널에 `초읽기 10초 3회 · 레이팅 대국`
5. 돌을 놓을 때마다 '딱' 소리, 돌을 따내면 '달그락' 소리
6. 내 차례에 가만히 기다리기 → "초읽기 시작, 3회" → "열, 아홉 … 하나" → "초읽기 2회 남았습니다", 시계가 `8초 · 2회`처럼 바뀜
7. 한쪽이 기권 → 결과에 `레이팅 1500 → 1520 (+20)` / `1500 → 1480 (-20)`
8. 로비로 → 랭킹에 두 사람, 이름을 누르면 프로필(전적·승률·최근 대국)
9. 새로고침해도 로그인 유지 → 로그아웃 → 다시 로그인
10. 다른 설정끼리는 매칭되지 않는지: 한 창은 9줄, 다른 창은 19줄로 빠른 대전 → 둘 다 '상대를 찾는 중'
11. 봇 대전: 13줄 · 3분 · 30초 3회로 돌돌이와 대국 → 시계 `3:00`, 기본 시간이 30초 남으면 "삼십 초" 안내
12. AI: `npm run katago:install` 후 서버 재시작 → 로비 '봇과 연습하기'에 "KataGo가 둡니다" → 9줄 · **최강** 선택 → 돌돌이 이름에 `KataGo AI`, 한 수 두면 2~4초 뒤 AI가 두고 오른쪽 **AI 형세 판단**에 승률 막대와 "백이 약 3.2집 앞서요" 같은 문구
13. 데이터베이스 안을 직접 보고 싶으면: 내 컴퓨터는 [DB Browser for SQLite](https://sqlitebrowser.org/)로 `data/baduk.db`, EC2에서는 `psql`로 RDS에 접속 (비밀번호 칸은 해시만 보임)
