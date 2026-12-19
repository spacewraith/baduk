// 게임 서버: 웹 화면 배포 + 계정/레이팅 API + 매칭 + 방 관리 + 실시간 착수 동기화(웹소켓)
// 웹·웹소켓은 Node.js 기본 모듈만 사용. 외부 패키지는 PostgreSQL 드라이버(pg) 하나뿐
// 데이터베이스: DB_HOST가 있으면 AWS RDS(PostgreSQL), 없으면 SQLite 파일 (server/db.js). Node 22.13 이상

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { attachWebSocket } = require('./ws');
const { Game, GoError, BLACK, WHITE } = require('./game');
const { chooseMove } = require('./bot');
const { KataGo } = require('./katago');

// ── AI(KataGo) ── 서버가 켜질 때 KataGo를 따로 실행해 둔다. 없으면 내장 봇만 사용
const katago = new KataGo();
katago.start();

// 봇 난이도: 입문·초급은 내장 봇, 중급·고급·최강은 KataGo AI
const BOT_LEVELS = {
  easy: { name: '입문', engine: 'builtin', builtin: 'easy' },
  normal: { name: '초급', engine: 'builtin', builtin: 'normal' },
  ai1: { name: '중급', engine: 'katago', kata: 'easy', fallback: 'normal' },
  ai2: { name: '고급', engine: 'katago', kata: 'normal', fallback: 'normal' },
  ai3: { name: '최강', engine: 'katago', kata: 'hard', fallback: 'normal' },
};
const { openStore } = require('./db');
const Clock = require('../public/clock');

const PORT = Number(process.env.PORT || 3000);
// EC2에서 Nginx 뒤에 둘 때는 HOST=127.0.0.1 로 해서 외부에서 3000번으로 바로 못 들어오게 한다
const HOST = process.env.HOST || '0.0.0.0';
const KOMI = Number(process.env.KOMI || 6.5);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

// ── 데이터베이스 ── (서버를 켤 때 main()에서 연결: RDS(PostgreSQL) 또는 SQLite 파일)
/** @type {import('./db').Store} */
let db = null;

/** token → { name, connId, roomCode, userId } */
const players = new Map();
/** code → { code, type, seats:[token], colors:{1:token,2:token}, game, status, size, tc, rated, ratings, ... } */
const rooms = new Map();
/** connId → 연결 객체 */
const conns = new Map();
/** 빠른 대전 대기열: [{ token, key, size, tc, since }] — 같은 판 크기·시간 설정끼리만 매칭 */
let queue = [];

// ───────────────────── HTTP ─────────────────────
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, obj, status = 200, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// 로그인 쿠키: HttpOnly(자바스크립트로 못 읽음) + SameSite=Lax(다른 사이트에서 못 보냄)
function sessionCookie(req, token, maxAgeSec) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
  return `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`;
}

function readJson(req, limit = 10 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('요청이 너무 큽니다.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('잘못된 요청입니다.'));
      }
    });
    req.on('error', reject);
  });
}

// 로그인/회원가입 시도 제한: IP당 5분에 20번
const attempts = new Map();
function tooManyAttempts(req) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 5 * 60 * 1000);
  list.push(now);
  attempts.set(ip, list);
  return list.length > 20;
}

function currentUser(req) {
  return db.getSessionUser(parseCookies(req.headers.cookie).sid);
}

