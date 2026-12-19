// KataGo 연동: 오픈소스 바둑 AI KataGo를 '분석 엔진(analysis engine)' 모드로 따로 실행해 두고,
// 봇 차례가 되면 지금까지의 수순을 보내 둘 수와 형세(승률·집 차이)를 받아온다.
//
//   서버 ──{"moves":[["B","D4"],["W","Q16"]], "maxVisits":40, ...}──▶ KataGo 프로세스 (표준 입력, JSON 한 줄)
//   서버 ◀──{"moveInfos":[{"move":"C3","order":0,...}], "rootInfo":{"winrate":0.52,...}}── (표준 출력, JSON 한 줄)
//
// 분석 엔진은 질문을 여러 개 동시에 받을 수 있어서, 봇 대국이 여러 개 열려도 KataGo 하나로 처리한다.
// KataGo가 없거나 실행에 실패하면 내장 봇(bot.js)으로 자동 대체된다.
//
// KataGo 위치 (환경변수가 있으면 우선)
//   KATAGO_PATH   실행 파일   기본: katago/squashfs-root/AppRun (리눅스, AppImage를 푼 것) → 없으면 katago/katago(.exe)
//   KATAGO_MODEL  신경망 파일 기본: katago 폴더 안의 *.bin.gz / *.txt.gz
//   KATAGO_CONFIG 설정 파일   기본: katago/analysis.cfg

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const COLS = 'ABCDEFGHJKLMNOPQRST'; // 바둑 좌표는 I를 건너뛴다
const ROOT = path.join(__dirname, '..');
const KATAGO_DIR = path.join(ROOT, 'katago');

// 난이도별 탐색량. 숫자가 클수록 강하고 느리다 (CPU 2개 기준: 보통 약 1초, 어려움 약 3초).
// 환경변수로 조절: KATAGO_VISITS_NORMAL, KATAGO_VISITS_HARD
const LEVELS = {
  easy: { maxVisits: 1, sample: true, label: '쉬움' }, // 신경망의 직감(정책) 상위 후보에서 확률적으로 골라 가끔 실수
  normal: { maxVisits: Number(process.env.KATAGO_VISITS_NORMAL || 16), sample: false, label: '보통' },
  hard: { maxVisits: Number(process.env.KATAGO_VISITS_HARD || 40), sample: false, label: '어려움' },
};

// 우리 좌표(x, y: 왼쪽 위가 0,0) ↔ 바둑 좌표("D4": 왼쪽 아래가 A1)
function toGtp(x, y, size) {
  return `${COLS[x]}${size - y}`;
}
function fromGtp(s, size) {
  if (!s || /^pass$/i.test(s)) return null;
  const x = COLS.indexOf(s[0].toUpperCase());
  const n = Number(s.slice(1));
  if (x < 0 || x >= size || !Number.isInteger(n) || n < 1 || n > size) throw new Error(`알 수 없는 좌표: ${s}`);
  return { x, y: size - n };
}

// 우리 서버의 규칙과 똑같이 맞춘 규칙: 면적 계산(중국식), 자충수 금지, 동형반복 금지.
// friendlyPassOk=false → KataGo가 상대의 죽은 돌을 다 따낸 뒤에야 통과한다
// (우리 계가는 죽은 돌을 자동으로 판단하지 않으므로)
const RULES = {
  ko: 'POSITIONAL',
  scoring: 'AREA',
  tax: 'NONE',
  suicide: false,
  hasButton: false,
  whiteHandicapBonus: '0',
  friendlyPassOk: false,
};

function buildQuery(game, id, level) {
  const conf = LEVELS[level] || LEVELS.normal;
  return {
    id,
    moves: game.moves.map((m) => [m.color === 1 ? 'B' : 'W', m.pass ? 'pass' : toGtp(m.x, m.y, game.size)]),
    rules: RULES,
    komi: game.komi,
    boardXSize: game.size,
    boardYSize: game.size,
    maxVisits: conf.maxVisits,
    includePolicy: conf.sample,
  };
}

/** KataGo의 대답에서 둘 수를 고른다. null = 통과 */
function pickMove(resp, game, level) {
  const conf = LEVELS[level] || LEVELS.normal;
  const size = game.size;
  if (conf.sample && Array.isArray(resp.policy)) {
    // 정책 = 신경망이 본 각 자리의 '좋아 보이는 정도'. 상위 6개 중에서 확률적으로 고른다 (-1은 둘 수 없는 자리)
    const cands = [];
    for (let i = 0; i < resp.policy.length; i++) if (resp.policy[i] > 0) cands.push([i, resp.policy[i]]);
    cands.sort((a, b) => b[1] - a[1]);
    const top = cands.slice(0, 6).map(([i, p]) => [i, Math.pow(p, 0.6)]);
    const sum = top.reduce((s, [, p]) => s + p, 0);
    let r = Math.random() * sum;
    for (const [i, p] of top) {
      r -= p;
      if (r <= 0) return i === size * size ? null : { x: i % size, y: Math.floor(i / size) };
    }
  }
  const best = (resp.moveInfos || []).slice().sort((a, b) => a.order - b.order)[0];
  if (!best) return null;
  return fromGtp(best.move, size);
}

/** 형세: 흑 기준 승률(0~1)과 집 차이(+면 흑 우세) */
function readEval(resp) {
  const r = resp.rootInfo;
  if (!r || typeof r.winrate !== 'number') return null;
  return { blackWinrate: r.winrate, blackLead: typeof r.scoreLead === 'number' ? r.scoreLead : null, visits: r.visits };
}

