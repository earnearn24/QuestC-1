// 완료 축하: 화면 전체에 콘페티(색종이)를 터뜨린다 (PRD 5-2, 긍정 강화)

const COLORS = ['#2f5bea', '#ff5c7a', '#ffc53d', '#2ec4b6', '#9b5de5', '#ff8a3d', '#4cc9f0', '#80ed99'];
const CHEERS = ['*** 완료! 해냈어요 ***', '>> 멋져요, 하나 끝!', '[OK] 오늘도 한 걸음', '*** 잘했어요! ***', '>> 최고예요! 다음 할 일로', 'CONNECT 100% 완료!'];
const DURATION = 4200;

let cheerTimer;

function cheer() {
  let el = document.getElementById('cheer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'cheer';
    el.className = 'cheer';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  el.textContent = CHEERS[Math.floor(Math.random() * CHEERS.length)];
  el.classList.remove('show');
  void el.offsetWidth; // 애니메이션을 처음부터 다시
  el.classList.add('show');
  clearTimeout(cheerTimer);
  cheerTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function particle(x, y, angle, speed) {
  const a = (angle * Math.PI) / 180;
  return {
    x,
    y,
    vx: Math.cos(a) * speed,
    vy: Math.sin(a) * speed,
    w: 6 + Math.random() * 7,
    h: 4 + Math.random() * 9,
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    rot: Math.random() * Math.PI * 2,
    vr: (Math.random() - 0.5) * 0.35,
    wob: Math.random() * Math.PI * 2,
    round: Math.random() < 0.25,
  };
}

export function celebrate() {
  cheer();
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const r = window.devicePixelRatio || 1;
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = W * r;
  canvas.height = H * r;
  const c = canvas.getContext('2d');
  c.scale(r, r);

  // 세 군데서 빵빠레: 왼쪽 아래, 오른쪽 아래(대각선 위로), 화면 위 가운데(사방으로)
  const ps = [];
  const big = Math.min(1.4, Math.max(0.8, W / 900));
  for (let i = 0; i < 130; i++) ps.push(particle(0, H, -50 - Math.random() * 30, (11 + Math.random() * 9) * big));
  for (let i = 0; i < 130; i++) ps.push(particle(W, H, -130 + Math.random() * 30, (11 + Math.random() * 9) * big));
  for (let i = 0; i < 110; i++) ps.push(particle(W / 2, H * 0.3, Math.random() * 360, 3 + Math.random() * 8));

  const t0 = performance.now();
  let last = t0;
  const frame = (now) => {
    const dt = Math.min(2, (now - last) / 16.7);
    last = now;
    const el = now - t0;
    c.clearRect(0, 0, W, H);
    c.globalAlpha = el > DURATION - 900 ? Math.max(0, (DURATION - el) / 900) : 1;
    for (const p of ps) {
      p.vy += 0.22 * dt; // 중력
      p.vx *= 0.985 ** dt; // 공기 저항
      p.vy *= 0.985 ** dt;
      p.wob += 0.12 * dt;
      p.x += (p.vx + Math.sin(p.wob) * 0.6) * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      c.save();
      c.translate(p.x, p.y);
      c.rotate(p.rot);
      c.scale(1, Math.cos(p.wob)); // 뒤집히며 반짝이는 느낌
      c.fillStyle = p.color;
      if (p.round) {
        c.beginPath();
        c.arc(0, 0, p.w / 2.4, 0, Math.PI * 2);
        c.fill();
      } else c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      c.restore();
    }
    if (el < DURATION) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
