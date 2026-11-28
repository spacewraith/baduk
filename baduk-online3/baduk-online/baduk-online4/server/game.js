const Clock = require('../public/clock');

// 바둑 규칙 엔진 — 모든 판정은 서버의 이 파일에서만 이루어진다.
// 화면(클라이언트)은 결과만 받아서 그리기 때문에 두 사람의 판이 어긋나지 않는다.

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

const other = (color) => (color === BLACK ? WHITE : BLACK);
const colorName = (color) => (color === BLACK ? '흑' : '백');

class GoError extends Error {}

class Game {
  /**
   * @param {number} size      바둑판 줄 수 (19, 13, 9)
   * @param {number} komi      덤 (백에게 더해 주는 집 수)
   * @param {object|number} tc 시간 설정 { main, byoTime, byoPeriods } (ms). 숫자면 기본 시간만
   */
  constructor(size = 19, komi = 6.5, tc = 10 * 60 * 1000) {
    this.size = size;
    this.komi = komi;
    this.board = new Array(size * size).fill(EMPTY);
    this.turn = BLACK;
    this.captures = { [BLACK]: 0, [WHITE]: 0 };
    this.koPoint = -1; // 바로 되따낼 수 없는 자리
    this.passes = 0; // 연속 통과 횟수
    this.moves = []; // 수순 기록 (기보)
    this.lastMove = null;
    this.over = false;
    this.result = null;
    this.finalScore = null;
    this.tc = typeof tc === 'number' ? { main: tc, byoTime: 0, byoPeriods: 0 } : tc;
    this.clock = { [BLACK]: Clock.initial(this.tc), [WHITE]: Clock.initial(this.tc) };
    this.turnStartedAt = null;
  }

  idx(x, y) {
    return y * this.size + x;
  }

  neighbors(i) {
    const s = this.size;
    const x = i % s;
    const y = Math.floor(i / s);
    const out = [];
    if (x > 0) out.push(i - 1);
    if (x < s - 1) out.push(i + 1);
    if (y > 0) out.push(i - s);
    if (y < s - 1) out.push(i + s);
    return out;
  }

  // i 자리 돌이 속한 그룹(이어진 같은 색 돌)과 그 활로를 구한다.
  groupAt(board, i) {
    const color = board[i];
    const stones = [i];
    const seen = new Set([i]);
    const libs = new Set();
    for (let k = 0; k < stones.length; k++) {
      for (const n of this.neighbors(stones[k])) {
        if (board[n] === EMPTY) libs.add(n);
        else if (board[n] === color && !seen.has(n)) {
          seen.add(n);
          stones.push(n);
        }
      }
    }
    return { stones, libs };
  }

  start(now = Date.now()) {
    this.turnStartedAt = now;
  }

  // 현재 차례인 사람의 시계에서 흐른 시간을 뺀다 (기본 시간 → 초읽기). 시간이 다 되면 대국 종료.
  tick(now = Date.now()) {
    if (this.over || this.turnStartedAt === null) return false;
    const s = Clock.advance(this.clock[this.turn], this.tc, now - this.turnStartedAt);
    this.clock[this.turn] = { main: s.main, byo: s.byo, periods: s.periods };
    this.turnStartedAt = now;
    if (s.timeout) {
      this.end(other(this.turn), `${colorName(this.turn)} 시간 초과`);
      return true;
    }
    return false;
  }

  assertTurn(color) {
    if (this.over) throw new GoError('대국이 이미 끝났습니다.');
    if (color !== this.turn) throw new GoError('상대 차례입니다.');
  }

  play(color, x, y, now = Date.now()) {
    this.assertTurn(color);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= this.size || y >= this.size) {
      throw new GoError('바둑판 밖입니다.');
    }
    if (this.tick(now)) return;

    const i = this.idx(x, y);
    const r = this.simulate(color, i);
    if (r.error) throw new GoError(r.error);
    const { board: b, captured, own } = r;
    const opp = other(color);

    // 패 판정: 한 점을 따냈고, 놓은 돌도 한 점짜리 단수 상태면 그 자리가 패
    this.koPoint = captured.length === 1 && own.stones.length === 1 && own.libs.size === 1 ? captured[0] : -1;

