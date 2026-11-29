// 데이터베이스 — 계정 · 로그인 세션 · 대국 기록 · 레이팅
//
// 어떤 DB를 쓸지는 환경변수로 정한다.
//   DATABASE_URL 또는 DB_HOST가 있으면 → PostgreSQL (AWS RDS)            server/db-postgres.js
//   없으면                              → SQLite 파일 data/baduk.db (개발용)  server/db-sqlite.js
// 두 드라이버는 모양이 같아서, 아래 Store의 SQL 한 벌로 둘 다 동작한다.
//
// 테이블
//   users     계정: 아이디, 비밀번호 해시, 레이팅, 전적
//   sessions  로그인 상태 (브라우저 쿠키의 토큰 ↔ 사용자)
//   games     끝난 대국: 대국자, 결과, 기보, 레이팅 변화
//
// Store의 함수는 모두 async(Promise를 돌려줌)다. RDS는 네트워크 너머에 있기 때문.

const fs = require('fs');
const crypto = require('crypto');

const INITIAL_RATING = 1500;
const SESSION_DAYS = 30;

// ───────────── 레이팅 (Elo) ─────────────
// 기대 승률 = 1 / (1 + 10^((상대 - 나) / 400))
// 새 레이팅 = 지금 + K × (실제 결과 - 기대 승률)   실제 결과: 이기면 1, 지면 0
// K: 처음 20판은 40 (빨리 제자리를 찾도록), 그 뒤로 24
function expectedScore(my, opp) {
  return 1 / (1 + Math.pow(10, (opp - my) / 400));
}
function kFactor(games) {
  return games < 20 ? 40 : 24;
}
function eloUpdate(winner, loser) {
  const ew = expectedScore(winner.rating, loser.rating);
  const el = expectedScore(loser.rating, winner.rating);
  return {
    winner: Math.round(winner.rating + kFactor(winner.games) * (1 - ew)),
    loser: Math.round(loser.rating + kFactor(loser.games) * (0 - el)),
  };
}

// ───────────── 비밀번호 ─────────────
// scrypt: 일부러 계산이 오래 걸리게 만든 해시 함수. 비밀번호 원문은 어디에도 저장하지 않는다.
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve({ salt, hash: key.toString('hex') })));
  });
}
async function checkPassword(password, salt, hash) {
  const h = await hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(h.hash, 'hex'), Buffer.from(hash, 'hex'));
}

const USERNAME_RE = /^[A-Za-z0-9가-힣_]{2,16}$/;

class Store {
  /** @param driver SqliteDriver | PostgresDriver */
  constructor(driver) {
    this.driver = driver;
    this.kind = driver.kind;
    this.label = driver.label;
  }

  async init() {
    await this.driver.migrate(INITIAL_RATING);
    return this;
  }

  // 연결 확인 (/health 에서 사용)
  async ping() {
    await this.driver.get('SELECT 1 AS ok');
    return true;
  }

  // 예전 버전이 저장한 data/games.jsonl 기록을 한 번만 옮겨 온다.
  async importJsonl(file) {
    if (!fs.existsSync(file)) return 0;
    if ((await this.driver.get('SELECT COUNT(*) AS n FROM games')).n > 0) return 0;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    let n = 0;
    for (const line of lines) {
      try {
        const g = JSON.parse(line);
        await this.saveGame({
          code: g.code, type: g.type || 'quick', size: g.size || 19, komi: g.komi ?? 6.5, timeControl: null,
          blackName: g.black, whiteName: g.white, winner: g.winner, reason: g.reason,
          moves: g.moves || [], startedAt: g.startedAt, endedAt: g.endedAt || new Date().toISOString(),
        });
        n += 1;
      } catch { /* 깨진 줄은 건너뜀 */ }
    }
    return n;
  }

  // ── 계정 ──
  async createUser(username, password) {
    username = String(username || '').trim();
    password = String(password || '');
    if (!USERNAME_RE.test(username)) throw new Error('아이디는 2~16자의 한글, 영문, 숫자, _만 쓸 수 있습니다.');
    if (password.length < 6 || password.length > 100) throw new Error('비밀번호는 6자 이상이어야 합니다.');
    if (await this.getUserByName(username)) throw new Error('이미 있는 아이디입니다.');
    const { salt, hash } = await hashPassword(password);
    let row;
    try {
      row = await this.driver.get(
        'INSERT INTO users (username, pass_hash, pass_salt, created_at) VALUES (?, ?, ?, ?) RETURNING id',
        [username, hash, salt, new Date().toISOString()]
      );
    } catch (err) {
      // 두 사람이 거의 동시에 같은 아이디로 가입한 경우
      if (this.driver.isUniqueViolation(err)) throw new Error('이미 있는 아이디입니다.');
      throw err;
    }
    return this.getUser(Number(row.id));
  }