const api = {
  // 상태 확인: 로드밸런서/모니터링이 서버 상태를 확인하는 주소. DB 연결이 안 되면 503
  'GET /health': async (req, res) => {
    const playing = [...rooms.values()].filter((r) => r.status === 'playing').length;
    let dbOk = false;
    try {
      dbOk = await db.ping();
    } catch (err) {
      console.error('[health] DB 연결 실패:', err.message);
    }
    sendJson(res, {
      ok: dbOk,
      db: { kind: db.kind, ok: dbOk },
      online: [...players.values()].filter((p) => p.connId && p.connId !== 'bot').length,
      playing,
      queue: queue.length,
      ai: katago.info(),
      uptimeSec: Math.round(process.uptime()),
    }, dbOk ? 200 : 503);
  },
  'GET /api/games': async (req, res) => sendJson(res, await db.recentGames(20)),
  'GET /api/leaderboard': async (req, res) => sendJson(res, await db.leaderboard(20)),
  'GET /api/me': async (req, res) => sendJson(res, { user: await currentUser(req) }),
  // AI 상태: 로비에서 KataGo 사용 가능 여부와 난이도 목록을 보여 줄 때
  'GET /api/bot-info': (req, res) => sendJson(res, {
    katago: katago.info(),
    levels: Object.entries(BOT_LEVELS).map(([id, l]) => ({ id, name: l.name, engine: l.engine, available: l.engine === 'builtin' || katago.ready })),
  }),
  'GET /api/time-options': (req, res) => sendJson(res, { mainMinutes: Clock.MAIN_MINUTES, byo: Clock.BYO_OPTIONS, default: Clock.DEFAULT }),

  'POST /api/signup': async (req, res) => {
    if (tooManyAttempts(req)) return sendJson(res, { error: '시도가 너무 많습니다. 잠시 후 다시 해 주세요.' }, 429);
    const body = await readJson(req);
    let user;
    try {
      user = await db.createUser(body.username, body.password);
    } catch (err) {
      return sendJson(res, { error: err.message }, 400);
    }
    const token = await db.createSession(user.id);
    console.log(`[account] 회원가입: ${user.username}`);
    sendJson(res, { user }, 200, { 'Set-Cookie': sessionCookie(req, token, 30 * 86400) });
  },

  'POST /api/login': async (req, res) => {
    if (tooManyAttempts(req)) return sendJson(res, { error: '시도가 너무 많습니다. 잠시 후 다시 해 주세요.' }, 429);
    const body = await readJson(req);
    const user = await db.verifyLogin(body.username, body.password);
    if (!user) return sendJson(res, { error: '아이디 또는 비밀번호가 맞지 않습니다.' }, 401);
    const token = await db.createSession(user.id);
    sendJson(res, { user }, 200, { 'Set-Cookie': sessionCookie(req, token, 30 * 86400) });
  },

  'POST /api/logout': async (req, res) => {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid) await db.deleteSession(sid);
    sendJson(res, { ok: true }, 200, { 'Set-Cookie': sessionCookie(req, '', 0) });
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const handler = api[`${req.method} ${url.pathname}`];
    if (handler) return await handler(req, res);

    // 사용자 프로필: /api/users/아이디
    const m = url.pathname.match(/^\/api\/users\/([^/]+)$/);
    if (m && req.method === 'GET') {
      const user = await db.getUserByName(decodeURIComponent(m[1]));
      if (!user) return sendJson(res, { error: '없는 사용자입니다.' }, 404);
      return sendJson(res, { user, games: await db.userGames(user.id, 20) });
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, { error: 'Not found' }, 404);
  } catch (err) {
    console.error(err);
    return sendJson(res, { error: err.message || '서버 오류' }, 500);
  }

  // 정적 파일 (public 폴더 밖은 접근 불가)
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ───────────────────── 도우미 ─────────────────────
const cleanName = (s) => String(s || '').replace(/[<>]/g, '').trim().slice(0, 16);

// 대국 설정 검사: 판 크기 + 시간 설정
function normalizeSettings(s = {}) {
  const size = [9, 13, 19].includes(Number(s.size)) ? Number(s.size) : 19;
  return { size, tc: Clock.normalize(s) };
}

function newCode() {
  let c;
  do c = crypto.randomBytes(3).toString('hex').toUpperCase();
  while (rooms.has(c));
  return c;
}

function emitTo(connId, event, data) {
  const c = connId && conns.get(connId);
  if (c) c.emit(event, data);
}

function colorOf(room, token) {
  if (!room.colors) return null;
  if (room.colors[BLACK] === token) return BLACK;
  if (room.colors[WHITE] === token) return WHITE;
  return null;
}