    this.board = b;
    this.captures[color] += captured.length;
    this.passes = 0;
    this.clock[color] = Clock.afterMove(this.clock[color], this.tc);
    this.lastMove = { x, y, color };
    this.moves.push({ color, x, y, t: now });
    this.turn = opp;
  }

  /**
   * i 자리에 color 돌을 놓았을 때의 결과를 판을 바꾸지 않고 계산한다.
   * 규칙 위반이면 { error }를, 아니면 { board, captured, own }을 돌려준다. (봇도 이 함수로 수를 검토)
   */
  simulate(color, i) {
    if (this.board[i] !== EMPTY) return { error: '이미 돌이 있는 자리입니다.' };
    if (i === this.koPoint) return { error: '패: 바로 되따낼 수 없습니다. 다른 곳에 한 수 둔 뒤 따낼 수 있어요.' };

    const b = this.board.slice();
    b[i] = color;
    const opp = other(color);
    const captured = [];

    // 1) 활로가 없어진 상대 돌을 따낸다.
    for (const n of this.neighbors(i)) {
      if (b[n] !== opp) continue;
      const g = this.groupAt(b, n);
      if (g.libs.size === 0) {
        for (const s of g.stones) {
          if (b[s] === opp) {
            b[s] = EMPTY;
            captured.push(s);
          }
        }
      }
    }

    // 2) 따낸 뒤에도 내 돌의 활로가 없으면 자충수 → 금지
    const own = this.groupAt(b, i);
    if (own.libs.size === 0) return { error: '자충수(활로가 없는 자리)는 둘 수 없습니다.' };
    return { board: b, captured, own };
  }

  pass(color, now = Date.now()) {
    this.assertTurn(color);
    if (this.tick(now)) return;
    this.passes += 1;
    this.koPoint = -1;
    this.clock[color] = Clock.afterMove(this.clock[color], this.tc);
    this.lastMove = { pass: true, color };
    this.moves.push({ color, pass: true, t: now });
    this.turn = other(color);
    if (this.passes >= 2) {
      const s = this.score();
      this.finalScore = s;
      const margin = Math.abs(s.black - s.white);
      this.end(s.winner, `${margin}집 승 (흑 ${s.black} : 백 ${s.white}, 덤 ${this.komi})`);
    }
  }

  resign(color) {
    if (this.over) return;
    this.end(other(color), `${colorName(color)} 기권 — 불계승`);
  }

  end(winner, reason) {
    this.over = true;
    this.result = { winner, reason };
    this.endedAt = Date.now();
  }

  // 계가: 중국식(면적) 계산. 판 위의 내 돌 + 내 돌로만 둘러싸인 빈 자리 (+ 백은 덤)
  // 죽은 돌 처리는 하지 않으므로, 끝내기 전에 죽은 돌은 따내고 통과하는 것을 전제로 한다.
  score() {
    const s = this.size * this.size;
    const total = { [BLACK]: 0, [WHITE]: 0 };
    const seen = new Uint8Array(s);
    for (let i = 0; i < s; i++) {
      const c = this.board[i];
      if (c !== EMPTY) {
        total[c] += 1;
        continue;
      }
      if (seen[i]) continue;
      const region = [i];
      seen[i] = 1;
      const borders = new Set();
      for (let k = 0; k < region.length; k++) {
        for (const n of this.neighbors(region[k])) {
          if (this.board[n] === EMPTY) {
            if (!seen[n]) {
              seen[n] = 1;
              region.push(n);
            }
          } else borders.add(this.board[n]);
        }
      }
      if (borders.size === 1) total[[...borders][0]] += region.length;
    }
    const black = total[BLACK];
    const white = total[WHITE] + this.komi;
    return { black, white, winner: black > white ? BLACK : WHITE };
  }

  // 클라이언트에 보낼 현재 상태. 시계는 지금 시점까지 흐른 시간을 반영해 보낸다.
  snapshot(now = Date.now()) {
    const clock = { [BLACK]: { ...this.clock[BLACK] }, [WHITE]: { ...this.clock[WHITE] } };
    if (!this.over && this.turnStartedAt !== null) {
      const s = Clock.advance(this.clock[this.turn], this.tc, now - this.turnStartedAt);
      clock[this.turn] = { main: s.main, byo: s.byo, periods: s.periods };
    }
    return {
      size: this.size,
      komi: this.komi,
      board: this.board,
      turn: this.turn,
      captures: this.captures,
      koPoint: this.koPoint,
      lastMove: this.lastMove,
      moveCount: this.moves.length,
      moves: this.moves.map((m) => (m.pass ? [m.color] : [m.color, m.x, m.y])), // 기보
      clock,
      tc: this.tc,
      over: this.over,
      result: this.result,
      finalScore: this.finalScore,
    };
  }
}

module.exports = { Game, GoError, EMPTY, BLACK, WHITE, other, colorName };
