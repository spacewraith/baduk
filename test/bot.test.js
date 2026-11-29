// 봇 테스트:  npm test
const test = require('node:test');
const assert = require('node:assert');
const { Game, BLACK, WHITE } = require('../server/game');
const { chooseMove } = require('../server/bot');

function place(g, color, x, y) {
  g.turn = color;
  g.play(color, x, y);
}

test('봇은 따낼 수 있는 돌을 따낸다', () => {
  const g = new Game(9);
  g.start();
  // 흑 (4,4)가 백에게 3면이 막힘 → 백이 (4,5)에 두면 따냄
  place(g, BLACK, 4, 4);
  place(g, WHITE, 4, 3);
  place(g, BLACK, 0, 8);
  place(g, WHITE, 3, 4);
  place(g, BLACK, 8, 0);
  place(g, WHITE, 5, 4);
  place(g, BLACK, 8, 8);
  for (let k = 0; k < 10; k++) assert.deepStrictEqual(chooseMove(g, WHITE, 'normal'), { x: 4, y: 5 });
});

test('봇은 단수에 걸린 자기 돌을 살린다', () => {
  const g = new Game(9);
  g.start();
  // 백 (4,4)가 흑에게 3면이 막혀 단수 → 백은 (4,5)로 달아나야 함
  place(g, WHITE, 4, 4);
  place(g, BLACK, 4, 3);
  place(g, WHITE, 0, 0);
  place(g, BLACK, 3, 4);
  place(g, WHITE, 8, 8);
  place(g, BLACK, 5, 4);
  for (let k = 0; k < 10; k++) assert.deepStrictEqual(chooseMove(g, WHITE, 'normal'), { x: 4, y: 5 });
});

test('봇끼리 9줄 대국을 끝까지 둘 수 있다 (규칙 위반·무한 대국 없음)', () => {
  for (const level of ['easy', 'normal']) {
    const g = new Game(9, 6.5, 1e9);
    g.start();
    let guard = 0;
    while (!g.over && guard++ < 400) {
      const mv = chooseMove(g, g.turn, level);
      if (mv) g.play(g.turn, mv.x, mv.y);
      else g.pass(g.turn);
    }
    assert.ok(g.over, `${level}: 400수 안에 끝나야 함`);
    assert.ok(g.moves.length > 20, `${level}: 너무 일찍 통과하면 안 됨 (${g.moves.length}수)`);
  }
});

test('보통 봇이 쉬움 봇을 대체로 이긴다', () => {
  let normalWins = 0;
  const N = 12;
  for (let k = 0; k < N; k++) {
    const g = new Game(9, 6.5, 1e9);
    g.start();
    const normalColor = k % 2 ? BLACK : WHITE;
    let guard = 0;
    while (!g.over && guard++ < 400) {
      const mv = chooseMove(g, g.turn, g.turn === normalColor ? 'normal' : 'easy');
      if (mv) g.play(g.turn, mv.x, mv.y);
      else g.pass(g.turn);
    }
    if (g.result && g.result.winner === normalColor) normalWins++;
  }
  assert.ok(normalWins >= N / 2, `보통 봇 승: ${normalWins}/${N}`);
});
