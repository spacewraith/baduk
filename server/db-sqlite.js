// SQLite 드라이버 — 내 컴퓨터에서 개발·테스트할 때 쓴다. (Node.js 22.13 이상 내장 node:sqlite)
// 운영(EC2 + RDS)에서는 db-postgres.js가 쓰이고, 이 파일은 불러오지 않는다.
//
// 드라이버 공통 모양 (db.js의 Store가 이것만 사용):
//   all(sql, params) → 행 배열     get(sql, params) → 행 | undefined     run(sql, params)
//   transaction(async (tx) => ...)   tx도 all/get/run을 가진다
//   migrate()  close()   kind   forUpdate(행 잠금 구문)
// SQL의 자리 표시자는 '?'로 쓴다.

const fs = require('fs');
const path = require('path');

class SqliteDriver {
  constructor(file) {
    const { DatabaseSync } = require('node:sqlite');
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.kind = 'sqlite';
    this.label = file === ':memory:' ? 'SQLite (메모리)' : `SQLite (${file})`;
    this.forUpdate = ''; // SQLite는 파일 전체 잠금이라 행 잠금 구문이 없다
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.lock = Promise.resolve();
  }

  async all(sql, params = []) {
    return this.db.prepare(sql).all(...params);
  }
  async get(sql, params = []) {
    return this.db.prepare(sql).get(...params);
  }
  async run(sql, params = []) {
    this.db.prepare(sql).run(...params);
  }

  // 연결이 하나뿐이므로 트랜잭션은 한 번에 하나씩 차례로 실행한다.
  transaction(fn) {
    const job = this.lock.then(async () => {
      this.db.exec('BEGIN');
      try {
        const out = await fn(this);
        this.db.exec('COMMIT');
        return out;
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    });
    this.lock = job.catch(() => {});
    return job;
  }

  async migrate(initialRating) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        username    TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        pass_hash   TEXT    NOT NULL,
        pass_salt   TEXT    NOT NULL,
        rating      INTEGER NOT NULL DEFAULT ${initialRating},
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
        type            TEXT    NOT NULL,
        size            INTEGER NOT NULL,
        komi            REAL    NOT NULL,
        time_control    TEXT,
        black_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        white_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        black_name      TEXT    NOT NULL,
        white_name      TEXT    NOT NULL,
        winner          TEXT    NOT NULL,
        reason          TEXT    NOT NULL,
        move_count      INTEGER NOT NULL,
        moves           TEXT    NOT NULL,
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
      CREATE INDEX IF NOT EXISTS users_username_lower ON users(LOWER(username));
    `);
  }

  isUniqueViolation(err) {
    return /UNIQUE constraint failed/i.test(String(err && err.message));
  }

  async close() {
    this.db.close();
  }
}

module.exports = { SqliteDriver };
