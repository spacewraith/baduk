// KataGo AI 설치: 실행 파일 + 신경망을 GitHub에서 받아 katago/ 폴더에 넣는다.
//   npm run katago:install            (윈도우·리눅스 모두)
//   node scripts/install-katago.js --no-avx2   (아주 오래된 CPU라 AVX2가 없을 때)
//
// 받는 것
//   1) KataGo v1.16.4 CPU 버전(Eigen) — 그래픽카드 없이 CPU로 계산.
//      리눅스판은 AppImage 형식이다. AppImage는 실행할 때 FUSE로 자기 자신을 마운트하는데,
//      systemd 서비스(baduk 사용자)에서는 마운트 권한이 없어 실패한다(fusermount3: Operation not permitted, code 127).
//      그래서 설치할 때 미리 풀어 두고(katago/squashfs-root/) 그 안의 AppRun을 실행한다. 서버(katago.js)가 자동으로 찾음
//   2) 신경망 g170e-b20c256x2 (87MB) — 프로 기사 수준. 9·13·19줄 모두 됨
// 이미 있으면 건너뛴다. 설치 후 서버를 다시 켜면 '중급·고급·최강(AI)'을 고를 수 있다.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = 'v1.16.4';
const BASE = `https://github.com/lightvector/KataGo/releases/download/${VERSION}`;
const MODEL_NAME = 'g170e-b20c256x2-s5303129600-d1228401921.bin.gz';
const MODEL_URL = `https://github.com/lightvector/KataGo/releases/download/v1.4.5/${MODEL_NAME}`;
const DIR = path.join(__dirname, '..', 'katago');

function hasAvx2() {
  if (process.argv.includes('--no-avx2')) return false;
  if (process.platform === 'linux') {
    try { return /\bavx2\b/.test(fs.readFileSync('/proc/cpuinfo', 'utf8')); } catch { return true; }
  }
  return true; // 2013년 이후 CPU는 대부분 지원
}

async function download(url, dest) {
  const tmp = `${dest}.part`;
  console.log(`  내려받는 중: ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`다운로드 실패 (${res.status}): ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(tmp);
  let got = 0;
  let lastPct = -1;
  for await (const chunk of res.body) {
    out.write(chunk);
    got += chunk.length;
    const pct = total ? Math.floor((got / total) * 100) : -1;
    if (pct >= 0 && pct % 10 === 0 && pct !== lastPct) {
      lastPct = pct;
      process.stdout.write(`  ${pct}% `);
    }
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  process.stdout.write('\n');
  fs.renameSync(tmp, dest);
}

function extract(zip, dir) {
  // 윈도우 10 이상에는 tar가 기본으로 있고 zip도 풀 수 있다. 리눅스는 unzip
  if (process.platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', dir], { stdio: 'inherit' });
  else execFileSync('unzip', ['-o', '-q', zip, '-d', dir], { stdio: 'inherit' });
}

// AppImage인지 확인: ELF 파일의 8~10번째 바이트가 'A' 'I' 0x02
function isAppImage(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(11);
    fs.readSync(fd, buf, 0, 11, 0);
    fs.closeSync(fd);
    return buf.toString('latin1', 1, 4) === 'ELF' && buf[8] === 0x41 && buf[9] === 0x49 && buf[10] === 0x02;
  } catch {
    return false;
  }
}

// AppImage를 katago/squashfs-root/ 에 풀고, 실행할 파일(AppRun) 경로를 돌려준다
function extractAppImage(exe) {
  const root = path.join(DIR, 'squashfs-root');
  const appRun = path.join(root, 'AppRun');
  if (fs.existsSync(appRun)) {
    console.log('  이미 풀려 있음 — 건너뜀');
    return appRun;
  }
  fs.rmSync(root, { recursive: true, force: true });
  // --appimage-extract는 FUSE 없이 현재 폴더에 squashfs-root/ 를 만든다
  execFileSync(exe, ['--appimage-extract'], { cwd: DIR, stdio: 'ignore' });
  if (!fs.existsSync(appRun)) throw new Error('AppImage를 풀었지만 squashfs-root/AppRun이 없습니다');
  console.log(`  풀기 완료: ${root}`);
  return appRun;
}

async function main() {
  const plat = process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : null;
  if (!plat) {
    console.log('이 스크립트는 윈도우와 리눅스용입니다. 맥은 `brew install katago` 후 KATAGO_PATH를 지정하세요.');
    process.exit(1);
  }
  fs.mkdirSync(DIR, { recursive: true });
  const exe = path.join(DIR, plat === 'windows' ? 'katago.exe' : 'katago');

  console.log(`== 1. KataGo ${VERSION} (${plat}, CPU) ==`);
  if (fs.existsSync(exe)) console.log('  이미 있음 — 건너뜀');
  else {
    const flavor = hasAvx2() ? 'eigenavx2' : 'eigen';
    const zipName = `katago-${VERSION}-${flavor}-${plat}-x64.zip`;
    const zip = path.join(os.tmpdir(), zipName);
    await download(`${BASE}/${zipName}`, zip);
    extract(zip, DIR);
    fs.rmSync(zip, { force: true });
    if (plat === 'linux') fs.chmodSync(exe, 0o755);
    // 압축에 들어 있는 예제 설정은 우리 analysis.cfg와 헷갈리지 않게 지움
    for (const f of fs.readdirSync(DIR)) {
      if (/_example\.cfg$|^default_gtp\.cfg$|^gtp_.*\.cfg$/.test(f)) fs.rmSync(path.join(DIR, f));
    }
  }

  console.log(`== 2. 신경망 ${MODEL_NAME} (87MB) ==`);
  const model = path.join(DIR, MODEL_NAME);
  const others = fs.readdirSync(DIR).filter((f) => /\.(bin|txt)\.gz$/.test(f));
  if (others.length) console.log(`  이미 있음 (${others[0]}) — 건너뜀`);
  else await download(MODEL_URL, model);

  let run = exe;
  if (plat === 'linux' && isAppImage(exe)) {
    console.log('== 3. AppImage 풀기 (서비스 계정에서 FUSE 없이 실행하려고) ==');
    run = extractAppImage(exe);
  }

  console.log('== 4. 확인 ==');
  const v = execFileSync(run, ['version'], { encoding: 'utf8' }).split('\n')[0];
  console.log(`  ${v}`);
  console.log('\n설치 완료! 서버를 다시 켜면 로비의 "봇과 연습하기"에서 중급·고급·최강(KataGo AI)을 고를 수 있어요.');
}

main().catch((err) => {
  console.error(`\n설치 실패: ${err.message}`);
  console.error('인터넷 연결을 확인하거나, README의 "AI(KataGo) 직접 설치" 방법으로 받아 주세요.');
  process.exit(1);
});
