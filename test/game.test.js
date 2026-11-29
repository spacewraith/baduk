// 규칙 엔진 테스트:  npm test
const test = require('node:test');
const assert = require('node:assert');
const { Game, BLACK, WHITE } = require('../server/game');

// 좌표 목록을 흑백 번갈아 두는 도우미 ('pass'는 통과)
function playSeq(g, seq) {
  let color = g.turn;
  for (const m of seq) {
    if (m === 'pass') g.pass(color);
    else g.play(color, m[0], m[1]);
    color = color === BLACK ? WHITE : BLACK;
  }
}

test('흑백이 번갈아 두고, 차례가 아니면 둘 수 없다', () => {
  const g = new Game(9);
  g.start();
  g.play(BLACK, 2, 2);
  assert.strictEqual(g.turn, WHITE);
  assert.throws(() => g.play(BLACK, 3, 3), /상대 차례/);
});

test('이미 돌이 있는 자리에는 둘 수 없다', () => {
  const g = new Game(9);
  g.start();
  g.play(BLACK, 4, 4);
  assert.throws(() => g.play(WHITE, 4, 4), /이미 돌이/);
});

test('활로가 막힌 돌을 따낸다', () => {
  const g = new Game(9);
  g.start();
  // 백 (4,4)를 흑이 상하좌우로 둘러쌈
  playSeq(g, [[4, 3], [4, 4], [3, 4], [0, 0], [5, 4], [0, 1], [4, 5]]);
  assert.strictEqual(g.board[g.idx(4, 4)], 0);
  assert.strictEqual(g.captures[BLACK], 1);
});

test('자충수는 금지된다', () => {
  const g = new Game(9);
  g.start();
  // 흑이 (1,0),(0,1)을 두면 백은 (0,0)에 둘 수 없다
  playSeq(g, [[1, 0], [5, 5], [0, 1]]);
  assert.throws(() => g.play(WHITE, 0, 0), /자충수/);
});

test('패: 바로 되따낼 수 없다', () => {
  const g = new Game(9);
  g.start();
  // 흑: (1,0) (0,1) (2,1) (1,2)  백: (2,0)? → 표준 패 모양 구성
  // 흑 돌: (1,1)의 왼쪽 패 모양 / 백 돌: 오른쪽
  playSeq(g, [
    [1, 0], [2, 0],
    [0, 1], [3, 1],
    [1, 2], [2, 2],
    [2, 1], // 흑이 (2,1)에 둠 → 백 (1,1)로 따낼 수 있는 모양
    [1, 1], // 백이 (1,1)에 두어 흑 (2,1) 한 점을 따냄
  ]);
  assert.strictEqual(g.board[g.idx(2, 1)], 0, '흑 한 점이 따내졌어야 함');
  // 흑이 곧바로 (2,1)에 되따내려 하면 패로 금지
  assert.throws(() => g.play(BLACK, 2, 1), /패/);
  // 다른 곳에 한 수 주고받은 뒤에는 가능
  playSeq(g, [[8, 8], [8, 7]]);
  g.play(BLACK, 2, 1);
  assert.strictEqual(g.board[g.idx(1, 1)], 0);
});

test('양쪽이 연속으로 통과하면 계가로 끝난다', () => {
  const g = new Game(9, 6.5);
  g.start();
  // 흑이 x=0..3 세로줄, 백이 x=4 세로줄을 차지하도록 단순 배치
  const seq = [];
  for (let y = 0; y < 9; y++) seq.push([3, y], [4, y]);
  playSeq(g, seq);
  playSeq(g, ['pass', 'pass']);
  assert.ok(g.over);
  const s = g.finalScore;
  assert.strictEqual(s.black, 36); // 4열 × 9
  assert.strictEqual(s.white, 45 + 6.5); // 5열 × 9 + 덤
  assert.strictEqual(g.result.winner, WHITE);
});

test('기권하면 상대가 이긴다', () => {
  const g = new Game(9);
  g.start();
  g.resign(BLACK);
  assert.ok(g.over);
  assert.strictEqual(g.result.winner, WHITE);
});

test('시간이 다 되면 진다', () => {
  const g = new Game(9, 6.5, 1000);
  g.start(0);
  assert.strictEqual(g.tick(500), false);
  assert.strictEqual(g.tick(1200), true);
  assert.strictEqual(g.result.winner, WHITE);
});

// ── 초읽기 시계 ──
const Clock = require('../public/clock');

test('기본 시간을 다 쓰면 초읽기로 넘어가고, 초읽기 안에 두면 다시 처음부터', () => {
  const tc = { main: 10000, byoTime: 5000, byoPeriods: 3 };
  const g = new Game(9, 6.5, tc);
  g.start(0);
  g.play(BLACK, 2, 2, 12000); // 기본 10초 + 초읽기 2초 사용
  assert.deepStrictEqual(g.clock[BLACK], { main: 0, byo: 5000, periods: 3 }, '둔 뒤 초읽기 5초로 리셋');
  g.play(WHITE, 6, 6, 13000);
  g.play(BLACK, 2, 6, 19000); // 초읽기 5초를 넘김(6초) → 횟수 하나 줄어듦
  assert.strictEqual(g.clock[BLACK].periods, 2);
  assert.ok(!g.over);
});

test('초읽기 횟수를 다 쓰면 시간패', () => {
  const tc = { main: 0, byoTime: 10000, byoPeriods: 2 };
  const g = new Game(9, 6.5, tc);
  g.start(0);
  assert.strictEqual(g.tick(19000), false, '첫 초읽기를 넘겨도 한 번 더 남음');
  assert.strictEqual(g.clock[BLACK].periods, 1);
  assert.strictEqual(g.tick(20500), true, '두 번째 초읽기까지 다 쓰면 패');
  assert.strictEqual(g.result.winner, WHITE);
});

test('시간 설정 검사: 이상한 값은 기본값, 0분+초읽기 없음은 1분으로', () => {
  assert.deepStrictEqual(Clock.normalize({ mainMin: 5, byoSec: 30, byoPeriods: 3 }), { main: 300000, byoTime: 30000, byoPeriods: 3 });
  assert.deepStrictEqual(Clock.normalize({ mainMin: 999, byoSec: 7, byoPeriods: 9 }), { main: 600000, byoTime: 30000, byoPeriods: 3 });
  assert.deepStrictEqual(Clock.normalize({ mainMin: 0, byoSec: 0, byoPeriods: 0 }), { main: 60000, byoTime: 0, byoPeriods: 0 });
  assert.strictEqual(Clock.describe({ main: 600000, byoTime: 30000, byoPeriods: 3 }), '10분 + 초읽기 30초 3회');
});