function findFile(dir, test) {
  try {
    return fs.readdirSync(dir).filter(test).sort().map((f) => path.join(dir, f))[0] || null;
  } catch {
    return null;
  }
}

class KataGo {
  constructor() {
    this.status = 'off'; // off | starting | ready | error
    this.message = '';
    this.pending = new Map();
    this.seq = 0;
    this.proc = null;
    this.restarts = 0;
    this.stopped = false;
    this.model = null;
  }

  detect() {
    // 리눅스판 KataGo는 AppImage라서, 설치 스크립트가 풀어 둔 squashfs-root/AppRun이 있으면 그걸 쓴다
    // (AppImage를 그대로 실행하면 systemd 서비스에서 FUSE 마운트 권한이 없어 실패함)
    const extracted = path.join(KATAGO_DIR, 'squashfs-root', 'AppRun');
    const exe = process.env.KATAGO_PATH
      || (fs.existsSync(extracted) ? extracted : null)
      || findFile(KATAGO_DIR, (f) => /^katago(\.exe)?$/i.test(f));
    const model = process.env.KATAGO_MODEL || findFile(KATAGO_DIR, (f) => /\.(bin\.gz|txt\.gz)$/i.test(f));
    const config = process.env.KATAGO_CONFIG || path.join(KATAGO_DIR, 'analysis.cfg');
    return { exe, model, config, prefix: [] };
  }

  start() {
    const { exe, model, config, prefix = [] } = this.detect();
    if (!exe || !model) {
      this.status = 'off';
      this.message = !exe ? 'KataGo 실행 파일이 없습니다' : 'KataGo 신경망 파일(*.bin.gz)이 없습니다';
      console.log(`[katago] 사용 안 함 — ${this.message}. 내장 봇을 사용합니다. (설치: README의 'AI(KataGo)' 참고)`);
      return;
    }
    this.status = 'starting';
    this.message = '시작 중';
    this.model = path.basename(model);
    console.log(`[katago] 시작: ${exe}\n          신경망: ${model}\n          설정: ${config}`);
    try { fs.mkdirSync(path.join(ROOT, 'data', 'katago_logs'), { recursive: true }); } catch { /* 없어도 동작 */ }

    let proc;
    try {
      proc = spawn(exe, [...prefix, 'analysis', '-config', config, '-model', model], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return this.fail(`실행 실패: ${err.message}`);
    }
    this.proc = proc;
    proc.on('error', (err) => this.fail(`실행 실패: ${err.message}`));
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('KataGo가 종료되었습니다'));
      }
      this.pending.clear();
      if (this.stopped) return;
      if (this.status === 'ready' && this.restarts < 3) {
        this.restarts += 1;
        this.status = 'starting';
        console.log(`[katago] 종료됨(code ${code}) — 다시 시작합니다`);
        setTimeout(() => this.start(), 2000);
      } else {
        this.fail(`KataGo가 종료되었습니다 (code ${code}). 위의 [katago] 로그를 확인하세요.`);
      }
    });

    readline.createInterface({ input: proc.stderr }).on('line', (line) => {
      if (line.trim()) console.log(`[katago] ${line}`);
    });
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.isDuringSearch) return;
      const p = msg.id !== undefined && this.pending.get(msg.id);
      if (!p) {
        if (msg.error) console.log(`[katago] 오류: ${msg.error}`);
        return;
      }
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg);
    });

    // 준비 확인: 빈 9줄 판을 한 번 분석해 본다 (신경망을 처음 읽는 데 시간이 걸림)
    const t0 = Date.now();
    this.send({ id: 'warmup', moves: [], rules: RULES, komi: 6.5, boardXSize: 9, boardYSize: 9, maxVisits: 1 }, 10 * 60 * 1000)
      .then(() => {
        this.status = 'ready';
        this.message = '';
        console.log(`[katago] 준비 완료 (${((Date.now() - t0) / 1000).toFixed(1)}초) — 봇 대전에 KataGo AI를 사용합니다.`);
      })
      .catch((err) => this.fail(err.message));
  }

  fail(message) {
    this.status = 'error';
    this.message = message;
    console.log(`[katago] ${message} — 내장 봇을 사용합니다.`);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch { /* 이미 종료 */ }
    }
  }

  send(query, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!this.proc) return reject(new Error('KataGo가 실행 중이 아닙니다'));
      const timer = setTimeout(() => {
        this.pending.delete(query.id);
        reject(new Error('KataGo 응답 시간 초과'));
      }, timeoutMs);
      this.pending.set(query.id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify(query) + '\n');
    });
  }

  get ready() {
    return this.status === 'ready';
  }

  /** 현재 대국에서 둘 수와 형세를 묻는다. move가 null이면 통과 */
  async genmove(game, level) {
    const resp = await this.send(buildQuery(game, `q${++this.seq}`, level));
    return { move: pickMove(resp, game, level), eval: readEval(resp) };
  }

  /** 수를 두지 않고 형세만 본다 (사람이 둔 직후의 판 평가) */
  async evaluate(game, visits = 8) {
    const q = { ...buildQuery(game, `e${++this.seq}`, 'normal'), maxVisits: visits, includePolicy: false };
    return readEval(await this.send(q));
  }

  info() {
    return { status: this.status, message: this.message, model: this.model };
  }

  stop() {
    this.stopped = true;
    this.status = 'off';
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      p.kill();
    }
  }
}

module.exports = { KataGo, toGtp, fromGtp, buildQuery, pickMove, readEval, RULES, LEVELS };
