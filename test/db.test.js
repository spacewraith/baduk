// 데이터베이스 · 계정 · 레이팅 테스트:  npm test
// 기본은 메모리 SQLite로 돌린다. PostgreSQL(RDS와 같은 엔진)로도 확인하려면:
//   TEST_DATABASE_URL=postgres://사용자:비밀번호@localhost:5432/baduk_test npm test
//   (주의: 그 DB의 표를 비우고 시작하니 테스트 전용 DB를 쓸 것)
const test = require('node:test');
const assert = require('node:assert');
const { openStore, eloUpdate } = require('../server/db');
const { toPg } = require('../server/db-postgres');

const PG_URL = process.env.TEST_DATABASE_URL;
const backends = [['SQLite', {}]];
if (PG_URL) backends.push(['PostgreSQL', { DATABASE_URL: PG_URL, DB_SSL: process.env.TEST_DB_SSL || 'off' }]);

async function fresh(env) {
  const db = await openStore({ sqliteFile: ':memory:', env });
  if (db.kind === 'postgres') await db.driver.run('TRUNCATE games, sessions, users RESTART IDENTITY CASCADE');
  return db;
}

test('자리 표시자 ? → $1, $2 변환 (PostgreSQL용)', () => {
  assert.strictEqual(toPg('SELECT * FROM t WHERE a = ? AND b IN (?, ?)'), 'SELECT * FROM t WHERE a = $1 AND b IN ($2, $3)');
});

test('Elo: 같은 레이팅이면 이긴 쪽 +20, 진 쪽 -20 (처음 20판, K=40)', () => {
  const r = eloUpdate({ rating: 1500, games: 0 }, { rating: 1500, games: 0 });
  assert.deepStrictEqual(r, { winner: 1520, loser: 1480 });
  // 약한 쪽이 이기면 더 많이 오름
  const upset = eloUpdate({ rating: 1400, games: 30 }, { rating: 1600, games: 30 });
  assert.ok(upset.winner - 1400 > 12);
});

for (const [name, env] of backends) {
  test(`[${name}] 회원가입: 비밀번호는 원문이 아니라 해시로 저장, 같은 아이디는 거절`, async () => {
    const db = await fresh(env);
    try {
      const u = await db.createUser('재희', 'secret123');
      assert.strictEqual(u.username, '재희');
      assert.strictEqual(u.rating, 1500);
      assert.match(u.createdAt, /^\d{4}-\d\d-\d\dT/);
      const row = await db.driver.get('SELECT pass_hash FROM users WHERE id = ?', [u.id]);
      assert.ok(!row.pass_hash.includes('secret123'));
      await assert.rejects(db.createUser('재희', 'another1'), /이미 있는 아이디/);
      await assert.rejects(db.createUser('a', 'secret123'), /아이디는/);
      await assert.rejects(db.createUser('현우', '123'), /비밀번호는/);
    } finally {
      await db.close();
    }
  });

  test(`[${name}] 로그인: 맞는 비밀번호만 통과, 세션 토큰으로 사용자를 찾는다`, async () => {
    const db = await fresh(env);
    try {
      await db.createUser('hyunwoo', 'pass1234');
      await assert.rejects(db.createUser('HyunWoo', 'pass1234'), /이미 있는 아이디/); // 대소문자만 다른 아이디
      assert.strictEqual(await db.verifyLogin('hyunwoo', 'wrong'), null);
      assert.strictEqual(await db.verifyLogin('nobody', 'pass1234'), null);
      const u = await db.verifyLogin('HYUNWOO', 'pass1234'); // 아이디 대소문자 무시
      assert.ok(u);
      const t = await db.createSession(u.id);
      assert.strictEqual((await db.getSessionUser(t)).username, 'hyunwoo');
      await db.deleteSession(t);
      assert.strictEqual(await db.getSessionUser(t), null);
      // 만료된 세션은 찾지 못하고, 정리하면 지워진다
      await db.driver.run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
        'old', u.id, '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z',
      ]);
      assert.strictEqual(await db.getSessionUser('old'), null);
      await db.deleteExpiredSessions();
      assert.strictEqual((await db.driver.get('SELECT COUNT(*) AS n FROM sessions')).n, 0);
    } finally {
      await db.close();
    }
  });

  test(`[${name}] 레이팅 대국 결과가 두 사람 전적과 기록에 반영된다`, async () => {
    const db = await fresh(env);
    try {
      const a = await db.createUser('aaa', 'pass1234');
      const b = await db.createUser('bbb', 'pass1234');
      const ratings = await db.applyRatedResult(a.id, b.id, 'black');
      assert.deepStrictEqual(ratings, { black: { before: 1500, after: 1520 }, white: { before: 1500, after: 1480 } });
      const endedAt = new Date().toISOString();
      await db.saveGame({ type: 'quick', size: 19, komi: 6.5, blackUserId: a.id, whiteUserId: b.id, blackName: 'aaa', whiteName: 'bbb',
        winner: 'black', reason: '백 기권 — 불계승', moves: ['3,3', 'pass'], rated: true, ratings, endedAt });
      assert.deepStrictEqual([(await db.getUser(a.id)).wins, (await db.getUser(b.id)).losses], [1, 1]);
      assert.strictEqual((await db.leaderboard())[0].username, 'aaa');
      const g = (await db.userGames(b.id))[0];
      assert.strictEqual(g.rated, true);
      assert.strictEqual(g.komi, 6.5);
      assert.strictEqual(g.endedAt, endedAt);
      assert.deepStrictEqual(g.whiteRating, { before: 1500, after: 1480 });
      assert.strictEqual((await db.recentGames()).length, 1);
      assert.strictEqual(await db.ping(), true);
    } finally {
      await db.close();
    }
  });
}
