// 바둑 봇: 모든 빈 자리를 검토해 점수를 매기고 가장 좋은 수를 고른다.
// 탐색(수읽기) 없이 "한 수 앞"만 보는 규칙 기반 봇이라 가볍고, 서버에서 바로 돌아간다.
//
// 점수 기준
//  + 상대 돌 따내기, 단수에 걸린 내 돌 살리기, 상대를 단수로 몰기
//  + 초반 3·4선 화점 근처, 이미 둔 돌 근처
//  − 스스로 단수에 들어가기(자충), 1선(가장자리) 수, 내 집(눈) 메우기는 아예 제외
//  난이도: 'easy'는 무작위성을 크게 줘서 실수를 자주 하고, 'normal'은 거의 최선의 수를 고른다.

const { EMPTY, other } = require('./game');

const NOISE = { easy: 7, normal: 1.2 };

// 내 돌로만 둘러싸인 진짜 눈이면 메우지 않는다.
function isOwnEye(game, i, color) {
  const b = game.board;
  for (const n of game.neighbors(i)) if (b[n] !== color) return false;
  const s = game.size;
  const x = i % s;
  const y = Math.floor(i / s);
  let bad = 0;
  let total = 0;
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= s || ny >= s) continue;
    total += 1;
    if (b[ny * s + nx] === other(color)) bad += 1;
  }
  return total < 4 ? bad === 0 : bad < 2;
}

function nearStones(game, i, dist = 2) {
  const s = game.size;
  const x = i % s;
  const y = Math.floor(i / s);
  for (let dy = -dist; dy <= dist; dy++) {
    for (let dx = -dist; dx <= dist; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < s && ny < s && game.board[ny * s + nx] !== EMPTY) return true;
    }
  }
  return false;
}

// 세력 지도: 각 돌이 주변(거리 3 이내)에 영향력을 퍼뜨린다. 양수 = 내 쪽, 음수 = 상대 쪽
function influenceMap(game, color) {
  const s = game.size;
  const inf = new Float32Array(s * s);
  for (let i = 0; i < game.board.length; i++) {
    const c = game.board[i];
    if (c === EMPTY) continue;
    const sign = c === color ? 1 : -1;
    const x = i % s;
    const y = Math.floor(i / s);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const d = Math.abs(dx) + Math.abs(dy);
        const nx = x + dx;
        const ny = y + dy;
        if (d > 3 || nx < 0 || ny < 0 || nx >= s || ny >= s) continue;
        inf[ny * s + nx] += sign * (4 - d);
      }
    }
  }
  return inf;
}

function scoreMove(game, color, i, r, inf) {
  const s = game.size;
  const x = i % s;
  const y = Math.floor(i / s);
  const opp = other(color);
  const edge = Math.min(x, y, s - 1 - x, s - 1 - y); // 0 = 1선
  const moveNo = game.moves.length;
  let score = 0;

  // 따내기
  score += r.captured.length * 12;

  // 단수에 걸린 내 돌 살리기 / 상대를 단수로 몰기
  const seen = new Set();
  for (const n of game.neighbors(i)) {
    if (seen.has(n) || game.board[n] === EMPTY) continue;
    const before = game.groupAt(game.board, n);
    before.stones.forEach((st) => seen.add(st));
    if (game.board[n] === color && before.libs.size === 1 && r.own.libs.size >= 2) {
      score += 8 + before.stones.length * 4;
    }
    if (game.board[n] === opp && r.board[n] === opp) {
      const after = game.groupAt(r.board, n);
      if (after.libs.size === 1) score += 3 + after.stones.length * 2;
      else if (after.libs.size === 2) score += 0.8;
    }
  }

  // 스스로 단수(자충)는 크게 감점
  if (r.own.libs.size === 1 && r.captured.length === 0) score -= 6 + r.own.stones.length * 6;
  else score += Math.min(r.own.libs.size, 4) * 0.4;

  // 위치: 가장자리 감점, 초반 3·4선 가산
  if (edge === 0) score -= 3;
  else if (edge === 1 && moveNo < s * 2) score -= 1;
  if (moveNo < 6 && (edge === 2 || edge === 3)) score += s >= 13 ? 3 : 1.5;
  if (moveNo < 2 && s <= 9 && x === (s - 1) / 2 && y === (s - 1) / 2) score += 2; // 9줄은 천원도 좋은 첫 수

  // 이미 둔 돌 근처를 선호 (아무것도 없는 곳에 혼자 두는 수 방지)
  if (moveNo > 0) score += nearStones(game, i) ? 1.5 : -0.5;

  // 세력: 경계(서로 세력이 비슷한 곳)에 두면 집이 넓어진다.
  // 이미 확실한 내 집 안이나, 상대 세력이 아주 강한 곳은 손해
  if (inf && moveNo > 0) {
    const v = inf[i];
    if (v >= 8) score -= 3; // 이미 내 집
    else if (v <= -9) score -= 2; // 상대 세력 깊숙한 곳
    else if (Math.abs(v) <= 3) score += 2; // 경계
  }
  // 아직 아무도 없는 넓은 곳(큰 자리)
  if (inf && moveNo > 0 && moveNo < s * s * 0.3 && inf[i] === 0 && edge >= 2) score += s >= 13 ? 2.5 : 1;

  return score;
}

/**
 * 봇이 둘 수를 고른다.
 * @returns {{x:number,y:number}|null}  null이면 통과
 */
function chooseMove(game, color, level = 'normal') {
  const noise = NOISE[level] ?? NOISE.normal;
  let best = null;
  let bestScore = -Infinity;
  const inf = influenceMap(game, color);

  for (let i = 0; i < game.board.length; i++) {
    if (game.board[i] !== EMPTY) continue;
    if (isOwnEye(game, i, color)) continue;
    const r = game.simulate(color, i);
    if (r.error) continue;
    const sc = scoreMove(game, color, i, r, level === 'easy' ? null : inf) + Math.random() * noise;
    if (sc > bestScore) {
      bestScore = sc;
      best = i;
    }
  }

  if (best === null || bestScore < -2) return null; // 둘 만한 곳이 없으면 통과

  // 상대가 통과했다면: 내가 이기고 있거나 큰 수가 없으면 따라서 통과해 대국을 끝낸다.
  const last = game.lastMove;
  if (last && last.pass && last.color !== color) {
    const sc = game.score();
    const myLead = color === sc.winner;
    if (myLead || bestScore < 4) return null;
  }

  return { x: best % game.size, y: Math.floor(best / game.size) };
}

module.exports = { chooseMove };
