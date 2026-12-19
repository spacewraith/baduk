// KataGo AI 연동 테스트:  npm test
// 진짜 KataGo 없이도 돌도록, 같은 형식으로 대답하는 가짜 엔진(tools/fake-katago.js)으로 연결 부분을 검증한다.
// (진짜 KataGo가 katago 폴더에 있으면 마지막 테스트에서 실제로 한 수 둬 본다)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Game, BLACK, WHITE } = require('../server/game');
const { KataGo, toGtp, fromGtp, buildQuery, pickMove, readEval } = require('../server/katago');

test('좌표 변환: 왼쪽 위(0,0)는 19줄에서 A19, I는 건너뛴다', () => {
  assert.strictEqual(toGtp(0, 0, 19), 'A19');
  assert.strictEqual(toGtp(3, 15, 19), 'D4');
  assert.strictEqual(toGtp(8, 0, 19), 'J19');
  for (const size of [9, 13, 19]) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) assert.deepStrictEqual(fromGtp(toGtp(x, y, size), size), { x, y });
  }
  assert.strictEqual(fromGtp('pass', 19), null);
  assert.throws(() => fromGtp('Z9', 9));
});

test('질문에는 지금까지의 수순과 우리 서버와 같은 규칙이 들어간다', () => {
  const g = new Game(9, 6.5);
  g.start();
  g.play(BLACK, 4, 4);
  g.pass(WHITE);
  const q = buildQuery(g, 'q1', 'normal');
  assert.deepStrictEqual(q.moves, [['B', 'E5'], ['W', 'pass']]);
  assert.strictEqual(q.komi, 6.5);
  assert.strictEqual(q.rules.suicide, false);
  assert.strictEqual(q.rules.friendlyPassOk, false);
  assert.ok(buildQuery(g, 'q2', 'hard').maxVisits > q.maxVisits);
  assert.strictEqual(buildQuery(g, 'q3', 'easy').includePolicy, true);
});

test('대답 해석: 최선의 수(order 0), 통과, 형세(흑 승률·집 차이)', () => {
  const g = new Game(9);
  assert.deepStrictEqual(pickMove({ moveInfos: [{ move: 'C3', order: 1 }, { move: 'E5', order: 0 }] }, g, 'normal'), { x: 4, y: 4 });
  assert.strictEqual(pickMove({ moveInfos: [{ move: 'pass', order: 0 }] }, g, 'hard'), null);
  assert.deepStrictEqual(readEval({ rootInfo: { winrate: 0.62, scoreLead: 3.5, visits: 16 } }), { blackWinrate: 0.62, blackLead: 3.5, visits: 16 });
  assert.strictEqual(readEval({}), null);
});

test('중급(정책에서 고르기): 상위 후보 중에서만, 둘 수 없는 자리(-1)는 제외', () => {
  const g = new Game(9);
  const policy = new Array(82).fill(-1);
  policy[40] = 0.6; // E5
  policy[41] = 0.3; // F5
  policy[81] = 0;
  for (let k = 0; k < 50; k++) {
    const mv = pickMove({ policy, moveInfos: [] }, g, 'easy');
    assert.ok(mv.y === 4 && (mv.x === 4 || mv.x === 5));
  }
});

function fakeEngine() {
  const kg = new KataGo();
  kg.detect = () => ({ exe: process.execPath, prefix: [path.join(__dirname, '..', 'tools', 'fake-katago.js')], model: 'fake.bin.gz', config: 'fake.cfg' });
  return kg;
}
async function waitReady(kg) {
  for (let i = 0; i < 200 && kg.status === 'starting'; i++) await new Promise((r) => setTimeout(r, 20));
}

test('가짜 KataGo 프로세스와 실제로 주고받으며 대국을 둔다 (동시 질문 포함)', async () => {
  const kg = fakeEngine();
  kg.start();
  await waitReady(kg);
  assert.ok(kg.ready, `준비 상태여야 함 (${kg.status} ${kg.message})`);
  const g = new Game(9, 6.5, 1e9);
  g.start();
  for (const [x, y] of [[2, 2], [6, 6], [2, 6]]) {
    g.play(BLACK, x, y);
    const r = await kg.genmove(g, 'normal');
    assert.ok(r.move, 'AI가 수를 둬야 함');
    assert.ok(r.eval && r.eval.blackWinrate > 0, '형세가 와야 함');
    g.play(WHITE, r.move.x, r.move.y);
  }
  const many = await Promise.all([kg.genmove(g, 'easy'), kg.genmove(g, 'normal'), kg.genmove(g, 'hard')]);
  assert.strictEqual(many.length, 3);
  g.pass(BLACK);
  assert.strictEqual((await kg.genmove(g, 'normal')).move, null, '상대가 통과하면 가짜 엔진도 통과');
  kg.stop();
});

test('KataGo 파일이 없으면 꺼진 상태(내장 봇으로 대체)', () => {
  const kg = new KataGo();
  kg.detect = () => ({ exe: null, model: null, config: 'x', prefix: [] });
  kg.start();
  assert.strictEqual(kg.ready, false);
  assert.strictEqual(kg.status, 'off');
});

const real = new KataGo().detect();
test('진짜 KataGo로 한 수 (katago 폴더에 설치돼 있을 때만)', { skip: !(real.exe && real.model && fs.existsSync(real.exe)) && '설치 안 됨 — npm run katago:install' }, async () => {
  const kg = new KataGo();
  kg.start();
  for (let i = 0; i < 600 && kg.status === 'starting'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(kg.ready, kg.message);
  const g = new Game(9, 6.5, 1e9);
  g.start();
  const r = await kg.genmove(g, 'normal');
  assert.ok(r.move && r.eval);
  g.play(BLACK, r.move.x, r.move.y); // 우리 규칙으로도 둘 수 있는 수
  kg.stop();
});
