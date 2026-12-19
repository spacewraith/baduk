// 테스트용 가짜 KataGo: 진짜 KataGo 분석 엔진과 같은 형식(JSON 한 줄 질문 → JSON 한 줄 대답)으로 대답한다.
// 실력은 없다. 비어 있는 자리 중 가운데에 가까운 곳을 고르고, 상대가 통과하면 따라 통과한다.
// 사용: node tools/fake-katago.js analysis -config x -model y

const readline = require('readline');
const COLS = 'ABCDEFGHJKLMNOPQRST';

process.stderr.write('KataGo (fake)\n');

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let q;
  try {
    q = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ error: 'Could not parse input line as json request' }) + '\n');
    return;
  }
  const size = q.boardXSize;
  const occupied = new Set(q.moves.filter(([, m]) => m !== 'pass').map(([, m]) => m));
  const last = q.moves[q.moves.length - 1];
  let move = 'pass';
  if (!(last && last[1] === 'pass')) {
    const c = (size - 1) / 2;
    let best = null;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const name = `${COLS[x]}${size - y}`;
        if (occupied.has(name)) continue;
        const d = Math.abs(x - c) + Math.abs(y - c) + Math.random() * 0.1;
        if (!best || d < best.d) best = { d, name };
      }
    }
    if (best) move = best.name;
  }
  const wr = 0.5 + 0.02 * (q.moves.length % 5);
  const resp = {
    id: q.id,
    turnNumber: q.moves.length,
    isDuringSearch: false,
    moveInfos: [{ move, order: 0, visits: q.maxVisits || 1, winrate: wr, scoreLead: 1.5, prior: 0.3, pv: [move] }],
    rootInfo: { currentPlayer: q.moves.length % 2 ? 'W' : 'B', winrate: wr, scoreLead: 1.5, visits: q.maxVisits || 1 },
  };
  if (q.includePolicy) {
    const policy = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) policy.push(occupied.has(`${COLS[x]}${size - y}`) ? -1 : 1 / (size * size));
    policy.push(0.001);
    resp.policy = policy;
  }
  setTimeout(() => process.stdout.write(JSON.stringify(resp) + '\n'), 20);
});
