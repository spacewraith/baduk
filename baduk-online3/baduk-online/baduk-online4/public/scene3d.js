// 3D 대국 장면 — 외부 라이브러리 없이 WebGL로 직접 그린다.
// 어두운 바 공간, 네온 조명이 비치는 둥근 테이블, 바둑판과 돌, 건너편에 앉은 캐릭터 '돌돌이'.
// 마우스 드래그(터치)로 시점 회전, 휠(두 손가락)로 확대/축소, 클릭(탭)으로 착수.

(function () {
  'use strict';

  // ───────────── 행렬 계산 (열 우선, WebGL 방식) ─────────────
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    const m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (far + near) * nf; m[11] = -1; m[14] = 2 * far * near * nf;
    return m;
  }
  function lookAt(e, t, u) {
    let zx = e[0] - t[0], zy = e[1] - t[1], zz = e[2] - t[2];
    let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    let xx = u[1] * zz - u[2] * zy, xy = u[2] * zx - u[0] * zz, xz = u[0] * zy - u[1] * zx;
    l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const m = new Float32Array(16);
    m[0] = xx; m[1] = yx; m[2] = zx;
    m[4] = xy; m[5] = yy; m[6] = zy;
    m[8] = xz; m[9] = yz; m[10] = zz;
    m[12] = -(xx * e[0] + xy * e[1] + xz * e[2]);
    m[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
    m[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
    m[15] = 1;
    return m;
  }
  // 이동 + 크기 (돌처럼 회전 없는 물체용, 빠름)
  function ts(x, y, z, sx, sy, sz) {
    const m = new Float32Array(16);
    m[0] = sx; m[5] = sy; m[10] = sz; m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
    return m;
  }
  function rot(axis, a) {
    const m = ts(0, 0, 0, 1, 1, 1);
    const c = Math.cos(a), s = Math.sin(a);
    if (axis === 'x') { m[5] = c; m[6] = s; m[9] = -s; m[10] = c; }
    if (axis === 'y') { m[0] = c; m[2] = -s; m[8] = s; m[10] = c; }
    if (axis === 'z') { m[0] = c; m[1] = s; m[4] = -s; m[5] = c; }
    return m;
  }
  // 이동 · 회전(Y→X→Z) · 크기
  function trs(x, y, z, rx, ry, rz, sx, sy, sz) {
    let m = ts(x, y, z, 1, 1, 1);
    if (ry) m = mul(m, rot('y', ry));
    if (rx) m = mul(m, rot('x', rx));
    if (rz) m = mul(m, rot('z', rz));
    return mul(m, ts(0, 0, 0, sx, sy, sz));
  }
  function normalMatrix(m) {
    const a00 = m[0], a01 = m[1], a02 = m[2], a10 = m[4], a11 = m[5], a12 = m[6], a20 = m[8], a21 = m[9], a22 = m[10];
    const b01 = a22 * a11 - a12 * a21, b11 = -a22 * a10 + a12 * a20, b21 = a21 * a10 - a11 * a20;
    const det = a00 * b01 + a01 * b11 + a02 * b21 || 1e-9;
    const i = [
      b01 / det, (-a22 * a01 + a02 * a21) / det, (a12 * a01 - a02 * a11) / det,
      b11 / det, (a22 * a00 - a02 * a20) / det, (-a12 * a00 + a02 * a10) / det,
      b21 / det, (-a21 * a00 + a01 * a20) / det, (a11 * a00 - a01 * a10) / det,
    ];
    return new Float32Array([i[0], i[3], i[6], i[1], i[4], i[7], i[2], i[5], i[8]]);
  }

  // ───────────── 기본 도형 ─────────────
  function sphereGeo(lon = 40, lat = 24) {
    const p = [], n = [], uv = [], idx = [];
    for (let j = 0; j <= lat; j++) {
      const th = (j / lat) * Math.PI;
      for (let i = 0; i <= lon; i++) {
        const ph = (i / lon) * Math.PI * 2;
        const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
        p.push(x, y, z); n.push(x, y, z); uv.push(1 - i / lon, j / lat);
      }
    }
    for (let j = 0; j < lat; j++) {
      for (let i = 0; i < lon; i++) {
        const a = j * (lon + 1) + i, b = a + lon + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    return { p, n, uv, idx };
  }
  function cylinderGeo(rt, rb, h, seg = 36, caps = true) {
    const p = [], n = [], uv = [], idx = [];
    const slope = (rb - rt) / h;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      const l = Math.hypot(1, slope);
      p.push(rt * c, h / 2, rt * s, rb * c, -h / 2, rb * s);
      n.push(c / l, slope / l, s / l, c / l, slope / l, s / l);
      uv.push(i / seg, 0, i / seg, 1);
    }
    for (let i = 0; i < seg; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    if (caps) {
      for (const [y, r, ny] of [[h / 2, rt, 1], [-h / 2, rb, -1]]) {
        if (r <= 0) continue;
        const base = p.length / 3;
        p.push(0, y, 0); n.push(0, ny, 0); uv.push(0.5, 0.5);
        for (let i = 0; i <= seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          p.push(r * Math.cos(a), y, r * Math.sin(a)); n.push(0, ny, 0);
          uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
        }
        for (let i = 0; i < seg; i++) idx.push(base, base + 1 + i, base + 2 + i);
      }
    }
    return { p, n, uv, idx };
  }
  function boxGeo(w, h, d) {
    const p = [], n = [], uv = [], idx = [];
    const face = (o, u, v, nn) => {
      const b = p.length / 3;
      const pts = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (const [a, c] of pts) {
        p.push(o[0] + u[0] * a + v[0] * c, o[1] + u[1] * a + v[1] * c, o[2] + u[2] * a + v[2] * c);
        n.push(...nn); uv.push(a, c);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    };
    const x = w / 2, y = h / 2, z = d / 2;
    face([-x, y, -z], [w, 0, 0], [0, 0, d], [0, 1, 0]);
    face([-x, -y, z], [w, 0, 0], [0, 0, -d], [0, -1, 0]);
    face([-x, y, z], [w, 0, 0], [0, -h, 0], [0, 0, 1]);
    face([x, y, -z], [-w, 0, 0], [0, -h, 0], [0, 0, -1]);
    face([x, y, z], [0, 0, -d], [0, -h, 0], [1, 0, 0]);
    face([-x, y, -z], [0, 0, d], [0, -h, 0], [-1, 0, 0]);
    return { p, n, uv, idx };
  }
  // 위(+y)를 보는 사각형. uv (0,0) = (-x, -z) 모서리 = 텍스처 왼쪽 위
  function planeGeo(w, d, ru = 1, rv = 1) {
    return {
      p: [-w / 2, 0, -d / 2, w / 2, 0, -d / 2, w / 2, 0, d / 2, -w / 2, 0, d / 2],
      n: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
      uv: [0, 0, ru, 0, ru, rv, 0, rv],
      idx: [0, 1, 2, 0, 2, 3],
    };
  }

  // ───────────── 셰이더 ─────────────
  const VS = `
attribute vec3 aPos; attribute vec3 aNor; attribute vec2 aUv;
uniform mat4 uModel; uniform mat4 uViewProj; uniform mat3 uNormalMat;
varying vec3 vWorld; varying vec3 vNor; varying vec2 vUv;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vWorld = w.xyz; vNor = uNormalMat * aNor; vUv = aUv;
  gl_Position = uViewProj * w;
}`;
  const FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define NL 5
varying vec3 vWorld; varying vec3 vNor; varying vec2 vUv;
uniform vec3 uColor; uniform vec3 uEmissive; uniform float uSpec; uniform float uShin; uniform float uAlpha;
uniform sampler2D uTex; uniform float uUseTex; uniform float uUnlit; uniform float uTexAlphaOnly;
uniform vec3 uCamPos; uniform vec3 uAmbient; uniform vec3 uDirDir; uniform vec3 uDirColor;
uniform vec3 uPLPos[NL]; uniform vec3 uPLColor[NL]; uniform float uPLRange[NL];
uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
void main() {
  vec3 base = uColor;
  float alpha = uAlpha;
  if (uUseTex > 0.5) {
    vec4 t = texture2D(uTex, vUv);
    if (uTexAlphaOnly > 0.5) alpha *= t.a;
    else base = mix(base, t.rgb, t.a);
  }
  vec3 col;
  if (uUnlit > 0.5) {
    col = base + uEmissive;
  } else {
    vec3 N = normalize(vNor);
    vec3 V = normalize(uCamPos - vWorld);
    col = uAmbient * base;
    vec3 L = normalize(-uDirDir);
    vec3 H = normalize(L + V);
    col += uDirColor * (base * max(dot(N, L), 0.0) + uSpec * pow(max(dot(N, H), 0.0), uShin));
    for (int i = 0; i < NL; i++) {
      vec3 lv = uPLPos[i] - vWorld;
      float d = length(lv);
      vec3 li = lv / d;
      float att = clamp(1.0 - d / uPLRange[i], 0.0, 1.0);
      att *= att;
      vec3 hi = normalize(li + V);
      col += uPLColor[i] * att * (base * max(dot(N, li), 0.0) + uSpec * pow(max(dot(N, hi), 0.0), uShin));
    }
    col += uEmissive;
  }
  col = vec3(1.0) - exp(-col * 1.6);
  float f = smoothstep(uFogNear, uFogFar, length(uCamPos - vWorld));
  gl_FragColor = vec4(mix(col, uFogColor, f), alpha);
}`;

  // ───────────── 캔버스 텍스처 그리기 ─────────────
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  // 고정 시드 난수 (나뭇결이 매번 같게)
  function rng(seed) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  // 판 크기에 따른 여백 비율과 칸 간격 (텍스처·월드 좌표 공통)
  function boardLayout(n) {
    const mf = 0.75 / (n - 1 + 1.5);
    return { mf, cf: (1 - 2 * mf) / (n - 1) };
  }

  function drawBoardTexture(c, n) {
    const W = c.width, ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, W, W);
    g.addColorStop(0, '#e2b56c'); g.addColorStop(1, '#cf9d55');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, W);
    const r = rng(7);
    for (let i = 0; i < 260; i++) { // 나뭇결
      const y = r() * W;
      ctx.strokeStyle = `rgba(120,72,24,${0.04 + r() * 0.07})`;
      ctx.lineWidth = 1 + r() * 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 0; x <= W; x += W / 8) ctx.lineTo(x, y + Math.sin(x / W * 6 + i) * 6 * r());
      ctx.stroke();
    }
    const { mf, cf } = boardLayout(n);
    const o = mf * W, step = cf * W, end = o + step * (n - 1);
    ctx.strokeStyle = '#3d2c17';
    ctx.lineWidth = Math.max(2, W / 700);
    for (let i = 0; i < n; i++) {
      const v = o + i * step;
      ctx.beginPath(); ctx.moveTo(o, v); ctx.lineTo(end, v); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(v, o); ctx.lineTo(v, end); ctx.stroke();
    }
    ctx.lineWidth *= 2;
    ctx.strokeRect(o, o, end - o, end - o);
    const stars = n === 19 ? [3, 9, 15] : n === 13 ? [3, 6, 9] : n === 9 ? [2, 4, 6] : [];
    ctx.fillStyle = '#3d2c17';
    for (const x of stars) for (const y of stars) {
      if (n === 9 && (x === 4) !== (y === 4)) continue;
      ctx.beginPath(); ctx.arc(o + x * step, o + y * step, W / 240, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 캐릭터 얼굴: 구의 앞쪽(텍스처 u=0.75)에 그린다. 좌표는 2D 화면용 SVG와 같은 단위를 쓴다.
  const FACE = {
    eyes: {
      open(ctx) {
        ctx.fillStyle = '#231f1b';
        ctx.beginPath(); ctx.ellipse(78, 110, 6, 8, 0, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.ellipse(122, 110, 6, 8, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(80, 107, 2, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.arc(124, 107, 2, 0, 7); ctx.fill();
      },
      blink(ctx) { stroke(ctx, ['M71 111 Q78 114 85 111', 'M115 111 Q122 114 129 111'], 3.5); },
      happy(ctx) { stroke(ctx, ['M70 112 Q78 102 86 112', 'M114 112 Q122 102 130 112'], 4); },
      think(ctx) {
        ctx.fillStyle = '#231f1b';
        ctx.beginPath(); ctx.ellipse(78, 110, 6, 8, 0, 0, 7); ctx.fill();
        stroke(ctx, ['M114 110 h16'], 4);
      },
      surprised(ctx) {
        ctx.fillStyle = '#231f1b';
        ctx.beginPath(); ctx.arc(78, 109, 9, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.arc(122, 109, 9, 0, 7); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(81, 105, 3, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.arc(125, 105, 3, 0, 7); ctx.fill();
      },
      sad(ctx) {
        stroke(ctx, ['M70 106 Q78 116 86 106', 'M114 106 Q122 116 130 106'], 4);
        stroke(ctx, ['M70 98 L84 102', 'M130 98 L116 102'], 3);
      },
    },
    mouth: {
      smile(ctx) { stroke(ctx, ['M90 134 Q100 144 110 134'], 3.5); },
      think(ctx) { stroke(ctx, ['M93 138 h12'], 3.5); },
      o(ctx) { ctx.fillStyle = '#231f1b'; ctx.beginPath(); ctx.ellipse(100, 139, 6, 7, 0, 0, 7); ctx.fill(); },
      sad(ctx) { stroke(ctx, ['M90 142 Q100 132 110 142'], 3.5); },
    },
  };
  function stroke(ctx, paths, w) {
    ctx.strokeStyle = '#231f1b'; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const d of paths) ctx.stroke(new Path2D(d));
  }
  const MOODS = {
    idle: ['open', 'smile'], think: ['think', 'think'], happy: ['happy', 'smile'],
    surprised: ['surprised', 'o'], sad: ['sad', 'sad'],
  };
  function drawFace(c, mood, blink) {
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    // SVG 좌표 (100,118) → 텍스처 앞면 중앙. 1단위 ≈ 3.6px
    ctx.translate(c.width * 0.75, c.height * 0.43);
    ctx.scale(3.6, 3.6);
    ctx.translate(-100, -118);
    ctx.fillStyle = 'rgba(242,167,160,.6)';
    ctx.beginPath(); ctx.ellipse(64, 128, 11, 7, 0, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(136, 128, 11, 7, 0, 0, 7); ctx.fill();
    const [eyes, mouth] = MOODS[mood] || MOODS.idle;
    FACE.eyes[blink && (eyes === 'open' || eyes === 'think') ? 'blink' : eyes](ctx);
    FACE.mouth[mouth](ctx);
  }

  function drawTV(c, info) {
    const ctx = c.getContext('2d'), W = c.width, H = c.height;
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#14213d'); g.addColorStop(1, '#0b1020');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#e8495f';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(W / 2 - 46, 48, 92, 64, 16);
    else ctx.rect(W / 2 - 46, 48, 92, 64);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(W / 2 - 12, 64); ctx.lineTo(W / 2 + 18, 80); ctx.lineTo(W / 2 - 12, 96); ctx.fill();
    ctx.textAlign = 'center';
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText('BADUK TV', W / 2, 168);
    ctx.font = '28px system-ui, sans-serif';
    ctx.fillStyle = '#9fb3d9';
    ctx.fillText(info || '오늘의 대국 생중계', W / 2, 214);
  }

  function drawSlats(c) {
    const ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.fillStyle = '#16131a'; ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 16; i++) {
      const x = (i / 16) * W;
      const g = ctx.createLinearGradient(x, 0, x + W / 16, 0);
      g.addColorStop(0, '#2a2530'); g.addColorStop(0.5, '#3a3442'); g.addColorStop(1, '#1b1820');
      ctx.fillStyle = g; ctx.fillRect(x + 2, 0, W / 16 - 4, H);
    }
  }

  function drawShadow(c) {
    const ctx = c.getContext('2d'), W = c.width;
    const g = ctx.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2);
    g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.55, 'rgba(0,0,0,.6)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, W);
  }

  // ───────────── 장면 배치 상수 (단위: m) ─────────────
  const TABLE_Y = 0.743; // 테이블 윗면
  const B = 0.25; // 바둑판 반 너비
  const TOP = TABLE_Y + 0.07; // 바둑판 윗면
  const CHAR_Z = -0.98;
  const DEFAULT_CAM = { yaw: 0, pitch: 0.6, dist: 1.38 };
  const TARGET = [0, 0.84, -0.2];

  function supported() {
    try {
      const c = document.createElement('canvas');
      return !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
    } catch {
      return false;
    }
  }

  function create(container, opts = {}) {
    const cv = document.createElement('canvas');
    cv.className = 'scene3d-canvas';
    container.appendChild(cv);
    const gl = cv.getContext('webgl', { antialias: true, alpha: false }) || cv.getContext('experimental-webgl');
    if (!gl) throw new Error('WebGL을 사용할 수 없습니다.');

    const bubble = document.createElement('div');
    bubble.className = 'bubble3d';
    bubble.hidden = true;
    container.appendChild(bubble);

    // 셰이더 프로그램
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const U = {};
    for (const name of ['uModel', 'uViewProj', 'uNormalMat', 'uColor', 'uEmissive', 'uSpec', 'uShin', 'uAlpha', 'uTex', 'uUseTex',
      'uUnlit', 'uTexAlphaOnly', 'uCamPos', 'uAmbient', 'uDirDir', 'uDirColor', 'uPLPos[0]', 'uPLColor[0]', 'uPLRange[0]',
      'uFogColor', 'uFogNear', 'uFogFar']) {
      U[name.replace('[0]', '')] = gl.getUniformLocation(prog, name);
    }
    const A = { p: gl.getAttribLocation(prog, 'aPos'), n: gl.getAttribLocation(prog, 'aNor'), uv: gl.getAttribLocation(prog, 'aUv') };
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    const uintIdx = gl.getExtension('OES_element_index_uint');

    function mesh(geo) {
      const buf = (data, T) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, new T(data), gl.STATIC_DRAW);
        return b;
      };
      const ib = gl.createBuffer();
      const big = geo.p.length / 3 > 65535 && uintIdx;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, big ? new Uint32Array(geo.idx) : new Uint16Array(geo.idx), gl.STATIC_DRAW);
      return { p: buf(geo.p, Float32Array), n: buf(geo.n, Float32Array), uv: buf(geo.uv, Float32Array), ib, count: geo.idx.length, type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
    }
    function texture(c, { repeat = false, mip = true } = {}) {
      const t = gl.createTexture();
      updateTexture(t, c, mip);
      const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return t;
    }
    function updateTexture(t, c, mip = true) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      if (mip) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }

    // 메시
    const M = {
      sphere: mesh(sphereGeo()),
      stone: mesh(sphereGeo(28, 14)),
      box: mesh(boxGeo(1, 1, 1)),
      cyl: mesh(cylinderGeo(1, 1, 1)),
      plane: mesh(planeGeo(1, 1)),
      floor: mesh(planeGeo(14, 14)),
      wall: mesh(planeGeo(10, 4, 6, 1)),
      glass: mesh(cylinderGeo(0.055, 0.006, 0.05)),
      bowl: mesh(cylinderGeo(0.072, 0.056, 0.07)),
      shade: mesh(cylinderGeo(0.05, 0.11, 0.08, 36, false)),
    };

    // 텍스처
    const boardCanvas = canvas(2048, 2048);
    let boardTex = null;
    const faceCanvas = canvas(1024, 512);
    drawFace(faceCanvas, 'idle', false);
    const faceTex = texture(faceCanvas, { mip: false });
    const tvCanvas = canvas(512, 256);
    drawTV(tvCanvas);
    const tvTex = texture(tvCanvas);
    const slatCanvas = canvas(512, 512);
    drawSlats(slatCanvas);
    const slatTex = texture(slatCanvas, { repeat: true });
    const shadowCanvas = canvas(128, 128);
    drawShadow(shadowCanvas);
    const shadowTex = texture(shadowCanvas);

    // 재질
    const mat = (color, o = {}) => ({ color, emissive: o.emissive || [0, 0, 0], spec: o.spec ?? 0.2, shin: o.shin ?? 24, alpha: o.alpha ?? 1, tex: o.tex || null, unlit: !!o.unlit, alphaOnly: !!o.alphaOnly });
    const MAT = {
      floor: mat([0.07, 0.065, 0.075], { spec: 0.35, shin: 30 }),
      wall: mat([0.9, 0.9, 0.95], { tex: slatTex, spec: 0.05 }),
      table: mat([0.15, 0.14, 0.16], { spec: 0.9, shin: 70 }),
      gold: mat([0.75, 0.55, 0.22], { spec: 1.2, shin: 50 }),
      boardSide: mat([0.72, 0.5, 0.26], { spec: 0.25, shin: 20 }),
      board: mat([1, 1, 1], { spec: 0.18, shin: 18 }),
      black: mat([0.05, 0.05, 0.06], { spec: 1.0, shin: 90 }),
      white: mat([0.92, 0.9, 0.86], { spec: 0.55, shin: 60 }),
      body: mat([0.95, 0.93, 0.89], { spec: 0.5, shin: 45, tex: faceTex }),
      hat: mat([0.06, 0.06, 0.07], { spec: 1.0, shin: 80 }),
      chair: mat([0.32, 0.07, 0.11], { spec: 0.25, shin: 12 }),
      bowl: mat([0.45, 0.27, 0.13], { spec: 0.6, shin: 40 }),
      candle: mat([0.95, 0.9, 0.8], { spec: 0.2 }),
      flame: mat([1, 0.75, 0.35], { unlit: true }),
      glassPink: mat([1.0, 0.25, 0.55], { unlit: true }),
      glassTeal: mat([0.2, 0.95, 0.85], { unlit: true }),
      stem: mat([0.8, 0.8, 0.85], { spec: 1, shin: 80 }),
      tvFrame: mat([0.05, 0.05, 0.06], { spec: 0.5 }),
      tv: mat([1, 1, 1], { unlit: true, tex: tvTex }),
      lamp: mat([1.0, 0.82, 0.55], { unlit: true }),
      dark: mat([0.1, 0.09, 0.11], { spec: 0.4, shin: 30 }),
      shadow: mat([0, 0, 0], { unlit: true, tex: shadowTex, alphaOnly: true, alpha: 0.55 }),
      bottleG: mat([0.12, 0.35, 0.18], { spec: 1.2, shin: 90 }),
      bottleR: mat([0.5, 0.12, 0.1], { spec: 1.2, shin: 90 }),
      bottleW: mat([0.85, 0.85, 0.8], { spec: 1.2, shin: 90 }),
      marker: mat([0.95, 0.35, 0.45], { unlit: true }),
    };

    // ── 고정된 배경 물체 ──
    const statics = [];
    const add = (m, model, material) => statics.push({ m, model, mat: material });
    add(M.floor, ts(0, 0, 0, 1, 1, 1), MAT.floor);
    add(M.wall, trs(0, 2, -2.7, Math.PI / 2, 0, 0, 1, 1, 1), MAT.wall);
    // TV
    add(M.box, ts(-1.25, 1.62, -2.66, 1.0, 0.62, 0.05), MAT.tvFrame);
    add(M.plane, trs(-1.25, 1.62, -2.63, Math.PI / 2, 0, 0, 0.92, 1, 0.54), MAT.tv);
    // 선반과 병
    add(M.box, ts(1.3, 1.05, -2.5, 1.2, 0.05, 0.3), MAT.dark);
    add(M.box, ts(1.3, 0.52, -2.5, 1.2, 1.04, 0.3), MAT.dark);
    [[1.0, MAT.bottleG, 0.3], [1.15, MAT.bottleR, 0.24], [1.32, MAT.bottleW, 0.34], [1.55, MAT.bottleG, 0.28]].forEach(([x, m, h]) => {
      add(M.cyl, ts(x, 1.075 + h / 2, -2.45, 0.04, h, 0.04), m);
      add(M.cyl, ts(x, 1.075 + h + 0.04, -2.45, 0.014, 0.08, 0.014), m);
    });
    // 주변의 다른 바 테이블과 조명
    [[-2.1, -1.3], [2.2, -1.0], [-2.6, 1.1], [2.7, 1.3]].forEach(([x, z]) => {
      add(M.cyl, ts(x, 0.36, z, 0.08, 0.72, 0.08), MAT.dark);
      add(M.cyl, ts(x, 0.73, z, 0.55, 0.03, 0.55), MAT.table);
      add(M.sphere, ts(x, 0.78, z, 0.07, 0.05, 0.07), MAT.lamp);
    });
    // 우리 테이블: 받침, 금색 테두리, 검은 상판
    add(M.cyl, ts(0, 0.36, 0, 0.13, 0.72, 0.13), MAT.dark);
    add(M.cyl, ts(0, 0.02, 0, 0.45, 0.04, 0.45), MAT.dark);
    add(M.cyl, ts(0, TABLE_Y - 0.021, 0, 0.82, 0.036, 0.82), MAT.gold);
    add(M.cyl, ts(0, TABLE_Y - 0.002, 0, 0.81, 0.006, 0.81), MAT.table);
    // 바둑판 몸통과 다리
    add(M.box, ts(0, TABLE_Y + 0.035, 0, B * 2, 0.07, B * 2), MAT.boardSide);
    // 바둑통 (내 쪽: 흑, 캐릭터 쪽: 백)
    for (const [x, z] of [[0.46, 0.3], [-0.46, -0.36]]) {
      add(M.bowl, ts(x, TABLE_Y + 0.035, z, 1, 1, 1), MAT.bowl);
      add(M.sphere, ts(x, TABLE_Y + 0.07, z, 0.074, 0.022, 0.074), MAT.bowl);
    }
    // 네온 칵테일 잔 (왼쪽 분홍, 오른쪽 청록)
    for (const [x, z, m] of [[-0.62, 0.36, MAT.glassPink], [0.66, 0.06, MAT.glassTeal]]) {
      add(M.cyl, ts(x, TABLE_Y + 0.004, z, 0.035, 0.008, 0.035), MAT.stem);
      add(M.cyl, ts(x, TABLE_Y + 0.045, z, 0.005, 0.08, 0.005), MAT.stem);
      add(M.glass, ts(x, TABLE_Y + 0.11, z, 1, 1, 1), m);
    }
    // 촛불
    add(M.cyl, ts(-0.56, TABLE_Y + 0.006, -0.08, 0.045, 0.012, 0.045), MAT.gold);
    add(M.cyl, ts(-0.56, TABLE_Y + 0.05, -0.08, 0.024, 0.08, 0.024), MAT.candle);
    // 의자 (캐릭터 뒤)
    add(M.box, ts(0, 1.02, CHAR_Z - 0.3, 0.62, 0.72, 0.08), MAT.chair);
    add(M.box, ts(0, 0.62, CHAR_Z - 0.08, 0.6, 0.08, 0.5), MAT.chair);
    // 테이블 위 물체 그림자
    const tableShadows = [[0.46, 0.3, 0.1], [-0.46, -0.36, 0.1], [-0.62, 0.36, 0.05], [0.66, 0.06, 0.05], [-0.56, -0.08, 0.05], [0, 0, 0.33]];

    // 조명: 머리 위 램프, 분홍 네온, 청록 네온, 촛불, TV
    const lights = {
      pos: new Float32Array([0, 1.95, 0.05, -0.62, 0.95, 0.42, 0.66, 0.95, 0.1, -0.56, 0.86, -0.08, -1.25, 1.6, -2.2]),
      col: new Float32Array([1.7, 1.45, 1.1, 1.6, 0.25, 0.75, 0.2, 1.4, 1.2, 0.9, 0.55, 0.22, 0.35, 0.55, 1.1]),
      range: new Float32Array([3.0, 1.35, 1.35, 0.75, 2.6]),
    };

    // ── 상태 ──
    let size = 19;
    let board = [];
    let lastMove = null;
    let moveCount = 0;
    let dropStart = 0;
    let dropIndex = -1;
    let hover = null;
    let mood = 'idle';
    let moodSince = 0;
    let blinkUntil = 0;
    let nextBlink = 2000;
    let faceKey = '';
    let active = false;
    let raf = 0;
    let lastNow = 0;
    const cam = { ...DEFAULT_CAM };
    const camGoal = { ...DEFAULT_CAM };
    let bubbleUntil = 0;
    let viewProj = null;
    let eye = [0, 0, 0];
    let W = 0, H = 0;

    function layout() {
      const { mf, cf } = boardLayout(size);
      return { o: -B + mf * 2 * B, c: cf * 2 * B };
    }

    // ── 입력: 드래그=회전, 휠/핀치=확대, 클릭=착수 ──
    const pointers = new Map();
    let dragMoved = false;
    let pinchDist = 0;
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      dragMoved = false;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    cv.addEventListener('pointermove', (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) {
        if (e.pointerType === 'mouse') setHover(pick(e));
        return;
      }
      if (pointers.size === 2) {
        p.x = e.clientX; p.y = e.clientY;
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist) camGoal.dist = clamp(camGoal.dist * (pinchDist / d), 0.75, 2.6);
        pinchDist = d;
        dragMoved = true;
        return;
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 6) dragMoved = true;
      if (dragMoved) {
        camGoal.yaw = clamp(camGoal.yaw - dx * 0.006, -2.6, 2.6);
        camGoal.pitch = clamp(camGoal.pitch + dy * 0.005, 0.12, 1.35);
        setHover(null);
      }
    });
    const up = (e) => {
      const p = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (p && !dragMoved && pointers.size === 0) {
        const g = pick(e);
        if (g && opts.onPick) opts.onPick(g.x, g.y);
      }
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', (e) => pointers.delete(e.pointerId));
    cv.addEventListener('pointerleave', () => setHover(null));
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      camGoal.dist = clamp(camGoal.dist * Math.exp(e.deltaY * 0.001), 0.75, 2.6);
    }, { passive: false });

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function setHover(g) {
      if (g && opts.canHover && !opts.canHover(g.x, g.y)) g = null;
      hover = g;
    }

    // 화면 좌표 → 바둑판 위의 교차점
    function pick(e) {
      if (!viewProj) return null;
      const r = cv.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
      const ny = 1 - ((e.clientY - r.top) / r.height) * 2;
      const f = norm(sub(TARGET, eye));
      const rt = norm(cross(f, [0, 1, 0]));
      const u = cross(rt, f);
      const th = Math.tan(FOV / 2);
      const aspect = r.width / r.height;
      const dir = norm([
        f[0] + rt[0] * nx * th * aspect + u[0] * ny * th,
        f[1] + rt[1] * nx * th * aspect + u[1] * ny * th,
        f[2] + rt[2] * nx * th * aspect + u[2] * ny * th,
      ]);
      if (dir[1] >= -1e-4) return null;
      const t = (TOP - eye[1]) / dir[1];
      const X = eye[0] + dir[0] * t, Z = eye[2] + dir[2] * t;
      const { o, c } = layout();
      const gx = Math.round((X - o) / c), gy = Math.round((Z - o) / c);
      if (gx < 0 || gy < 0 || gx >= size || gy >= size) return null;
      // 교차점에서 너무 멀면 무시
      if (Math.hypot(X - (o + gx * c), Z - (o + gy * c)) > c * 0.55) return null;
      return { x: gx, y: gy };
    }
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };

    // ── 그리기 ──
    let curTex = null;
    function draw(m, model, mt) {
      gl.uniformMatrix4fv(U.uModel, false, model);
      gl.uniformMatrix3fv(U.uNormalMat, false, normalMatrix(model));
      gl.uniform3fv(U.uColor, mt.color);
      gl.uniform3fv(U.uEmissive, mt.emissive);
      gl.uniform1f(U.uSpec, mt.spec);
      gl.uniform1f(U.uShin, mt.shin);
      gl.uniform1f(U.uAlpha, mt.alpha);
      gl.uniform1f(U.uUnlit, mt.unlit ? 1 : 0);
      gl.uniform1f(U.uTexAlphaOnly, mt.alphaOnly ? 1 : 0);
      if (mt.tex) {
        if (curTex !== mt.tex) { gl.bindTexture(gl.TEXTURE_2D, mt.tex); curTex = mt.tex; }
        gl.uniform1f(U.uUseTex, 1);
      } else gl.uniform1f(U.uUseTex, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.p); gl.vertexAttribPointer(A.p, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.n); gl.vertexAttribPointer(A.n, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.uv); gl.vertexAttribPointer(A.uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ib);
      gl.drawElements(gl.TRIANGLES, m.count, m.type, 0);
    }

    const FOV = 0.82;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(container.clientWidth * dpr));
      const h = Math.max(1, Math.round(container.clientHeight * dpr));
      if (w !== cv.width || h !== cv.height) { cv.width = w; cv.height = h; }
      W = w; H = h;
    }

    function frame(now) {
      if (!active) return;
      raf = requestAnimationFrame(frame);
      const t = now / 1000;
      resize();

      // 카메라: 목표값으로 부드럽게 이동. 세로 화면이면 조금 뒤로
      const dt = Math.min(0.1, (now - (lastNow || now)) / 1000);
      lastNow = now;
      const ease = 1 - Math.exp(-dt * 9); // 프레임 속도와 상관없이 같은 속도로 따라감
      for (const k of ['yaw', 'pitch', 'dist']) cam[k] += (camGoal[k] - cam[k]) * ease;
      const aspect = W / H;
      const fit = aspect < 1 ? Math.min(1.4, 0.9 / aspect) : 1;
      const d = cam.dist * fit;
      eye = [
        TARGET[0] + Math.sin(cam.yaw) * Math.cos(cam.pitch) * d,
        TARGET[1] + Math.sin(cam.pitch) * d,
        TARGET[2] + Math.cos(cam.yaw) * Math.cos(cam.pitch) * d,
      ];
      viewProj = mul(perspective(FOV, aspect, 0.05, 30), lookAt(eye, TARGET, [0, 1, 0]));

      // 촛불 깜빡임
      lights.col[9] = 0.9 + Math.sin(t * 13) * 0.08 + Math.sin(t * 7.3) * 0.06;

      // 눈 깜빡임
      const ms = now;
      if (ms > nextBlink) { blinkUntil = ms + 140; nextBlink = ms + 2500 + Math.random() * 3000; }
      const key = mood + (ms < blinkUntil ? ':b' : '');
      if (key !== faceKey) {
        faceKey = key;
        drawFace(faceCanvas, mood, ms < blinkUntil);
        updateTexture(faceTex, faceCanvas, false);
      }

      gl.viewport(0, 0, W, H);
      gl.clearColor(0.03, 0.026, 0.032, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.enableVertexAttribArray(A.p); gl.enableVertexAttribArray(A.n); gl.enableVertexAttribArray(A.uv);
      gl.uniformMatrix4fv(U.uViewProj, false, viewProj);
      gl.uniform3fv(U.uCamPos, eye);
      gl.uniform3fv(U.uAmbient, [0.1, 0.09, 0.11]);
      gl.uniform3fv(U.uDirDir, [-0.25, -1, -0.45]);
      gl.uniform3fv(U.uDirColor, [0.32, 0.3, 0.36]);
      gl.uniform3fv(U.uPLPos, lights.pos);
      gl.uniform3fv(U.uPLColor, lights.col);
      gl.uniform1fv(U.uPLRange, lights.range);
      gl.uniform3fv(U.uFogColor, [0.03, 0.026, 0.032]);
      gl.uniform1f(U.uFogNear, 2.6);
      gl.uniform1f(U.uFogFar, 6.5);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(U.uTex, 0);
      curTex = null;

      // 1) 불투명한 물체
      for (const s of statics) draw(s.m, s.model, s.mat);
      if (boardTex) draw(M.plane, ts(0, TOP + 0.0012, 0, B * 2, 1, B * 2), MAT.board);
      // 촛불 불꽃
      draw(M.sphere, ts(-0.56, TABLE_Y + 0.115 + Math.sin(t * 9) * 0.002, -0.08, 0.011, 0.024, 0.011), MAT.flame);

      const { o, c } = layout();
      const r = c * 0.47;
      const ry = r * 0.42;
      const shadows = [];
      for (let i = 0; i < board.length; i++) {
        const col = board[i];
        if (!col) continue;
        const x = o + (i % size) * c, z = o + Math.floor(i / size) * c;
        let y = TOP + ry * 0.92;
        if (i === dropIndex) {
          const k = Math.min(1, (ms - dropStart) / 220);
          y += (1 - k) * (1 - k) * 0.09;
        }
        draw(M.stone, ts(x, y, z, r, ry, r), col === 1 ? MAT.black : MAT.white);
        shadows.push([x + r * 0.12, z + r * 0.18, r * 1.25]);
      }
      if (lastMove && !lastMove.pass) {
        const x = o + lastMove.x * c, z = o + lastMove.y * c;
        const mk = lastMove.color === 1 ? mat([0.95, 0.92, 0.86], { unlit: true }) : mat([0.15, 0.13, 0.12], { unlit: true });
        draw(M.cyl, ts(x, TOP + ry * 1.84, z, r * 0.22, 0.0015, r * 0.22), mk);
      }

      // 캐릭터: 기분에 따라 움직임
      const since = (ms - moodSince) / 1000;
      let bob = Math.sin(t * 2.1) * 0.006;
      let tilt = 0, lean = 0, armL = 0, armR = 0, squash = 1;
      if (mood === 'think') { tilt = 0.13; armR = 0.11; }
      if (mood === 'happy') { bob = Math.abs(Math.sin(t * 9)) * 0.03; armL = armR = 0.06 + Math.abs(Math.sin(t * 9)) * 0.05; }
      if (mood === 'surprised') { bob = since < 0.25 ? Math.sin(since / 0.25 * Math.PI) * 0.05 : 0; squash = 1.04; }
      if (mood === 'sad') { bob = -0.03; lean = 0.18; }
      const by = 0.93 + bob;
      const body = trs(0, by, CHAR_Z, lean, 0, tilt, 0.27, 0.25 * squash, 0.25);
      draw(M.sphere, body, MAT.body);
      // 모자: 몸의 회전을 따라간다
      const hat = mul(trs(0, by, CHAR_Z, lean, 0, tilt, 1, 1, 1), trs(0.02, 0.235 * squash, -0.02, -0.12, 0, 0.14, 0.17, 0.062, 0.17));
      draw(M.sphere, hat, MAT.hat);
      draw(M.sphere, trs(-0.25, TABLE_Y + 0.03 + armL, CHAR_Z + 0.26, 0, 0.25, 0, 0.075, 0.05, 0.095), MAT.white);
      draw(M.sphere, trs(0.25, TABLE_Y + 0.03 + armR, CHAR_Z + 0.26 + armR * 0.4, 0, -0.25, 0, 0.075, 0.05, 0.095), MAT.white);

      // 2) 반투명: 그림자, 미리보기 돌
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const [x, z, s] of shadows) draw(M.plane, ts(x, TOP + 0.0025, z, s * 2, 1, s * 2), MAT.shadow);
      for (const [x, z, s] of tableShadows) draw(M.plane, ts(x + s * 0.1, TABLE_Y + 0.0025, z + s * 0.15, s * 2.3, 1, s * 2.3), MAT.shadow);
      if (hover && opts.ghostColor) {
        const gc = opts.ghostColor();
        if (gc) {
          const gm = gc === 1 ? { ...MAT.black, alpha: 0.5 } : { ...MAT.white, alpha: 0.6 };
          draw(M.stone, ts(o + hover.x * c, TOP + ry * 0.92, o + hover.y * c, r, ry, r), gm);
        }
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);

      // 말풍선 위치: 캐릭터 머리 위를 화면 좌표로
      if (!bubble.hidden) {
        if (ms > bubbleUntil) bubble.hidden = true;
        else {
          const v = [0.16, by + 0.33, CHAR_Z, 1];
          const cx = viewProj[0] * v[0] + viewProj[4] * v[1] + viewProj[8] * v[2] + viewProj[12];
          const cy = viewProj[1] * v[0] + viewProj[5] * v[1] + viewProj[9] * v[2] + viewProj[13];
          const cw = viewProj[3] * v[0] + viewProj[7] * v[1] + viewProj[11] * v[2] + viewProj[15];
          const sx = ((cx / cw + 1) / 2) * container.clientWidth;
          const sy = ((1 - cy / cw) / 2) * container.clientHeight;
          bubble.style.left = `${Math.max(8, Math.min(container.clientWidth - 8, sx))}px`;
          bubble.style.top = `${Math.max(48, sy)}px`;
        }
      }
    }

    return {
      update(s) {
        if (!boardTex || s.size !== size) {
          size = s.size;
          drawBoardTexture(boardCanvas, size);
          if (boardTex) updateTexture(boardTex, boardCanvas);
          else boardTex = texture(boardCanvas);
          MAT.board.tex = boardTex;
        }
        if (s.moveCount !== moveCount && s.lastMove && !s.lastMove.pass) {
          dropIndex = s.lastMove.y * size + s.lastMove.x;
          dropStart = performance.now();
        }
        board = s.board;
        lastMove = s.lastMove;
        moveCount = s.moveCount;
        if (s.tvText !== undefined) {
          drawTV(tvCanvas, s.tvText);
          updateTexture(tvTex, tvCanvas);
        }
        if (hover && opts.canHover && !opts.canHover(hover.x, hover.y)) hover = null;
      },
      setMood(m) {
        if (m !== mood) { mood = m; moodSince = performance.now(); }
      },
      say(text, ms = 2600) {
        bubble.textContent = text;
        bubble.hidden = false;
        bubble.style.animation = 'none';
        void bubble.offsetWidth;
        bubble.style.animation = '';
        bubbleUntil = performance.now() + ms;
      },
      setActive(on) {
        if (on === active) return;
        active = on;
        if (on) { lastNow = 0; raf = requestAnimationFrame(frame); }
        else cancelAnimationFrame(raf);
      },
      resetView() { Object.assign(camGoal, DEFAULT_CAM); },
    };
  }

  window.Scene3D = { supported, create };
})();
