// 데이터베이스 · 계정 · 레이팅 테스트:  npm test
const test = require('node:test');
const assert = require('node:assert');
const { Store, eloUpdate } = require('../server/db');

test('회원가입: 비밀번호는 원문이 아니라 해시로 저장, 같은 아이디는 거절', async () => {
  const db = new Store(':memory:');
  const u = await db.createUser('재희', 'secret123');
  assert.strictEqual(u.username, '재희');
  assert.strictEqual(u.rating, 1500);
  const row = db.db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(u.id);
  assert.ok(!row.pass_hash.includes('secret123'));
  await assert.rejects(db.createUser('재희', 'another1'), /이미 있는 아이디/);
  await assert.rejects(db.createUser('a', 'secret123'), /아이디는/);
  await assert.rejects(db.createUser('현우', '123'), /비밀번호는/);
});

test('로그인: 맞는 비밀번호만 통과, 세션 토큰으로 사용자를 찾는다', async () => {
  const db = new Store(':memory:');
  await db.createUser('hyunwoo', 'pass1234');
  assert.strictEqual(await db.verifyLogin('hyunwoo', 'wrong'), null);
  assert.strictEqual(await db.verifyLogin('nobody', 'pass1234'), null);
  const u = await db.verifyLogin('HYUNWOO', 'pass1234'); // 아이디 대소문자 무시
  assert.ok(u);
  const t = db.createSession(u.id);
  assert.strictEqual(db.getSessionUser(t).username, 'hyunwoo');
  db.deleteSession(t);
  assert.strictEqual(db.getSessionUser(t), null);
});

test('Elo: 같은 레이팅이면 이긴 쪽 +20, 진 쪽 -20 (처음 20판, K=40)', () => {
  const r = eloUpdate({ rating: 1500, games: 0 }, { rating: 1500, games: 0 });
  assert.deepStrictEqual(r, { winner: 1520, loser: 1480 });
  // 약한 쪽이 이기면 더 많이 오름
  const upset = eloUpdate({ rating: 1400, games: 30 }, { rating: 1600, games: 30 });
  assert.ok(upset.winner - 1400 > 12);
});

test('레이팅 대국 결과가 두 사람 전적과 기록에 반영된다', async () => {
  const db = new Store(':memory:');
  const a = await db.createUser('aaa', 'pass1234');
  const b = await db.createUser('bbb', 'pass1234');
  const ratings = db.applyRatedResult(a.id, b.id, 'black');
  assert.deepStrictEqual(ratings, { black: { before: 1500, after: 1520 }, white: { before: 1500, after: 1480 } });
  db.saveGame({ type: 'quick', size: 19, komi: 6.5, blackUserId: a.id, whiteUserId: b.id, blackName: 'aaa', whiteName: 'bbb',
    winner: 'black', reason: '백 기권 — 불계승', moves: ['3,3', 'pass'], rated: true, ratings, endedAt: new Date().toISOString() });
  assert.deepStrictEqual([db.getUser(a.id).wins, db.getUser(b.id).losses], [1, 1]);
  assert.strictEqual(db.leaderboard()[0].username, 'aaa');
  const g = db.userGames(b.id)[0];
  assert.strictEqual(g.rated, true);
  assert.deepStrictEqual(g.whiteRating, { before: 1500, after: 1480 });
});
