// 기존 SQLite 파일(data/baduk.db)의 계정·세션·대국 기록을 PostgreSQL(RDS)로 옮긴다. 한 번만 실행.
//
// 사용법 (EC2에서, /etc/baduk.env의 DB 설정을 그대로 사용):
//   sudo -u baduk bash -c 'set -a; . /etc/baduk.env; set +a; node scripts/sqlite-to-postgres.js data/baduk.db'
//
// 옮길 RDS 쪽 표가 비어 있을 때만 실행된다 (이미 쓰고 있는 DB를 덮어쓰지 않도록).

const path = require('path');
const { SqliteDriver } = require('../server/db-sqlite');
const { PostgresDriver, configFromEnv } = require('../server/db-postgres');
const { INITIAL_RATING } = require('../server/db');

const TABLES = {
  users: ['id', 'username', 'pass_hash', 'pass_salt', 'rating', 'games', 'wins', 'losses', 'created_at'],
  sessions: ['token', 'user_id', 'created_at', 'expires_at'],
  games: ['id', 'code', 'type', 'size', 'komi', 'time_control', 'black_user_id', 'white_user_id', 'black_name', 'white_name',
    'winner', 'reason', 'move_count', 'moves', 'rated', 'black_rating_before', 'black_rating_after',
    'white_rating_before', 'white_rating_after', 'started_at', 'ended_at'],
};

async function main() {
  const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'baduk.db'));
  const config = configFromEnv();
  if (!config) throw new Error('PostgreSQL 설정(DB_HOST 또는 DATABASE_URL)이 없습니다.');

  const src = new SqliteDriver(file);
  const dst = new PostgresDriver(config);
  try {
    await dst.migrate(INITIAL_RATING);
    for (const t of Object.keys(TABLES)) {
      const { n } = await dst.get(`SELECT COUNT(*) AS n FROM ${t}`);
      if (n > 0) throw new Error(`대상 DB의 ${t} 표에 이미 ${n}개가 있어서 중단합니다.`);
    }
    await dst.transaction(async (tx) => {
      for (const [t, cols] of Object.entries(TABLES)) {
        const rows = await src.all(`SELECT ${cols.join(', ')} FROM ${t}`);
        const sql = `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
        for (const r of rows) await tx.run(sql, cols.map((c) => r[c]));
        console.log(`${t}: ${rows.length}개 옮김`);
      }
      // id를 직접 넣었으니, 다음에 만들어질 id가 겹치지 않게 번호표를 맞춘다
      for (const t of ['users', 'games']) {
        await tx.run(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 0) + 1, false)`);
      }
    });
    console.log(`완료: ${file} → ${dst.label}`);
  } finally {
    await src.close();
    await dst.close();
  }
}

main().catch((err) => {
  console.error('실패:', err.message);
  process.exit(1);
});
