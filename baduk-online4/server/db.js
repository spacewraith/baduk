// 데이터베이스 — Node.js에 내장된 SQLite(node:sqlite)를 쓴다. 별도 설치가 필요 없다.
// 파일: data/baduk.db  (DATA_DIR 환경변수로 위치 변경)
//
// 테이블
//   users     계정: 아이디, 비밀번호 해시, 레이팅, 전적
//   sessions  로그인 상태 (브라우저 쿠키의 토큰 ↔ 사용자)
//   games     끝난 대국: 대국자, 결과, 기보, 레이팅 변화
//
// 클라우드에서 AWS RDS(MySQL/PostgreSQL) 같은 DB로 옮길 때는 이 파일의 함수들만 같은 이름으로 다시 구현하면 된다.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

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
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        username    TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        pass_hash   TEXT    NOT NULL,
        pass_salt   TEXT    NOT NULL,
        rating      INTEGER NOT NULL DEFAULT ${INITIAL_RATING},
        games       INTEGER NOT NULL DEFAULT 0,
        wins        INTEGER NOT NULL DEFAULT 0,
        losses      INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT    NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token       TEXT    PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at  TEXT    NOT NULL,
        expires_at  TEXT    NOT NULL
      );
      CREATE TABLE IF NOT EXISTS games (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        code            TEXT,
        type            TEXT    NOT NULL,           -- quick | invite | bot
        size            INTEGER NOT NULL,
        komi            REAL    NOT NULL,
        time_control    TEXT,                       -- "10분 + 초읽기 30초 3회"
        black_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        white_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        black_name      TEXT    NOT NULL,
        white_name      TEXT    NOT NULL,
        winner          TEXT    NOT NULL,           -- black | white
        reason          TEXT    NOT NULL,
        move_count      INTEGER NOT NULL,
        moves           TEXT    NOT NULL,           -- JSON 배열 ["3,15","pass",...]
        rated           INTEGER NOT NULL DEFAULT 0,
        black_rating_before INTEGER, black_rating_after INTEGER,
        white_rating_before INTEGER, white_rating_after INTEGER,
        started_at      TEXT,
        ended_at        TEXT    NOT NULL
      );
      CREATE INDEX IF NOT EXISTS games_ended ON games(ended_at DESC);
      CREATE INDEX IF NOT EXISTS games_black ON games(black_user_id);
      CREATE INDEX IF NOT EXISTS games_white ON games(white_user_id);
      CREATE INDEX IF NOT EXISTS users_rating ON users(rating DESC);
    `);
  }

  // 예전 버전이 저장한 data/games.jsonl 기록을 한 번만 옮겨 온다.
  importJsonl(file) {
    if (!fs.existsSync(file)) return 0;
    if (this.db.prepare('SELECT COUNT(*) AS n FROM games').get().n > 0) return 0;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    let n = 0;
    for (const line of lines) {
      try {
        const g = JSON.parse(line);
        this.saveGame({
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
    if (this.getUserByName(username)) throw new Error('이미 있는 아이디입니다.');
    const { salt, hash } = await hashPassword(password);
    const info = this.db
      .prepare('INSERT INTO users (username, pass_hash, pass_salt, created_at) VALUES (?, ?, ?, ?)')
      .run(username, hash, salt, new Date().toISOString());
    return this.getUser(Number(info.lastInsertRowid));
  }

  async verifyLogin(username, password) {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
    if (!row) {
      await hashPassword(String(password || ''), 'x'); // 없는 아이디도 같은 시간이 걸리게 (아이디 존재 여부 추측 방지)
      return null;
    }
    const ok = await checkPassword(String(password || ''), row.pass_salt, row.pass_hash);
    return ok ? publicUser(row) : null;
  }

  getUser(id) {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return row ? publicUser(row) : null;
  }

  getUserByName(username) {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
    return row ? publicUser(row) : null;
  }

  // ── 로그인 세션 ──
  createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_DAYS * 86400000);
    this.db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, userId, now.toISOString(), expires.toISOString());
    return token;
  }

  getSessionUser(token) {
    if (!token) return null;
    const row = this.db
      .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?')
      .get(token, new Date().toISOString());
    return row ? publicUser(row) : null;
  }

  deleteSession(token) {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  // ── 대국 기록 ──
  saveGame(g) {
    const info = this.db.prepare(`
      INSERT INTO games (code, type, size, komi, time_control, black_user_id, white_user_id, black_name, white_name,
        winner, reason, move_count, moves, rated, black_rating_before, black_rating_after,
        white_rating_before, white_rating_after, started_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      g.code ?? null, g.type, g.size, g.komi, g.timeControl ?? null, g.blackUserId ?? null, g.whiteUserId ?? null,
      g.blackName, g.whiteName, g.winner, g.reason, g.moves.length, JSON.stringify(g.moves), g.rated ? 1 : 0,
      g.ratings?.black.before ?? null, g.ratings?.black.after ?? null,
      g.ratings?.white.before ?? null, g.ratings?.white.after ?? null,
      g.startedAt ?? null, g.endedAt ?? new Date().toISOString()
    );
    return Number(info.lastInsertRowid);
  }

  /**
   * 레이팅 대국 결과 반영: 두 사람의 레이팅과 전적을 한 번에(트랜잭션) 바꾼다.
   * @returns {{black:{before,after}, white:{before,after}}}
   */
  applyRatedResult(blackUserId, whiteUserId, winner) {
    this.db.exec('BEGIN');
    try {
      const b = this.db.prepare('SELECT * FROM users WHERE id = ?').get(blackUserId);
      const w = this.db.prepare('SELECT * FROM users WHERE id = ?').get(whiteUserId);
      const [win, lose] = winner === 'black' ? [b, w] : [w, b];
      const next = eloUpdate(win, lose);
      const upd = this.db.prepare('UPDATE users SET rating = ?, games = games + 1, wins = wins + ?, losses = losses + ? WHERE id = ?');
      upd.run(next.winner, 1, 0, win.id);
      upd.run(next.loser, 0, 1, lose.id);
      this.db.exec('COMMIT');
      const after = (u) => (u.id === win.id ? next.winner : next.loser);
      return { black: { before: b.rating, after: after(b) }, white: { before: w.rating, after: after(w) } };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  recentGames(limit = 20) {
    return this.db.prepare('SELECT * FROM games ORDER BY ended_at DESC, id DESC LIMIT ?').all(limit).map(publicGame);
  }

  userGames(userId, limit = 20) {
    return this.db
      .prepare('SELECT * FROM games WHERE black_user_id = ? OR white_user_id = ? ORDER BY ended_at DESC, id DESC LIMIT ?')
      .all(userId, userId, limit)
      .map(publicGame);
  }

  leaderboard(limit = 20) {
    return this.db
      .prepare('SELECT * FROM users WHERE games > 0 ORDER BY rating DESC, wins DESC, id ASC LIMIT ?')
      .all(limit)
      .map(publicUser);
  }

  close() {
    this.db.close();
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

module.exports = { Store, eloUpdate, expectedScore, INITIAL_RATING };