function seatInfo(token) {
  if (!token) return null;
  const p = players.get(token);
  // 레이팅은 DB를 매번 읽지 않고 플레이어 정보에 기억해 둔 값을 쓴다 (로그인할 때·대국이 끝날 때 갱신)
  const member = !!p?.userId;
  return { name: p?.name || '이름 없음', online: !!p?.connId, rating: member ? p.rating ?? null : null, member };
}

function viewFor(room, token) {
  return {
    code: room.code,
    type: room.type,
    status: room.status,
    you: colorOf(room, token),
    black: room.colors ? seatInfo(room.colors[BLACK]) : null,
    white: room.colors ? seatInfo(room.colors[WHITE]) : null,
    size: room.size,
    timeControl: Clock.describe(room.tc),
    rated: !!room.rated,
    ratings: room.ratings || null, // 대국이 끝나면 레이팅 변화 { black:{before,after}, white:{...} }
    // 봇(KataGo) 대국: AI가 본 형세 — 흑 승률(0~1), 흑 기준 집 차이
    ai: room.type === 'bot' ? { engine: room.engine, level: room.botLevelName, eval: room.aiEval || null } : null,
    game: room.game ? room.game.snapshot() : null,
  };
}

// 방에 있는 두 사람에게 각자의 시점으로 최신 상태를 보낸다.
function broadcast(room) {
  for (const t of room.seats) {
    const p = players.get(t);
    if (p?.connId && p.roomCode === room.code) emitTo(p.connId, 'state', viewFor(room, t));
  }
}

function createRoom(type, seats, settings) {
  const code = newCode();
  const room = { code, type, seats, colors: null, game: null, status: 'waiting', createdAt: Date.now(), size: settings.size, tc: settings.tc };
  rooms.set(code, room);
  for (const t of seats) players.get(t).roomCode = code;
  return room;
}

function startRoom(room) {
  const [a, b] = room.seats;
  // 흑백은 무작위. 봇 대전은 사람이 흑(먼저 둠)
  const aIsBlack = room.type === 'bot' ? true : Math.random() < 0.5;
  room.colors = { [BLACK]: aIsBlack ? a : b, [WHITE]: aIsBlack ? b : a };
  // 레이팅 대국: 빠른 대전 + 두 사람 모두 로그인한 서로 다른 회원
  const ub = players.get(room.colors[BLACK])?.userId;
  const uw = players.get(room.colors[WHITE])?.userId;
  room.rated = room.type === 'quick' && !!ub && !!uw && ub !== uw;
  room.userIds = { [BLACK]: ub || null, [WHITE]: uw || null };
  room.game = new Game(room.size, KOMI, room.tc);
  room.game.start();
  room.status = 'playing';
  room.startedAt = Date.now();
  const label = { quick: '빠른 대전', invite: '방 초대', bot: `봇 대전 · ${room.botLevelName}${room.engine === 'katago' ? ' · KataGo AI' : ''}` }[room.type];
  console.log(`[room ${room.code}] 대국 시작 (${label}, ${room.size}줄, ${Clock.describe(room.tc)}${room.rated ? ', 레이팅' : ''})`);
}

// ── 봇 ──
const isBotToken = (t) => typeof t === 'string' && t.startsWith('bot:');

// 상태가 바뀐 뒤 공통 처리: 끝났으면 기록, 아니면 전송하고 봇 차례면 봇이 둔다.
function afterChange(room) {
  if (room.game.over) return finish(room);
  broadcast(room);
  scheduleBot(room);
}

