// 손글씨 쓰기 효과 (PRD 5-2)
// 심야접속의 획순 엔진(stroke-engine.js)이 준 "획 목록"을 캔버스에 한 획씩 그립니다.

import { seeded, glyphStrokes, jitterPath } from './stroke-engine.js';

const S = 19; // 글자 한 칸 크기(px)
const LH = S * 1.8; // 줄 간격 (받침이 아래로 매달리므로 넉넉히)
const TOP = 5;
const SPEED = 0.32; // 펜 속도 (px/ms)
const GAP = 28; // 획과 획 사이 쉬는 시간 (ms)
const MAX_MS = 4500; // 긴 할 일도 이 시간 안에 다 쓴다

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function pathLength(p) {
  let L = 0;
  for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return L;
}

function drawPath(c, p, frac = 1) {
  if (p.length < 2) return;
  const lim = pathLength(p) * frac;
  c.beginPath();
  c.moveTo(p[0][0], p[0][1]);
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (acc + l > lim) {
      const t = l ? (lim - acc) / l : 0;
      c.lineTo(p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t);
      break;
    }
    c.lineTo(p[i][0], p[i][1]);
    acc += l;
  }
  c.stroke();
}

// 글자마다 차지하는 폭: 한글은 넓게, 영문·숫자는 좁게, 띄어쓰기는 더 좁게
function advance(ch) {
  if (ch === ' ') return S * 0.5;
  const code = ch.codePointAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return S * 1.12;
  if (code >= 0x3131 && code <= 0x318e) return S * 1.0;
  if (/[.,:;!'|]/.test(ch)) return S * 0.4;
  if (/[()\[\]]/.test(ch)) return S * 0.5;
  if (/[mwMW@%]/.test(ch)) return S * 0.95;
  return S * 0.7;
}

// 글자를 줄에 배치하고, 글자마다 "그릴 획" 또는 "대체 글자"를 만든다
function build(text, width, seed) {
  const rnd = seeded(String(seed));
  const items = [];
  const lineEnds = [];
  let line = 0;
  let x = 2;
  for (const ch of Array.from(text)) {
    const adv = advance(ch);
    if (x + adv > width - 2 && x > 2) {
      line++;
      x = 2;
      if (ch === ' ') continue;
    }
    const py = TOP + line * LH;
    // 영문·숫자는 칸이 좁으니 획을 가로로 줄여서 그린다
    const st = glyphStrokes(ch);
    const sx = adv < S ? adv / (S * 1.12) : 1;
    if (st) st.forEach((s) => items.push({ path: jitterPath(s.map(([a, b]) => [a * sx, b]), x, py, S, rnd) }));
    else if (ch.trim()) items.push({ ch, px: x, py });
    lineEnds[line] = x + adv;
    x += adv;
  }
  return { items, lineEnds, height: Math.ceil(TOP + (line + 1) * LH + 4) };
}

function setup(canvas, height) {
  const w = canvas.clientWidth || canvas.parentElement.clientWidth || 300;
  const r = window.devicePixelRatio || 1;
  canvas.style.height = `${height}px`;
  canvas.width = Math.round(w * r);
  canvas.height = Math.round(height * r);
  const c = canvas.getContext('2d');
  c.setTransform(r, 0, 0, r, 0, 0);
  c.clearRect(0, 0, w, height);
  return c;
}

function style(c, done) {
  const ink = done ? '#474747' : '#c5c5c5';
  c.strokeStyle = ink;
  c.fillStyle = ink;
  c.lineWidth = 2;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.font = `${Math.round(S * 1.05)}px "Segoe UI", "Malgun Gothic", sans-serif`;
  c.textBaseline = 'top';
}

function drawItem(c, it, frac = 1) {
  if (it.path) drawPath(c, it.path, frac);
  else if (frac >= 1) c.fillText(it.ch, it.px, it.py);
}

function strike(c, lineEnds) {
  c.save();
  c.strokeStyle = '#6c6c6c';
  c.lineWidth = 1.6;
  lineEnds.forEach((end, i) => {
    const y = TOP + i * LH + S * 0.55;
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(end, y);
    c.stroke();
  });
  c.restore();
}

/**
 * canvas에 text를 손글씨로 그린다.
 * animate가 true면 한 획씩 써 나가고, 다 쓰면 끝나는 Promise를 돌려준다.
 */
export function writeText(canvas, text, { seed = text, done = false, animate = false } = {}) {
  const width = canvas.clientWidth || canvas.parentElement.clientWidth || 300;
  const { items, lineEnds, height } = build(text, width, seed);
  const c = setup(canvas, height);
  style(c, done);

  if (!animate || reduceMotion()) {
    items.forEach((it) => drawItem(c, it));
    if (done) strike(c, lineEnds);
    return Promise.resolve();
  }

  // 획마다 걸리는 시간 = 길이 ÷ 펜 속도. 너무 길면 전체를 MAX_MS 안으로 줄인다.
  const durs = items.map((it) => (it.path ? pathLength(it.path) / SPEED : 60));
  const total = durs.reduce((a, b) => a + b + GAP, 0);
  const k = Math.min(1, MAX_MS / total);
  const plan = [];
  let t = 0;
  items.forEach((it, i) => {
    plan.push({ it, start: t, dur: Math.max(16, durs[i] * k) });
    t += durs[i] * k + GAP * k;
  });

  return new Promise((resolve) => {
    const t0 = performance.now();
    let drawn = 0; // 다 그린 획 수
    const frame = (now) => {
      if (!canvas.isConnected) return resolve();
      const el = now - t0;
      c.clearRect(0, 0, width, height);
      for (const p of plan) {
        if (el < p.start) break;
        drawItem(c, p.it, Math.min(1, (el - p.start) / p.dur));
      }
      drawn = plan.filter((p) => el >= p.start + p.dur).length;
      if (drawn < plan.length) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}
