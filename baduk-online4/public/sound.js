// 소리: 바둑돌 놓는 소리, 돌 따내는 소리, 초읽기(음성으로 세어 주기)
// 음원 파일 없이 브라우저의 Web Audio로 직접 합성하고, 초읽기는 브라우저 음성 합성(TTS)으로 읽는다.
// 한국어 음성이 없는 브라우저에서는 '삐' 소리로 대신 센다.

(function () {
  'use strict';

  const prefs = { sfx: true, voice: true };
  let ctx = null;

  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  // 브라우저는 사용자가 한 번 누르기 전까지 소리를 막으므로, 첫 클릭 때 오디오를 깨워 둔다.
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
    window.addEventListener(ev, () => audio(), { passive: true });
  }

  function noiseBuffer(c, seconds, decayPow) {
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decayPow);
    return buf;
  }

  /** 바둑돌 놓는 소리: '딱'(돌이 판에 부딪힘) + '톡'(나무판 울림) */
  function stone(volume = 1) {
    if (!prefs.sfx) return;
    const c = audio();
    if (!c) return;
    const t = c.currentTime + 0.005;
    // 딱 — 아주 짧은 잡음을 높은 대역만 통과
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, 0.05, 7);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2300 + Math.random() * 500;
    bp.Q.value = 1.4;
    const g1 = c.createGain();
    g1.gain.value = 0.9 * volume;
    src.connect(bp).connect(g1).connect(c.destination);
    src.start(t);
    // 톡 — 낮게 떨어지는 짧은 울림
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(330 + Math.random() * 30, t);
    o.frequency.exponentialRampToValueAtTime(170, t + 0.09);
    const g2 = c.createGain();
    g2.gain.setValueAtTime(0.4 * volume, t);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    o.connect(g2).connect(c.destination);
    o.start(t);
    o.stop(t + 0.14);
  }

  /** 돌을 따낼 때: 따낸 돌을 통에 담는 '달그락' */
  function capture(n) {
    if (!prefs.sfx) return;
    const c = audio();
    if (!c) return;
    const count = Math.min(Math.max(n, 1), 5);
    for (let k = 0; k < count; k++) {
      const t = c.currentTime + 0.2 + k * 0.075 + Math.random() * 0.02;
      const src = c.createBufferSource();
      src.buffer = noiseBuffer(c, 0.03, 5);
      const hp = c.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = 3800 + Math.random() * 800;
      hp.Q.value = 2;
      const g = c.createGain();
      g.gain.value = 0.5;
      src.connect(hp).connect(g).connect(c.destination);
      src.start(t);
    }
  }

  /** 짧은 '삐' (음성이 없을 때 초읽기용) */
  function beep(high) {
    const c = audio();
    if (!c) return;
    const t = c.currentTime + 0.005;
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = high ? 1320 : 880;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (high ? 0.22 : 0.12));
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.25);
  }

  // ── 음성 ──
  let koVoice = null;
  let voicesKnown = false;
  function loadVoices() {
    const ss = window.speechSynthesis;
    if (!ss) return;
    const list = ss.getVoices();
    if (list.length) {
      voicesKnown = true;
      koVoice = list.find((v) => /^ko(-|_|$)/i.test(v.lang)) || null;
    }
  }
  if (window.speechSynthesis) {
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
  }

  /** 한국어로 읽어 준다. 읽을 수 없으면 false */
  function speak(text) {
    const ss = window.speechSynthesis;
    if (!ss || typeof SpeechSynthesisUtterance === 'undefined') return false;
    if (voicesKnown && !koVoice) return false; // 한국어 음성이 없는 브라우저
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    u.rate = 1.15;
    if (koVoice) u.voice = koVoice;
    ss.cancel(); // 앞의 말이 밀리지 않도록
    ss.speak(u);
    return true;
  }

  const NUM = ['', '하나', '둘', '셋', '넷', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];

  /** 초읽기: 10초부터 "열, 아홉, … 하나" */
  function countdown(sec) {
    if (sec < 1 || sec > 10) return;
    if (prefs.voice && speak(NUM[sec])) return;
    if (prefs.sfx || prefs.voice) beep(sec <= 3);
  }

  /** 안내 멘트: "삼십 초", "마지막 초읽기입니다" 등 */
  function announce(text) {
    if (prefs.voice && speak(text)) return;
    if (prefs.sfx || prefs.voice) beep(false);
  }

  function setPrefs(p) {
    Object.assign(prefs, p);
    if (!prefs.voice && window.speechSynthesis) window.speechSynthesis.cancel();
  }

  window.GoSound = { stone, capture, beep, countdown, announce, setPrefs, prefs, hasKoreanVoice: () => !!koVoice };
})();