function scheduleBot(room) {
  if (room.type !== 'bot' || room.status !== 'playing' || room.botTimer) return;
  const g = room.game;
  const botToken = room.colors[g.turn];
  if (!isBotToken(botToken)) return;
  const color = g.turn;
  const moveNo = g.moves.length;
  const lv = BOT_LEVELS[room.botLevel] || BOT_LEVELS.normal;
  // 사람처럼 잠깐 생각하는 시간 (KataGo가 더 오래 생각하면 그만큼 기다림)
  room.botTimer = setTimeout(async () => {
    let mv;
    let usedAi = false;
    if (room.engine === 'katago' && katago.ready) {
      try {
        const r = await katago.genmove(g, lv.kata);
        mv = r.move;
        if (r.eval) room.aiEval = r.eval;
        usedAi = true;
      } catch (err) {
        console.log(`[room ${room.code}] KataGo 오류 → 이번 수는 내장 봇: ${err.message}`);
      }
    }
    room.botTimer = null;
    // 기다리는 동안 상황이 바뀌었으면(기권, 나감, 시간패 등) 버린다
    if (room.status !== 'playing' || room.game !== g || g.over || g.turn !== color || g.moves.length !== moveNo) return;
    if (!usedAi) mv = chooseMove(g, color, lv.builtin || lv.fallback || 'normal');
    try {
      if (mv) g.play(color, mv.x, mv.y);
      else g.pass(color);
    } catch (err) {
      // AI가 고른 수가 우리 규칙에서 안 되면 내장 봇이 다시 고름
      const alt = chooseMove(g, color, 'normal');
      try {
        if (alt) g.play(color, alt.x, alt.y);
        else g.pass(color);
      } catch {
        g.pass(color);
      }
    }
    afterChange(room);
  }, 350 + Math.random() * 450);
}

function removeRoom(room) {
  clearTimeout(room.botTimer);
  for (const t of room.seats) {
    if (isBotToken(t)) players.delete(t);
  }
  rooms.delete(room.code);
}