  async verifyLogin(username, password) {
    const row = await this.driver.get('SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [String(username || '').trim()]);
    if (!row) {
      await hashPassword(String(password || ''), 'x'); // 없는 아이디도 같은 시간이 걸리게 (아이디 존재 여부 추측 방지)
      return null;
    }
    const ok = await checkPassword(String(password || ''), row.pass_salt, row.pass_hash);
    return ok ? publicUser(row) : null;
  }

  async getUser(id) {
    const row = await this.driver.get('SELECT * FROM users WHERE id = ?', [id]);
    return row ? publicUser(row) : null;
  }

  async getUserByName(username) {
    const row = await this.driver.get('SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [String(username || '').trim()]);
    return row ? publicUser(row) : null;
  }

  // ── 로그인 세션 ──
  async createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_DAYS * 86400000);
    await this.driver.run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
      token, userId, now.toISOString(), expires.toISOString(),
    ]);
    return token;
  }

  async getSessionUser(token) {
    if (!token || typeof token !== 'string') return null;
    const row = await this.driver.get(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
      [token, new Date().toISOString()]
    );
    return row ? publicUser(row) : null;
  }

  async deleteSession(token) {
    await this.driver.run('DELETE FROM sessions WHERE token = ?', [token]);
  }

  // 만료된 세션 정리 (서버가 주기적으로 부름)
  async deleteExpiredSessions() {
    await this.driver.run('DELETE FROM sessions WHERE expires_at <= ?', [new Date().toISOString()]);
  }

  // ── 대국 기록 ──
  async saveGame(g) {
    const row = await this.driver.get(`
      INSERT INTO games (code, type, size, komi, time_control, black_user_id, white_user_id, black_name, white_name,
        winner, reason, move_count, moves, rated, black_rating_before, black_rating_after,
        white_rating_before, white_rating_after, started_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, [
      g.code ?? null, g.type, g.size, g.komi, g.timeControl ?? null, g.blackUserId ?? null, g.whiteUserId ?? null,
      g.blackName, g.whiteName, g.winner, g.reason, g.moves.length, JSON.stringify(g.moves), g.rated ? 1 : 0,
      g.ratings?.black.before ?? null, g.ratings?.black.after ?? null,
      g.ratings?.white.before ?? null, g.ratings?.white.after ?? null,
      g.startedAt ?? null, g.endedAt ?? new Date().toISOString(),
    ]);
    return Number(row.id);
  }

  /**
   * 레이팅 대국 결과 반영: 두 사람의 레이팅과 전적을 한 번에(트랜잭션) 바꾼다.
   * PostgreSQL에서는 두 사람의 행을 잠가서(FOR UPDATE) 동시에 반영돼도 값이 꼬이지 않는다.
   * @returns {{black:{before,after}, white:{before,after}}}
   */
  async applyRatedResult(blackUserId, whiteUserId, winner) {
    return this.driver.transaction(async (tx) => {
      const rows = await tx.all(`SELECT * FROM users WHERE id IN (?, ?) ORDER BY id${this.driver.forUpdate}`, [blackUserId, whiteUserId]);
      const b = rows.find((r) => r.id === blackUserId);
      const w = rows.find((r) => r.id === whiteUserId);
      if (!b || !w) throw new Error('레이팅을 반영할 사용자를 찾을 수 없습니다.');
      const [win, lose] = winner === 'black' ? [b, w] : [w, b];
      const next = eloUpdate(win, lose);
      const upd = 'UPDATE users SET rating = ?, games = games + 1, wins = wins + ?, losses = losses + ? WHERE id = ?';
      await tx.run(upd, [next.winner, 1, 0, win.id]);
      await tx.run(upd, [next.loser, 0, 1, lose.id]);
      const after = (u) => (u.id === win.id ? next.winner : next.loser);
      return { black: { before: b.rating, after: after(b) }, white: { before: w.rating, after: after(w) } };
    });
  }

  async recentGames(limit = 20) {
    const rows = await this.driver.all('SELECT * FROM games ORDER BY ended_at DESC, id DESC LIMIT ?', [limit]);
    return rows.map(publicGame);
  }

  async userGames(userId, limit = 20) {
    const rows = await this.driver.all(
      'SELECT * FROM games WHERE black_user_id = ? OR white_user_id = ? ORDER BY ended_at DESC, id DESC LIMIT ?',
      [userId, userId, limit]
    );
    return rows.map(publicGame);
  }

  async leaderboard(limit = 20) {
    const rows = await this.driver.all('SELECT * FROM users WHERE games > 0 ORDER BY rating DESC, wins DESC, id ASC LIMIT ?', [limit]);
    return rows.map(publicUser);
  }

  async close() {
    await this.driver.close();
  }
}

/**
 * 환경변수를 보고 DB를 골라 연결하고 표를 만든다.
 * @param {{ sqliteFile?: string, env?: object }} opts  sqliteFile: PostgreSQL 설정이 없을 때 쓸 SQLite 파일
 */
async function openStore({ sqliteFile = ':memory:', env = process.env } = {}) {
  const { configFromEnv, PostgresDriver } = require('./db-postgres');
  const pgConfig = configFromEnv(env);
  let driver;
  if (pgConfig) driver = new PostgresDriver(pgConfig);
  else {
    const { SqliteDriver } = require('./db-sqlite');
    driver = new SqliteDriver(sqliteFile);
  }
  try {
    return await new Store(driver).init();
  } catch (err) {
    await driver.close().catch(() => {});
    throw err;
  }
}

// 바깥으로 내보낼 때 비밀번호 해시 같은 건 빼고
function publicUser(r) {
  return { id: r.id, username: r.username, rating: r.rating, games: r.games, wins: r.wins, losses: r.losses, createdAt: r.created_at };
}
function publicGame(r) {
  return {
    id: r.id, code: r.code, type: r.type, size: r.size, komi: r.komi, timeControl: r.time_control,
    black: r.black_name, white: r.white_name, blackUserId: r.black_user_id, whiteUserId: r.white_user_id,
    winner: r.winner, reason: r.reason, moveCount: r.move_count, rated: !!r.rated,
    blackRating: r.black_rating_before == null ? null : { before: r.black_rating_before, after: r.black_rating_after },
    whiteRating: r.white_rating_before == null ? null : { before: r.white_rating_before, after: r.white_rating_after },
    startedAt: r.started_at, endedAt: r.ended_at,
  };
}

module.exports = { Store, openStore, eloUpdate, expectedScore, INITIAL_RATING };
