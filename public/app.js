// 클라이언트: 화면을 그리고 사용자의 입력을 서버로 보낸다.
// 규칙 판정은 하지 않는다 — 서버가 보내 준 상태(state)를 그대로 그린다.

(() => {
  const BLACK = 1;
  const WHITE = 2;
  const $ = (id) => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const storage = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경 */ } },
  };

  let token = storage.get('baduk.token');
  let state = null; // 서버가 보낸 마지막 방 상태
  let receivedAt = 0; // 그 상태를 받은 시각 (시계 카운트다운용)
  let boardSize = 0;

  // ── 서버와의 웹소켓 연결. 끊기면 자동으로 다시 연결한다 ──
  function createSocket() {
    const listeners = {};
    const acks = {};
    let ws = null;
    let ackSeq = 0;
    const fire = (e, d) => (listeners[e] || []).forEach((fn) => fn(d));
    function connect() {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => fire('connect');
      ws.onclose = () => {
        fire('disconnect');
        setTimeout(connect, 1500);
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.ack) {
          const cb = acks[m.ack];
          delete acks[m.ack];
          if (cb) cb(m.d);
        } else fire(m.e, m.d);
      };
    }
    connect();
    return {
      on(e, fn) { (listeners[e] = listeners[e] || []).push(fn); },
      // 로그인/로그아웃 뒤: 새 쿠키로 다시 연결해서 서버가 누구인지 다시 확인하게 한다
      reconnect() {
        if (ws) { ws.onclose = null; ws.close(); }
        fire('disconnect');
        connect();
      },
      emit(e, d, cb) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return toast('서버와 연결 중입니다. 잠시 후 다시 시도해 주세요.');
        const msg = { e, d };
        if (cb) { msg.ack = ++ackSeq; acks[msg.ack] = cb; }
        ws.send(JSON.stringify(msg));
      },
    };
  }
  const socket = createSocket();

  // ── 화면 전환 ──
  function show(id) {
    for (const s of ['lobby', 'waiting', 'game']) $(s).hidden = s !== id;
    if (typeof apply3d === 'function') apply3d();
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2600);
  }

  // ── 연결 / 재접속 ──
  socket.on('connect', () => {
    $('conn').textContent = '연결됨';
    $('conn').classList.add('ok');
    socket.emit('hello', { token, name: $('name').value || storage.get('baduk.name') || '' }, (res) => {
      token = res.token;
      storage.set('baduk.token', token);
      setUser(res.user);
      if (res.name && !$('name').value) $('name').value = res.name;
      // 초대 링크(?room=CODE)로 들어온 경우 자동 입장
      const code = new URLSearchParams(location.search).get('room');
      if (code) {
        history.replaceState(null, '', location.pathname);
        if (!state || state.code !== code.toUpperCase()) socket.emit('joinRoom', { code });
      }
    });
  });
  socket.on('disconnect', () => {
    $('conn').textContent = '연결 끊김 — 재접속 중…';
    $('conn').classList.remove('ok');
  });

  socket.on('notice', toast);

  socket.on('lobby', () => {
    state = null;
    show('lobby');
    loadRecent();
    loadLeaderboard();
    loadBotInfo();
  });

  socket.on('queued', (q) => {
    show('waiting');
    $('waitTitle').textContent = '상대를 찾는 중…';
    $('waitSettings').textContent = q ? `${q.size}줄 · ${q.timeControl} — 같은 설정을 고른 사람과 연결돼요` : '';
    $('invite').hidden = true;
  });

  socket.on('state', (s) => {
    const prevMoves = state?.game?.moveCount;
    const prev = state && state.code === s.code ? state : null;
    state = s;
    if (s.status !== 'waiting') {
      react(prev, s);
      playMoveSounds(prev, s);
    }
    receivedAt = Date.now();
    if (s.status === 'waiting') {
      show('waiting');
      $('waitTitle').textContent = '친구를 기다리는 중…';
      $('waitSettings').textContent = `${s.size}줄 · ${s.timeControl}`;
      $('invite').hidden = false;
      $('roomCode').textContent = s.code;
      $('inviteLink').value = `${location.origin}${location.pathname}?room=${s.code}`;
      return;
    }
    show('game');
    if (prevMoves === undefined && s.status === 'playing' && s.game.moveCount === 0) {
      toast(s.you === BLACK ? '대국 시작! 당신은 흑(선)입니다.' : '대국 시작! 당신은 백입니다.');
    }
    renderGame();
  });

  // ── 로비 동작 ──
  $('name').value = storage.get('baduk.name') || '';
  $('name').addEventListener('change', () => {
    storage.set('baduk.name', $('name').value);
    socket.emit('setName', $('name').value);
  });
  const sendName = () => {
    storage.set('baduk.name', $('name').value);
    socket.emit('setName', $('name').value);
  };
  $('btnQuick').onclick = () => { sendName(); socket.emit('quickMatch', getSettings()); };
  $('btnCreate').onclick = () => { sendName(); socket.emit('createRoom', getSettings()); };
  $('btnBot').onclick = () => {
    sendName();
    const level = document.querySelector('input[name=botLevel]:checked').value;
    storage.set('baduk.botLevel', level);
    socket.emit('botMatch', { level, ...getSettings() });
  };
  // AI(KataGo) 상태: 켜져 있으면 중급·고급·최강을 고를 수 있음
  async function loadBotInfo() {
    try {
      const info = await (await fetch('/api/bot-info')).json();
      const k = info.katago;
      const el = $('aiStatus');
      if (k.status === 'ready') {
        el.innerHTML = '중급·고급·최강은 오픈소스 바둑 AI <b>KataGo</b>가 둡니다.';
      } else if (k.status === 'starting') {
        el.textContent = 'KataGo AI 준비 중… (잠시 뒤 다시 확인)';
        setTimeout(loadBotInfo, 3000);
      } else {
        el.textContent = `KataGo AI 꺼짐${k.message ? ` — ${k.message}` : ''}. 입문·초급(내장 봇)만 쓸 수 있어요.`;
      }
      for (const lv of info.levels) {
        const input = document.querySelector(`input[name=botLevel][value="${lv.id}"]`);
        if (!input) continue;
        input.disabled = !lv.available;
        input.closest('label').classList.toggle('off', !lv.available);
        if (!lv.available && input.checked) document.querySelector('input[name=botLevel][value="normal"]').checked = true;
      }
    } catch { /* 무시 */ }
  }

  for (const [name, key] of [['botLevel', 'baduk.botLevel']]) {
    const saved = storage.get(key);
    const input = saved && document.querySelector(`input[name=${name}][value="${saved}"]`);
    if (input) input.checked = true;
  }
  $('joinForm').onsubmit = (e) => {
    e.preventDefault();
    const code = $('joinCode').value.trim();
    if (!code) return toast('방 코드를 입력해 주세요.');
    sendName();
    socket.emit('joinRoom', { code });
  };
  $('btnCancel').onclick = () => {
    if (state && state.status === 'waiting') socket.emit('leave');
    else socket.emit('cancelMatch');
  };
  $('btnCopy').onclick = async () => {
    const link = $('inviteLink').value;
    try {
      await navigator.clipboard.writeText(link);
      toast('초대 링크를 복사했습니다.');
    } catch {
      $('inviteLink').select();
      toast('링크를 선택했습니다. 복사해서 보내 주세요.');
    }
  };

  async function loadRecent() {
    try {
      const games = await (await fetch('/api/games')).json();
      const ul = $('recent');
      ul.innerHTML = '';
      if (!games.length) {
        ul.innerHTML = '<li class="muted">아직 기록이 없습니다.</li>';
        return;
      }
      for (const g of games.slice(0, 8)) {
        const li = document.createElement('li');
        const who = document.createElement('span');
        who.textContent = `● ${g.black} vs ○ ${g.white}`;
        const res = document.createElement('span');
        res.className = 'muted';
        res.textContent = `${g.winner === 'black' ? '흑' : '백'} 승 · ${g.size}줄 · ${g.moveCount}수${g.rated ? ' · 레이팅' : ''}`;
        li.append(who, res);
        ul.append(li);
      }
    } catch { /* 기록 불러오기 실패는 무시 */ }
  }

  // ── 대국 설정: 판 크기 · 기본 시간 · 초읽기 (선택한 값은 브라우저에 기억) ──
  for (const m of GoClock.MAIN_MINUTES) {
    $('selMain').append(new Option(m === 0 ? '없음 (초읽기만)' : `${m}분`, String(m)));
  }
  GoClock.BYO_OPTIONS.forEach((b, i) => $('selByo').append(new Option(b.label, String(i))));
  (function restoreSettings() {
    let saved = null;
    try { saved = JSON.parse(storage.get('baduk.settings') || 'null'); } catch { /* 무시 */ }
    const d = saved || { size: 19, mainMin: GoClock.DEFAULT.mainMin, byoSec: GoClock.DEFAULT.byoSec, byoPeriods: GoClock.DEFAULT.byoPeriods };
    const sizeInput = document.querySelector(`input[name=size][value="${d.size}"]`);
    if (sizeInput) sizeInput.checked = true;
    $('selMain').value = String(d.mainMin);
    const bi = GoClock.BYO_OPTIONS.findIndex((b) => b.sec === d.byoSec && b.periods === d.byoPeriods);
    $('selByo').value = String(bi >= 0 ? bi : 3);
  })();
  function getSettings() {
    const b = GoClock.BYO_OPTIONS[Number($('selByo').value)] || GoClock.BYO_OPTIONS[3];
    const st = {
      size: Number(document.querySelector('input[name=size]:checked').value),
      mainMin: Number($('selMain').value),
      byoSec: b.sec,
      byoPeriods: b.periods,
    };
    storage.set('baduk.settings', JSON.stringify(st));
    return st;
  }
  function updateSummary() {
    const st = getSettings();
    $('setSummary').textContent = `${st.size}줄 · ${GoClock.describe(GoClock.normalize(st))}`;
  }
  for (const elx of [...document.querySelectorAll('input[name=size]'), $('selMain'), $('selByo')]) elx.addEventListener('change', updateSummary);
  updateSummary();

  // ── 계정: 로그인 · 회원가입 · 로그아웃 ──
  let me = null;
  function setUser(user) {
    me = user || null;
    $('guestBox').hidden = !!me;
    $('memberBox').hidden = !me;
    $('nameField').hidden = !!me;
    if (me) {
      $('meName').textContent = me.username;
      $('meRating').textContent = me.rating;
      $('meRecord').textContent = me.games ? `${me.games}전 ${me.wins}승 ${me.losses}패` : '아직 레이팅 대국이 없어요';
    }
  }
  async function refreshMe() {
    try {
      const r = await (await fetch('/api/me', { credentials: 'same-origin' })).json();
      setUser(r.user);
    } catch { /* 무시 */ }
  }
  async function auth(kind) {
    const username = $('authUser').value.trim();
    const password = $('authPass').value;
    if (!username || !password) return toast('아이디와 비밀번호를 입력해 주세요.');
    try {
      const res = await fetch(`/api/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username, password }),
      });
      const r = await res.json();
      if (!res.ok) return toast(r.error || '실패했습니다.');
      $('authPass').value = '';
      setUser(r.user);
      toast(kind === 'signup' ? `가입 완료! ${r.user.username} 님 환영합니다.` : `${r.user.username} 님, 반가워요.`);
      socket.reconnect(); // 서버가 새 로그인 상태를 알도록 다시 연결
    } catch {
      toast('서버에 연결할 수 없습니다.');
    }
  }
  $('authForm').onsubmit = (e) => { e.preventDefault(); auth('login'); };
  $('btnSignup').onclick = () => auth('signup');
  $('btnLogout').onclick = async () => {
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    setUser(null);
    toast('로그아웃했습니다.');
    socket.reconnect();
  };
  $('btnMyProfile').onclick = () => me && openProfile(me.username);

  // ── 랭킹 · 프로필 ──
  async function loadLeaderboard() {
    try {
      const list = await (await fetch('/api/leaderboard')).json();
      const ol = $('leaderboard');
      ol.innerHTML = '';
      if (!list.length) {
        ol.innerHTML = '<li class="muted">아직 레이팅 대국이 없습니다.</li>';
        return;
      }
      list.slice(0, 10).forEach((u, i) => {
        const li = document.createElement('li');
        const name = document.createElement('button');
        name.type = 'button';
        name.className = 'link';
        name.textContent = `${i + 1}. ${u.username}`;
        name.onclick = () => openProfile(u.username);
        const r = document.createElement('span');
        r.className = 'muted';
        r.innerHTML = `<b></b> · ${u.wins}승 ${u.losses}패`;
        r.querySelector('b').textContent = u.rating;
        if (me && u.id === me.id) li.classList.add('mine');
        li.append(name, r);
        ol.append(li);
      });
    } catch { /* 무시 */ }
    refreshMe();
  }

  async function openProfile(username) {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(username)}`);
      const r = await res.json();
      if (!res.ok) return toast(r.error || '불러오지 못했습니다.');
      const u = r.user;
      $('pfName').textContent = u.username;
      $('pfRating').textContent = u.rating;
      $('pfRecord').textContent = `${u.games}전 ${u.wins}승 ${u.losses}패`;
      $('pfRate').textContent = u.games ? `${Math.round((u.wins / u.games) * 100)}%` : '—';
      const ul = $('pfGames');
      ul.innerHTML = '';
      if (!r.games.length) ul.innerHTML = '<li class="muted">아직 대국이 없습니다.</li>';
      for (const g of r.games) {
        const myColor = g.blackUserId === u.id ? 'black' : 'white';
        const won = g.winner === myColor;
        const oppName = myColor === 'black' ? g.white : g.black;
        const rt = myColor === 'black' ? g.blackRating : g.whiteRating;
        const li = document.createElement('li');
        const left = document.createElement('span');
        left.innerHTML = `<b class="${won ? 'win' : 'loss'}">${won ? '승' : '패'}</b> `;
        left.append(`vs ${oppName} (${myColor === 'black' ? '흑' : '백'})`);
        const right = document.createElement('span');
        right.className = 'muted';
        const diff = rt ? rt.after - rt.before : null;
        right.textContent = `${g.size}줄 · ${g.moveCount}수${diff !== null ? ` · ${diff >= 0 ? '+' : ''}${diff}` : g.type === 'bot' ? ' · 봇' : ' · 친선'}`;
        li.append(left, right);
        ul.append(li);
      }
      $('profile').showModal();
    } catch {
      toast('불러오지 못했습니다.');
    }
  }
  $('pfClose').onclick = () => $('profile').close();
  $('profile').addEventListener('click', (e) => { if (e.target === $('profile')) $('profile').close(); });

  // ── 대국 동작 ──
  $('btnPass').onclick = () => socket.emit('pass');
  $('btnResign').onclick = () => {
    if ($('btnResign').dataset.confirm === '1') {
      socket.emit('resign');
      $('btnResign').dataset.confirm = '';
      $('btnResign').textContent = '기권';
    } else {
      $('btnResign').dataset.confirm = '1';
      $('btnResign').textContent = '정말 기권?';
      setTimeout(() => {
        $('btnResign').dataset.confirm = '';
        $('btnResign').textContent = '기권';
      }, 3000);
    }
  };
  $('btnLobby').onclick = () => socket.emit('leave');

  // ── 바둑판 그리기 ──
  const CELL = 40;
  const PAD = 34;
  const starPoints = (n) => {
    if (n === 19) return [3, 9, 15];
    if (n === 13) return [3, 6, 9];
    if (n === 9) return [2, 4, 6];
    return [];
  };
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.append(e);
    return e;
  };

  let stonesLayer, markLayer, ghost;

  function buildBoard(n) {
    boardSize = n;
    const svg = $('board');
    svg.innerHTML = '';
    const span = CELL * (n - 1) + PAD * 2;
    svg.setAttribute('viewBox', `0 0 ${span} ${span}`);

    const defs = el('defs', {}, svg);
    const gb = el('radialGradient', { id: 'gB', cx: '35%', cy: '30%', r: '70%' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#5a5a5a' }, gb);
    el('stop', { offset: '100%', 'stop-color': '#0d0d0d' }, gb);
    const gw = el('radialGradient', { id: 'gW', cx: '35%', cy: '30%', r: '75%' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#ffffff' }, gw);
    el('stop', { offset: '100%', 'stop-color': '#d6cfc1' }, gw);

    el('rect', { x: 0, y: 0, width: span, height: span, rx: 10, fill: '#dcb36f' }, svg);
    const lines = el('g', { stroke: '#4a3a24', 'stroke-width': 1.4 }, svg);
    for (let i = 0; i < n; i++) {
      const p = PAD + i * CELL;
      el('line', { x1: PAD, y1: p, x2: PAD + CELL * (n - 1), y2: p }, lines);
      el('line', { x1: p, y1: PAD, x2: p, y2: PAD + CELL * (n - 1) }, lines);
    }
    for (const x of starPoints(n)) for (const y of starPoints(n)) {
      if (n === 9 && (x === 4) !== (y === 4)) continue; // 9줄은 화점 5개
      el('circle', { cx: PAD + x * CELL, cy: PAD + y * CELL, r: 4.5, fill: '#4a3a24' }, svg);
    }
    stonesLayer = el('g', {}, svg);
    markLayer = el('g', { 'pointer-events': 'none' }, svg);
    ghost = el('circle', { r: CELL * 0.46, opacity: 0.45, visibility: 'hidden', 'pointer-events': 'none' }, svg);

    // 클릭 영역: 교차점마다 투명한 사각형
    const hits = el('g', {}, svg);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const r = el('rect', {
        x: PAD + x * CELL - CELL / 2, y: PAD + y * CELL - CELL / 2,
        width: CELL, height: CELL, fill: 'transparent', class: 'hit',
      }, hits);
      r.addEventListener('click', () => onPoint(x, y));
      r.addEventListener('mouseenter', () => onHover(x, y));
      r.addEventListener('mouseleave', () => (ghost.style.visibility = 'hidden'));
    }
  }

  const myTurn = () => state && state.status === 'playing' && state.game && state.game.turn === state.you;

  function onPoint(x, y) {
    if (!state || state.status !== 'playing') return;
    if (!myTurn()) return toast('상대 차례입니다.');
    if (state.game.board[y * boardSize + x] !== 0) return;
    socket.emit('move', { x, y });
  }

  function onHover(x, y) {
    if (!myTurn() || state.game.board[y * boardSize + x] !== 0) {
      ghost.style.visibility = 'hidden';
      return;
    }
    ghost.setAttribute('cx', PAD + x * CELL);
    ghost.setAttribute('cy', PAD + y * CELL);
    ghost.setAttribute('fill', state.you === BLACK ? '#111' : '#fff');
    ghost.style.visibility = 'visible';
  }

  function renderGame() {
    const g = state.game;
    if (!g) return;
    if (boardSize !== g.size) buildBoard(g.size);

    stonesLayer.innerHTML = '';
    markLayer.innerHTML = '';
    ghost.style.visibility = 'hidden';
    const lm = g.lastMove && !g.lastMove.pass ? g.lastMove.y * g.size + g.lastMove.x : -1;
    for (let i = 0; i < g.board.length; i++) {
      const c = g.board[i];
      if (!c) continue;
      const x = i % g.size;
      const y = Math.floor(i / g.size);
      // 돌 그림자 (3D 모드에서 입체감)
      el('ellipse', {
        cx: PAD + x * CELL + 2.5, cy: PAD + y * CELL + 4, rx: CELL * 0.46, ry: CELL * 0.42,
        fill: 'rgba(40,25,10,.35)',
      }, stonesLayer);
      el('circle', {
        cx: PAD + x * CELL, cy: PAD + y * CELL, r: CELL * 0.47,
        fill: c === BLACK ? 'url(#gB)' : 'url(#gW)',
        stroke: c === BLACK ? '#000' : '#a89f8e', 'stroke-width': 0.8,
        class: i === lm && g.moveCount !== drawnMoveCount ? 'stone-new' : '',
      }, stonesLayer);
    }
    drawnMoveCount = g.moveCount;
    if (g.lastMove && !g.lastMove.pass) {
      const { x, y, color } = g.lastMove;
      el('circle', {
        cx: PAD + x * CELL, cy: PAD + y * CELL, r: CELL * 0.17, fill: 'none',
        stroke: color === BLACK ? '#f3ede2' : '#1b1916', 'stroke-width': 2.6,
      }, markLayer);
    }

    // 플레이어 패널
    for (const [color, box, info] of [[BLACK, $('pBlack'), state.black], [WHITE, $('pWhite'), state.white]]) {
      box.querySelector('.pname').textContent = info?.name ? (info.rating ? `${info.name} (${info.rating})` : info.name) : '—';
      const stat = box.querySelector('.pstat');
      const caps = g.captures[color];
      stat.textContent = (info?.online ? '접속 중' : '연결 끊김') + ` · 따낸 돌 ${caps}`;
      stat.classList.toggle('off', !info?.online);
      box.classList.toggle('turn', !g.over && g.turn === color);
      box.classList.toggle('me', state.you === color);
    }

    // 상태 문구
    const last = g.lastMove;
    let status;
    if (g.over) status = '대국 종료';
    else if (myTurn()) status = '내 차례입니다';
    else status = state.type === 'bot' ? '돌돌이가 생각 중…' : '상대 차례입니다';
    if (!g.over && last && last.pass) status += ` (${last.color === BLACK ? '흑' : '백'}이 통과함)`;
    $('status').textContent = status;
    $('info').textContent = `${g.size}줄 · 덤 ${g.komi} · ${g.moveCount}수째 · 방 ${state.code}`;
    $('tcInfo').textContent = `${state.timeControl}${state.rated ? ' · 레이팅 대국' : state.type === 'bot' ? ' · 봇 대국' : ' · 친선 대국'}`;
    renderAi();

    $('btnPass').disabled = !myTurn();
    $('btnResign').disabled = g.over;

    // 결과
    $('resultBox').hidden = !g.over;
    if (g.over && g.result) {
      const win = g.result.winner === state.you;
      $('resultTitle').textContent = `${g.result.winner === BLACK ? '흑' : '백'} 승 — ${win ? '승리!' : '패배'}`;
      $('resultReason').textContent = g.result.reason;
    }
    const rr = $('resultRating');
    if (g.over && state.ratings && state.you) {
      const mine = state.ratings[state.you === BLACK ? 'black' : 'white'];
      const d = mine.after - mine.before;
      rr.textContent = `레이팅 ${mine.before} → ${mine.after} (${d >= 0 ? '+' : ''}${d})`;
      rr.className = `rating-change ${d >= 0 ? 'up' : 'down'}`;
      rr.hidden = false;
    } else rr.hidden = true;
    renderKifu();
    update3d();
    updateClocks();
  }

  // ── 시계: 서버 시각 기준 남은 시간을 받아 화면에서 줄여 나간다 ──
  const fmt = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  // 서버가 보낸 시계 상태에서, 받은 뒤 흐른 시간만큼 진행한 값 (서버와 같은 규칙: clock.js)
  function liveClock(color) {
    const g = state.game;
    const s = g.clock[color];
    if (g.over || g.turn !== color) return { ...s, timeout: false };
    return GoClock.advance(s, g.tc, Date.now() - receivedAt);
  }
  function updateClocks() {
    if (!state || !state.game) return;
    const g = state.game;
    for (const [color, box] of [[BLACK, $('pBlack')], [WHITE, $('pWhite')]]) {
      const s = liveClock(color);
      const c = box.querySelector('.clock');
      const inByo = s.main <= 0 && g.tc.byoPeriods > 0;
      if (inByo) {
        c.innerHTML = `${Math.max(0, Math.ceil(s.byo / 1000))}<small>초 · ${s.periods}회</small>`;
      } else {
        c.textContent = fmt(s.main);
      }
      const low = inByo ? s.byo <= 10000 || s.periods <= 1 : s.main < 60 * 1000;
      c.classList.toggle('low', low);
      c.classList.toggle('byo', inByo);
    }
    countdownTick();
  }

  // ── 초읽기 음성: 내 차례에 시간이 얼마 안 남으면 소리 내어 세어 준다 ──
  //  기본 시간 또는 초읽기의 남은 시간이 30초·20초가 되면 안내하고, 10초부터 "열, 아홉, … 하나"
  const SAY_SEC = { 30: '삼십 초', 20: '이십 초' };
  let cd = { code: null, inByo: false, periods: 0, key: '', quietUntil: 0 };
  function countdownTick() {
    const g = state && state.game;
    if (!g || g.over || state.status !== 'playing' || g.turn !== state.you) return;
    if (cd.code !== state.code) cd = { code: state.code, inByo: false, periods: g.tc.byoPeriods, key: '', quietUntil: 0 };
    const s = liveClock(state.you);
    const inByo = s.main <= 0 && g.tc.byoPeriods > 0;

    // 초읽기에 처음 들어갔을 때, 초읽기 횟수가 줄었을 때 안내
    if (inByo && (!cd.inByo || s.periods < cd.periods)) {
      const first = !cd.inByo;
      cd.inByo = true;
      cd.periods = s.periods;
      cd.key = '';
      cd.quietUntil = Date.now() + 1700; // 안내가 끝날 때까지 숫자는 쉬기
      if (s.periods === 1) GoSound.announce('마지막 초읽기입니다');
      else GoSound.announce(first ? `초읽기 시작, ${s.periods}회` : `초읽기 ${s.periods}회 남았습니다`);
      return;
    }

    const sec = Math.ceil((inByo ? s.byo : s.main) / 1000);
    let call = null;
    if (sec >= 1 && sec <= 10) call = sec;
    else if (SAY_SEC[sec] && (!inByo || g.tc.byoTime > sec * 1000)) call = sec;
    if (call === null || Date.now() < cd.quietUntil) return;
    const key = `${g.moveCount}|${s.periods}|${inByo}|${call}`;
    if (cd.key === key) return;
    cd.key = key;
    if (call <= 10) GoSound.countdown(call);
    else GoSound.announce(SAY_SEC[call]);
  }

  // ── 바둑돌 소리 ──
  function playMoveSounds(prev, s) {
    const g = s.game;
    const pg = prev && prev.game;
    if (!g || !pg || g.moveCount <= pg.moveCount) return;
    if (g.lastMove && !g.lastMove.pass) {
      GoSound.stone();
      const captured = g.captures[g.lastMove.color] - pg.captures[g.lastMove.color];
      if (captured > 0) GoSound.capture(captured);
    }
  }
  // 소리 설정 (브라우저에 기억)
  for (const [id, key, pref] of [['chkSfx', 'baduk.sfx', 'sfx'], ['chkVoice', 'baduk.voice', 'voice']]) {
    const saved = storage.get(key);
    $(id).checked = saved === null ? true : saved === '1';
    GoSound.setPrefs({ [pref]: $(id).checked });
    $(id).onchange = () => {
      storage.set(key, $(id).checked ? '1' : '0');
      GoSound.setPrefs({ [pref]: $(id).checked });
      if ($(id).checked && pref === 'sfx') GoSound.stone();
    };
  }
  setInterval(updateClocks, 250);

  // ── 3D 장면 + 캐릭터 연출 ──
  // 캐릭터 '돌돌이'는 바둑판 건너편의 상대 역할. 봇 대전에서는 봇 자신, 사람과 둘 때는 상대의 아바타.
  let drawnMoveCount = -1;
  let view3d = null;
  if (window.Scene3D && Scene3D.supported()) {
    try {
      view3d = Scene3D.create($('view3d'), {
        onPick: (x, y) => onPoint(x, y),
        canHover: (x, y) => myTurn() && state.game.board[y * state.game.size + x] === 0,
        ghostColor: () => (myTurn() ? state.you : 0),
      });
    } catch (err) {
      console.warn('3D 장면을 만들 수 없습니다:', err);
      view3d = null;
    }
  }
  if (!view3d) {
    $('chk3d').checked = false;
    $('toggle3d').hidden = true;
  } else {
    const pref3d = storage.get('baduk.3d');
    $('chk3d').checked = pref3d === null ? true : pref3d === '1';
  }
  function apply3d() {
    const on = !!view3d && $('chk3d').checked;
    $('stage').classList.toggle('three', on);
    $('game').classList.toggle('immersive', on);
    if (view3d) view3d.setActive(on && !$('game').hidden);
  }
  $('chk3d').onchange = () => {
    storage.set('baduk.3d', $('chk3d').checked ? '1' : '0');
    apply3d();
  };
  $('btnResetView').onclick = () => view3d && view3d.resetView();
  apply3d();

  function update3d() {
    if (!view3d || !state || !state.game) return;
    const g = state.game;
    view3d.update({
      size: g.size,
      board: g.board,
      lastMove: g.lastMove,
      moveCount: g.moveCount,
      tvText: `흑 따낸 돌 ${g.captures[BLACK]}  ·  백 따낸 돌 ${g.captures[WHITE]}`,
    });
  }

  let moodTimer;
  function setMood(mood, holdMs) {
    if (!view3d) return;
    view3d.setMood(mood);
    clearTimeout(moodTimer);
    if (holdMs) moodTimer = setTimeout(() => setMood(baseMood()), holdMs);
  }
  function say(text, ms = 2600) {
    if (view3d) view3d.say(text, ms);
  }
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  // 대국 상황에 따른 기본 표정
  function baseMood() {
    if (!state || !state.game) return 'idle';
    const g = state.game;
    if (g.over) return g.result && g.result.winner === state.you ? 'sad' : 'happy';
    return g.turn === state.you ? 'idle' : 'think';
  }

  // 이전 상태와 새 상태를 비교해 캐릭터가 반응한다.
  function react(prev, s) {
    const g = s.game;
    if (!g) return;
    const opp = s.you === BLACK ? WHITE : BLACK;
    const oppInfo = s.you === BLACK ? s.white : s.black;
    const isBot = s.type === 'bot';

    if (!prev || !prev.game) {
      setMood(baseMood());
      if (s.status === 'playing' && g.moveCount === 0) say(isBot ? '잘 부탁해! 네가 먼저 둬.' : `잘 부탁해! 나는 ${oppInfo ? oppInfo.name : '상대'}의 아바타야.`);
      return;
    }
    const pg = prev.game;

    if (g.over && !pg.over) {
      const iWon = g.result.winner === s.you;
      setMood(iWon ? 'sad' : 'happy');
      say(iWon ? pick(['졌다… 다음엔 안 질 거야!', '으앙, 강하다…']) : pick(['이겼다! 한 판 더 할래?', '헤헤, 내가 이겼어!']), 5000);
      return;
    }
    if (oppInfo && (s.you === BLACK ? prev.white : prev.black)?.online && !oppInfo.online) {
      setMood('sad', 2500);
      say('상대가 잠깐 나갔어…');
      return;
    }
    if (g.captures[s.you] > pg.captures[s.you]) {
      setMood('surprised', 1600);
      say(pick(['앗, 잡혔다!', '헉! 내 돌이…', '아야!']));
      return;
    }
    if (g.captures[opp] > pg.captures[opp]) {
      setMood('happy', 1600);
      say(pick(['잡았다!', '냠냠, 맛있다!', '헤헤']));
      return;
    }
    if (g.lastMove && g.lastMove.pass && g.moveCount > pg.moveCount) {
      if (g.lastMove.color === s.you) say(isBot ? '통과? 그럼 나도 생각해 볼게.' : '통과했구나.');
      else say('나는 통과! 끝낼까?');
    } else if (g.moveCount > pg.moveCount && g.turn === opp && Math.random() < 0.25) {
      say(pick(['음… 어디 두지?', '흠흠…', '좋은 수인데?']), 1800);
    }
    setMood(baseMood());
  }

  // ── 기보: "12. 흑 D4" 형식 (I는 건너뛰는 바둑 좌표) ──
  const COLS = 'ABCDEFGHJKLMNOPQRST';
  function renderKifu() {
    const g = state.game;
    const ol = $('kifu');
    const moves = g.moves || [];
    if (ol.childElementCount > moves.length) ol.innerHTML = '';
    for (let i = ol.childElementCount; i < moves.length; i++) {
      const [color, x, y] = moves[i];
      const li = document.createElement('li');
      const where = x === undefined ? '통과' : `${COLS[x]}${g.size - y}`;
      li.innerHTML = `${i + 1}. ${color === BLACK ? '●' : '○'} <b></b>`;
      li.querySelector('b').textContent = where;
      ol.append(li);
    }
    ol.querySelectorAll('li.last').forEach((li) => li.classList.remove('last'));
    if (ol.lastElementChild) {
      ol.lastElementChild.classList.add('last');
      ol.scrollTop = ol.scrollHeight;
    }
  }

  // ── AI 형세 판단: KataGo가 본 흑 승률과 집 차이 ──
  function renderAi() {
    const ai = state && state.ai;
    const box = $('aiBox');
    if (!ai || ai.engine !== 'katago') { box.hidden = true; return; }
    box.hidden = false;
    $('aiLevel').textContent = `KataGo · ${ai.level}`;
    const e = ai.eval;
    if (!e) {
      $('wrBlack').style.width = '50%';
      $('wrB').textContent = '흑 —';
      $('wrW').textContent = '백 —';
      $('aiLead').textContent = '첫 수를 두면 AI가 형세를 알려 줘요.';
      return;
    }
    const b = Math.round(e.blackWinrate * 100);
    $('wrBlack').style.width = `${Math.min(98, Math.max(2, e.blackWinrate * 100))}%`;
    $('wrBar').setAttribute('aria-label', `흑 승률 ${b}%`);
    $('wrB').textContent = `흑 ${b}%`;
    $('wrW').textContent = `백 ${100 - b}%`;
    if (e.blackLead === null) $('aiLead').textContent = '';
    else {
      const lead = Math.abs(e.blackLead);
      const who = e.blackLead >= 0 ? '흑' : '백';
      const mine = (e.blackLead >= 0 ? BLACK : WHITE) === state.you;
      $('aiLead').textContent = lead < 0.5 ? '집 차이는 거의 없어요.' : `${who}이 약 ${lead.toFixed(1)}집 앞서요${mine ? ' (내가 우세)' : ''}.`;
    }
  }

  loadRecent();
  loadLeaderboard();
  loadBotInfo();
})();