// 대국 종료: 레이팅 반영 → 데이터베이스에 기록 → 두 사람에게 결과 전송
// 상태는 바로 'finished'로 바꿔서(두 번 끝나지 않게) DB 작업이 끝나기를 기다린 뒤 결과를 보낸다.
// 부르는 쪽은 기다리지 않아도 된다 (오류는 여기서 기록하고 넘어감).
async function finish(room) {
  clearTimeout(room.botTimer);
  room.botTimer = null;
  room.status = 'finished';
  room.finishedAt = Date.now();
  const g = room.game;
  const winner = g.result.winner === BLACK ? 'black' : 'white';
  try {
    if (room.rated) {
      room.ratings = await db.applyRatedResult(room.userIds[BLACK], room.userIds[WHITE], winner);
      // 기억해 둔 레이팅도 새 값으로
      for (const [color, key] of [[BLACK, 'black'], [WHITE, 'white']]) {
        const p = players.get(room.colors[color]);
        if (p && p.userId === room.userIds[color]) p.rating = room.ratings[key].after;
      }
    }
    await db.saveGame({
      code: room.code,
      type: room.type,
      size: g.size,
      komi: g.komi,
      timeControl: Clock.describe(room.tc),
      blackUserId: room.userIds[BLACK],
      whiteUserId: room.userIds[WHITE],
      blackName: seatInfo(room.colors[BLACK]).name,
      whiteName: seatInfo(room.colors[WHITE]).name,
      winner,
      reason: g.result.reason,
      moves: g.moves.map((m) => (m.pass ? 'pass' : `${m.x},${m.y}`)),
      rated: room.rated,
      ratings: room.ratings,
      startedAt: new Date(room.startedAt).toISOString(),
      endedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[db] 대국 기록 저장 실패:', err);
  }
  const r = room.ratings;
  console.log(`[room ${room.code}] 대국 종료: ${g.result.reason}${r ? ` (레이팅 흑 ${r.black.before}→${r.black.after}, 백 ${r.white.before}→${r.white.after})` : ''}`);
  broadcast(room);
}

// 지금 있는 방/대기열에서 빠진다. 대국 중에 나가면 기권 처리.
function leaveCurrent(token) {
  const p = players.get(token);
  if (!p) return;
  queue = queue.filter((q) => q.token !== token);
  const room = p.roomCode && rooms.get(p.roomCode);
  p.roomCode = null;
  if (!room) return;
  if (room.status === 'waiting') {
    rooms.delete(room.code);
    return;
  }
  if (room.status === 'playing') {
    room.game.resign(colorOf(room, token));
    finish(room);
  }
  if (room.type === 'bot') removeRoom(room); // 봇 방은 사람이 나가면 바로 정리
}

function ratingOf(token) {
  const p = players.get(token);
  return p?.userId ? p.rating ?? 1500 : 1500;
}

// ───────────────────── 이벤트 처리 (클라이언트 → 서버) ─────────────────────
// 메시지 형식:  클라이언트 → 서버 {e: 이벤트, d: 데이터, ack?: 번호}
//              서버 → 클라이언트 {e: 이벤트, d: 데이터} 또는 {ack: 번호, d: 응답}

const handlers = {
  // 접속/재접속: 브라우저에 저장된 token으로 같은 사람임을 확인하고, 하던 대국을 복구한다.
  // 로그인한 사람이면(쿠키) 계정과 연결하고, 다른 기기에서 하던 대국도 이어서 할 수 있다.
  hello(conn, data = {}) {
    let token = typeof data.token === 'string' ? data.token : null;
    let p = token && players.get(token);
    if (conn.user) {
      // 같은 계정이 이미 대국 중이면 그 자리를 이어받는다
      for (const [t, q] of players) {
        if (q.userId === conn.user.id && q.roomCode && rooms.has(q.roomCode) && t !== token) {
          token = t;
          p = q;
          break;
        }
      }
    }
    if (!p) {
      token = crypto.randomUUID();
      p = { name: `손님${Math.floor(1000 + Math.random() * 9000)}`, connId: null, roomCode: null, userId: null };
      players.set(token, p);
    }
    const prev = p.connId && conns.get(p.connId);
    if (prev && prev !== conn) {
      prev.emit('notice', '다른 탭에서 접속해 이 탭의 연결을 끊었습니다.');
      prev.kicked = true;
      prev.ws.close();
    }
    p.connId = conn.id;
    conn.token = token;
    if (conn.user) {
      p.userId = conn.user.id;
      p.name = conn.user.username; // 회원은 아이디가 곧 이름
      p.rating = conn.user.rating;
    } else {
      if (p.userId) p.name = `손님${Math.floor(1000 + Math.random() * 9000)}`; // 로그아웃함
      p.userId = null;
      p.rating = null;
      if (data.name) p.name = cleanName(data.name);
    }

    const room = p.roomCode && rooms.get(p.roomCode);
    setImmediate(() => (room ? broadcast(room) : conn.emit('lobby')));
    return { token, name: p.name, user: conn.user || null };
  },

  setName(conn, name) {
    const { p } = me(conn);
    if (!p.userId && cleanName(name)) p.name = cleanName(name);
  },

  quickMatch(conn, data = {}) {
    const { token, p } = me(conn);
    const room = currentRoom(p);
    if (room && room.status !== 'finished') throw new GoError('이미 방에 들어가 있습니다.');
    p.roomCode = null;
    const settings = normalizeSettings(data);
    const key = `${settings.size}|${Clock.key(settings.tc)}`;
    queue = queue.filter((q) => q.token !== token && players.get(q.token)?.connId); // 다시 줄 서기 + 끊긴 사람 정리

    // 같은 설정으로 기다리는 사람 중 레이팅이 가장 가까운 사람 (같은 계정끼리는 제외)
    const myRating = ratingOf(token);
    let best = null;
    for (const q of queue) {
      if (q.key !== key) continue;
      const other = players.get(q.token);
      if (p.userId && other?.userId === p.userId) continue;
      const diff = Math.abs(ratingOf(q.token) - myRating);
      if (!best || diff < best.diff) best = { q, diff };
    }
    if (best) {
      queue = queue.filter((q) => q !== best.q);
      const r = createRoom('quick', [best.q.token, token], settings);
      startRoom(r);
      broadcast(r);
    } else {
      queue.push({ token, key, since: Date.now() });
      conn.emit('queued', { size: settings.size, timeControl: Clock.describe(settings.tc) });
    }
  },

  cancelMatch(conn) {
    const { token } = me(conn);
    queue = queue.filter((q) => q.token !== token);
    conn.emit('lobby');
  },

  createRoom(conn, data = {}) {
    const { token, p } = me(conn);
    const room = currentRoom(p);
    if (room && room.status !== 'finished') throw new GoError('이미 방에 들어가 있습니다.');
    queue = queue.filter((q) => q.token !== token);
    broadcast(createRoom('invite', [token], normalizeSettings(data)));
  },

  joinRoom(conn, data = {}) {
    const { token, p } = me(conn);
    const code = String(data.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) throw new GoError('방을 찾을 수 없습니다. 코드를 확인해 주세요.');
    if (room.seats.includes(token)) {
      p.roomCode = code;
      return broadcast(room);
    }
    if (room.status !== 'waiting') throw new GoError('이미 대국이 시작된 방입니다.');
    const cur = currentRoom(p);
    if (cur && cur.status !== 'finished') throw new GoError('이미 다른 방에 들어가 있습니다.');
    queue = queue.filter((q) => q.token !== token);
    room.seats.push(token);
    p.roomCode = code;
    startRoom(room);
    broadcast(room);
  },

  move(conn, data = {}) {
    const { token, room } = playing(conn);
    room.game.play(colorOf(room, token), Number(data.x), Number(data.y));
    afterChange(room);
  },

  pass(conn) {
    const { token, room } = playing(conn);
    room.game.pass(colorOf(room, token));
    afterChange(room);
  },

  // 봇과 연습 대국: level = easy·normal(내장 봇) | ai1·ai2·ai3(KataGo AI), 판 크기·시간은 대국 설정을 따름
  botMatch(conn, data = {}) {
    const { token, p } = me(conn);
    const room = currentRoom(p);
    if (room && room.status !== 'finished') throw new GoError('이미 방에 들어가 있습니다.');
    queue = queue.filter((q) => q.token !== token);
    const level = Object.prototype.hasOwnProperty.call(BOT_LEVELS, data.level) ? data.level : 'easy';
    const lv = BOT_LEVELS[level];
    let engine = lv.engine;
    if (engine === 'katago' && !katago.ready) {
      engine = 'builtin';
      conn.emit('notice', 'KataGo AI가 꺼져 있어서 내장 봇(초급)이 대신 둡니다.');
    }
    const botToken = `bot:${crypto.randomUUID()}`;
    const name = engine === 'katago' ? `돌돌이 (${lv.name} · KataGo AI)` : `돌돌이 (${lv.engine === 'katago' ? '초급' : lv.name})`;
    players.set(botToken, { name, connId: 'bot', roomCode: null, userId: null });
    const r = createRoom('bot', [token, botToken], normalizeSettings(data));
    r.botLevel = level;
    r.botLevelName = lv.name;
    r.engine = engine;
    startRoom(r);
    afterChange(r);
  },

  resign(conn) {
    const { token, room } = playing(conn);
    room.game.resign(colorOf(room, token));
    finish(room);
  },

  leave(conn) {
    leaveCurrent(me(conn).token);
    conn.emit('lobby');
  },
};

function me(conn) {
  const p = conn.token && players.get(conn.token);
  if (!p) throw new GoError('접속 정보가 없습니다. 새로고침해 주세요.');
  return { token: conn.token, p };
}
function currentRoom(p) {
  return p.roomCode ? rooms.get(p.roomCode) : null;
}
function playing(conn) {
  const { token, p } = me(conn);
  const room = currentRoom(p);
  if (!room || room.status !== 'playing') throw new GoError('진행 중인 대국이 없습니다.');
  return { token, room };
}

let nextConnId = 1;
attachWebSocket(server, '/ws', (ws, req) => {
  const conn = {
    id: nextConnId++,
    ws,
    token: null,
    user: null,
    emit: (e, d) => ws.send(JSON.stringify({ e, d })),
  };
  conns.set(conn.id, conn);
  // 웹소켓 연결을 열 때 브라우저가 보낸 로그인 쿠키로 누구인지 확인 (DB 조회).
  // 조회가 끝나기 전에 온 메시지는 끝날 때까지 기다렸다가 온 순서대로 처리한다.
  const ready = db
    .getSessionUser(parseCookies(req.headers.cookie).sid)
    .then((user) => {
      conn.user = user;
    })
    .catch((err) => console.error('[db] 세션 확인 실패:', err.message));

  ws.on('message', async (text) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    const fn = handlers[msg && msg.e];
    if (!fn || !Object.prototype.hasOwnProperty.call(handlers, msg.e)) return;
    await ready;
    if (!conns.has(conn.id)) return; // 기다리는 사이 연결이 끊김
    try {
      const result = fn(conn, msg.d);
      if (msg.ack) ws.send(JSON.stringify({ ack: msg.ack, d: result ?? null }));
    } catch (err) {
      if (err instanceof GoError) conn.emit('notice', err.message); // 규칙 오류는 그 사람에게만 알림
      else {
        console.error(err);
        conn.emit('notice', '서버 오류가 발생했습니다.');
      }
    }
  });

  ws.on('close', () => {
    conns.delete(conn.id);
    const p = conn.token && players.get(conn.token);
    if (!p || p.connId !== conn.id) return;
    p.connId = null;
    queue = queue.filter((q) => q.token !== conn.token);
    const room = currentRoom(p);
    if (room) broadcast(room); // 상대에게 '연결 끊김' 표시 (시계는 계속 흐름)
  });
});

// ───────────────────── 주기 작업 ─────────────────────
// 0.5초마다: 시간 초과 검사
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status === 'playing' && room.game.tick()) finish(room);
  }
}, 500);

