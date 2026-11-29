// 바둑 시계 규칙 — 서버(판정)와 브라우저(화면 표시)가 같은 파일을 쓴다.
//
// 시간 설정 tc = { main: 기본 시간(ms), byoTime: 초읽기 한 번의 길이(ms), byoPeriods: 초읽기 횟수 }
//  · 기본 시간을 다 쓰면 초읽기로 넘어간다.
//  · 초읽기 안에 두면 그 초읽기 시간이 다시 처음부터 시작된다.
//  · 초읽기 시간을 넘기면 횟수가 하나 줄고, 횟수를 다 쓰면 시간패.
// 시계 상태 s = { main: 남은 기본 시간, byo: 지금 초읽기의 남은 시간, periods: 남은 초읽기 횟수 }

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GoClock = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 고를 수 있는 값 (분 / 초 / 회)
  const MAIN_MINUTES = [0, 1, 3, 5, 10, 20, 30];
  const BYO_OPTIONS = [
    { sec: 0, periods: 0, label: '없음' },
    { sec: 10, periods: 3, label: '10초 3회' },
    { sec: 20, periods: 3, label: '20초 3회' },
    { sec: 30, periods: 3, label: '30초 3회' },
    { sec: 30, periods: 5, label: '30초 5회' },
    { sec: 60, periods: 3, label: '60초 3회' },
  ];
  const DEFAULT = { mainMin: 10, byoSec: 30, byoPeriods: 3 };

  /** 사용자가 고른 값을 검사해서 ms 단위 설정으로 바꾼다. 이상한 값은 기본값으로. */
  function normalize(input) {
    const o = input || {};
    let mainMin = Number(o.mainMin);
    if (!MAIN_MINUTES.includes(mainMin)) mainMin = DEFAULT.mainMin;
    let byo = BYO_OPTIONS.find((b) => b.sec === Number(o.byoSec) && b.periods === Number(o.byoPeriods));
    if (!byo) byo = BYO_OPTIONS.find((b) => b.sec === DEFAULT.byoSec && b.periods === DEFAULT.byoPeriods);
    if (mainMin === 0 && byo.periods === 0) mainMin = 1; // 시간이 0이면 둘 수가 없음
    return { main: mainMin * 60000, byoTime: byo.sec * 1000, byoPeriods: byo.periods };
  }

  /** "10분 + 30초 3회" 같은 설명 */
  function describe(tc) {
    const parts = [];
    if (tc.main > 0) parts.push(`${Math.round(tc.main / 60000)}분`);
    if (tc.byoPeriods > 0) parts.push(`초읽기 ${Math.round(tc.byoTime / 1000)}초 ${tc.byoPeriods}회`);
    return parts.join(' + ');
  }

  /** 빠른 대전에서 같은 설정끼리 묶기 위한 키 */
  function key(tc) {
    return `${tc.main}/${tc.byoTime}x${tc.byoPeriods}`;
  }

  function initial(tc) {
    return { main: tc.main, byo: tc.byoTime, periods: tc.byoPeriods };
  }

  /** 시계 상태를 elapsed(ms)만큼 흐르게 한 결과. 원본은 바꾸지 않는다. timeout = 시간패 */
  function advance(s, tc, elapsed) {
    let main = s.main;
    let byo = s.byo;
    let periods = s.periods;
    let rest = Math.max(0, elapsed);
    const used = Math.min(main, rest);
    main -= used;
    rest -= used;
    if (main > 0) return { main, byo, periods, timeout: false };
    if (periods <= 0 || tc.byoTime <= 0) return { main: 0, byo: 0, periods: 0, timeout: true };
    while (rest >= byo && periods > 0) {
      rest -= byo; // 이번 초읽기를 다 써서 횟수가 하나 줄어듦
      periods -= 1;
      byo = tc.byoTime;
    }
    if (periods <= 0) return { main: 0, byo: 0, periods: 0, timeout: true };
    return { main: 0, byo: byo - rest, periods, timeout: false };
  }

  /** 수를 둔 직후: 초읽기 중이었다면 초읽기 시간이 다시 처음부터 */
  function afterMove(s, tc) {
    if (s.main <= 0 && s.periods > 0) return { main: 0, byo: tc.byoTime, periods: s.periods };
    return { main: s.main, byo: s.byo, periods: s.periods };
  }

  /** 지금 줄어들고 있는 시간(ms): 기본 시간 또는 이번 초읽기 */
  function remaining(s) {
    return s.main > 0 ? s.main : s.byo;
  }

  return { MAIN_MINUTES, BYO_OPTIONS, DEFAULT, normalize, describe, key, initial, advance, afterMove, remaining };
});