// 25초마다: 연결 확인(ping). 응답 없는 연결은 정리
setInterval(() => {
  for (const c of conns.values()) {
    if (!c.ws.alive) {
      c.ws.terminate();
      continue;
    }
    c.ws.alive = false;
    c.ws.ping();
  }
}, 25 * 1000);

// 1분마다: 오래된 방 정리
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const stale =
      (room.status === 'finished' && now - room.finishedAt > 30 * 60 * 1000) ||
      (room.status === 'waiting' && now - room.createdAt > 60 * 60 * 1000);
    if (!stale) continue;
    for (const t of room.seats) {
      const p = players.get(t);
      if (p && p.roomCode === room.code) p.roomCode = null;
    }
    removeRoom(room);
  }
}, 60 * 1000);

// 6시간마다: 만료된 로그인 세션 삭제
setInterval(() => {
  db.deleteExpiredSessions().catch((err) => console.error('[db] 세션 정리 실패:', err.message));
}, 6 * 60 * 60 * 1000).unref();

// 서버를 끌 때(systemctl stop 등) 데이터베이스 연결을 안전하게 닫기
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    server.close();
    katago.stop();
    try { await db?.close(); } catch { /* 이미 닫힘 */ }
    process.exit(0);
  });
}

// 서버 시작: DB에 먼저 연결하고(표가 없으면 만듦), 성공하면 요청을 받기 시작한다.
async function main() {
  try {
    db = await openStore({ sqliteFile: path.join(DATA_DIR, 'baduk.db') });
  } catch (err) {
    console.error('[db] 데이터베이스에 연결할 수 없습니다:', err.message);
    console.error('      RDS 엔드포인트·사용자·비밀번호(DB_*), 보안 그룹(EC2 → RDS 5432 허용)을 확인해 주세요.');
    process.exit(1);
  }
  const imported = await db.importJsonl(path.join(DATA_DIR, 'games.jsonl'));
  if (imported) console.log(`[db] 예전 대국 기록 ${imported}개를 데이터베이스로 옮겼습니다.`);
  await db.deleteExpiredSessions().catch(() => {});
  server.listen(PORT, HOST, () => {
    console.log(`온라인 바둑 서버 실행 중: http://localhost:${PORT}  (데이터베이스: ${db.label})`);
  });
}

main();
