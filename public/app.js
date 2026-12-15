// 할일접속 화면 동작 (프론트엔드)
// 화면은 백엔드(/api/...)에만 요청합니다. DB 주소나 접속 키는 화면 코드에 전혀 없습니다.

import { writeText } from './handwriting.js';
import { celebrate } from './confetti.js';

const $ = (id) => document.getElementById(id);
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

let config = { auth: false, storeLabel: '' };
let todos = [];
let animateId = null; // 방금 추가해서 손글씨로 써 나갈 할 일
let loadGen = 0; // 계정이 바뀌면 늘어남: 늦게 도착한 이전 계정의 응답은 버린다
let shownDay = '';
let msgTimer;

// ---------- 공용 ----------
const pad = (n) => String(n).padStart(2, '0');
function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function renderToday() {
  const d = new Date();
  $('today').textContent = `오늘 ${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
  shownDay = todayString();
}

function showMessage(text, ok = false) {
  const el = $('msg');
  el.textContent = text;
  el.classList.toggle('ok', ok);
  clearTimeout(msgTimer);
  if (text) msgTimer = setTimeout(() => (el.textContent = ''), 5000);
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch {
    throw new ApiError(0, '서버(노트북 백엔드)에 연결할 수 없어요. 백엔드가 켜져 있는지 확인하세요.');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || '요청을 처리하지 못했어요.');
  return data;
}

// 로그인이 풀리면 로그인 화면으로
function handleError(err) {
  if (err.status === 401 && config.auth) showAuth();
  showMessage(err.message);
}

// ---------- 할 일 목록 ----------
// 마감 배지: 날짜(+시각)를 보고 '오늘 마감 / 1시간 이내(깜박임) / 마감 지남'을 정한다
function dueAt(todo) {
  // 시각이 없으면 그날 끝(23:59)까지를 마감으로 본다
  const [y, m, d] = todo.dueDate.split('-').map(Number);
  const [hh, mm] = (todo.dueTime || '23:59').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, todo.dueTime ? 0 : 59);
}

function paintDue(due, todo) {
  const today = todayString();
  const time = todo.dueTime ? ` ${todo.dueTime}` : '';
  due.classList.remove('is-today', 'is-over', 'is-soon');
  if (todo.done) {
    due.textContent = `마감 ${todo.dueDate}${time}`;
    return;
  }
  const left = dueAt(todo) - Date.now();
  if (left < 0) {
    due.classList.add('is-over');
    due.textContent = `마감 지남 ${todo.dueDate}${time}`;
  } else if (todo.dueTime && left <= 60 * 60 * 1000) {
    due.classList.add('is-soon');
    due.textContent = `${Math.max(1, Math.ceil(left / 60000))}분 남음 ·${time}`;
  } else if (todo.dueDate === today) {
    due.classList.add('is-today');
    due.textContent = `오늘${time} 마감`;
  } else {
    due.textContent = `마감 ${todo.dueDate}${time}`;
  }
}

function makeItem(todo) {
  const li = document.createElement('li');
  li.className = todo.done ? 'item done' : 'item';

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.id = `todo-${todo.id}`;
  check.checked = todo.done;
  check.addEventListener('change', () => toggle(todo, check));

  // 할 일 글자는 캔버스에 손글씨로 그리고, 화면 읽기 프로그램용 글자는 따로 둔다
  const label = document.createElement('label');
  label.className = 'title';
  label.htmlFor = check.id;
  const canvas = document.createElement('canvas');
  canvas.className = 'ink';
  canvas.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'sr-only';
  text.textContent = todo.title;
  label.append(canvas, text);
  li.append(check, label);

  if (todo.dueDate) {
    const due = document.createElement('span');
    due.className = 'due';
    li._due = due;
    li._todo = todo;
    li.append(due);
    paintDue(due, todo);
  }

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'del';
  del.textContent = '✕';
  del.setAttribute('aria-label', `${todo.title} 삭제`);
  del.addEventListener('click', () => remove(todo, del));
  li.append(del);

  li._draw = (animate) => writeText(canvas, todo.title, { seed: `todo-${todo.id}`, done: todo.done, animate });
  return li;
}

function render() {
  const items = todos.map((t) => makeItem(t));
  $('list').replaceChildren(...items);
  $('empty').hidden = todos.length > 0;
  // 목록이 화면에 붙은 뒤에 폭을 재서 그린다
  items.forEach((li, i) => li._draw(todos[i].id === animateId));
  animateId = null;
}

async function load() {
  const gen = loadGen;
  try {
    const list = await api('/api/todos');
    if (gen !== loadGen) return; // 그사이 로그아웃·계정 전환됨
    todos = list;
    render();
  } catch (err) {
    handleError(err);
  }
}

async function toggle(todo, check) {
  check.disabled = true;
  try {
    await api(`/api/todos/${todo.id}`, { method: 'PATCH', body: JSON.stringify({ done: check.checked }) });
    if (check.checked) celebrate();
    await load();
  } catch (err) {
    check.checked = !check.checked;
    check.disabled = false;
    handleError(err);
  }
}

async function remove(todo, button) {
  button.disabled = true;
  try {
    await api(`/api/todos/${todo.id}`, { method: 'DELETE' });
    await load();
  } catch (err) {
    button.disabled = false;
    handleError(err);
  }
}

$('add-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const titleInput = $('title');
  const dueInput = $('due');
  const timeInput = $('due-time');
  const title = titleInput.value.trim();
  if (!title) {
    showMessage('할 일을 적어 주세요.');
    titleInput.focus();
    return;
  }
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    const created = await api('/api/todos', {
      method: 'POST',
      // 시각만 넣고 날짜를 비우면 오늘로 본다
      body: JSON.stringify({
        title,
        dueDate: dueInput.value || (timeInput.value ? todayString() : null),
        dueTime: timeInput.value || null,
      }),
    });
    titleInput.value = '';
    dueInput.value = '';
    timeInput.value = '';
    showMessage('');
    animateId = created.id;
    await load();
  } catch (err) {
    handleError(err);
  } finally {
    button.disabled = false;
    titleInput.focus();
  }
});

// ---------- 로그인·회원가입 (Supabase 단계) ----------
// 화면에 남은 이전 사용자의 목록을 지운다 (메모리와 화면 모두)
function clearTodos() {
  loadGen++;
  todos = [];
  animateId = null;
  $('list').replaceChildren();
  $('empty').hidden = true;
}

function showAuth() {
  clearTodos();
  $('auth').hidden = false;
  $('todo').hidden = true;
  $('logout').hidden = true;
  $('withdraw').hidden = true;
  $('who').textContent = '';
}

async function showTodo() {
  clearTodos(); // 새 사용자의 목록을 받기 전까지는 빈 화면
  $('auth').hidden = true;
  $('todo').hidden = false;
  if (config.auth) {
    $('logout').hidden = false;
    $('withdraw').hidden = false;
    try {
      const me = await api('/api/me');
      $('who').textContent = `${me.name || ''} (${me.email})`;
    } catch (err) {
      return handleError(err);
    }
  }
  await load();
}

function switchTab(signup) {
  $('tab-login').setAttribute('aria-selected', String(!signup));
  $('tab-signup').setAttribute('aria-selected', String(signup));
  $('login-form').hidden = signup;
  $('signup-form').hidden = !signup;
  showMessage('');
}
$('tab-login').addEventListener('click', () => switchTab(false));
$('tab-signup').addEventListener('click', () => switchTab(true));

$('su-email-domain').addEventListener('change', (e) => {
  const custom = $('su-email-custom');
  custom.hidden = e.target.value !== '';
  custom.required = !custom.hidden;
  if (!custom.hidden) custom.focus();
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: $('login-email').value, password: $('login-password').value }),
    });
    $('login-password').value = '';
    await showTodo();
  } catch (err) {
    showMessage(err.message);
  }
});

$('signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  // 화면에서 먼저 검사해서 빨리 알려 준다. 최종 판단은 백엔드가 다시 한다.
  const password = $('su-password').value;
  if (password !== $('su-password2').value) return showMessage('비밀번호 확인이 맞지 않아요.');
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return showMessage('비밀번호는 영문과 숫자를 섞어 8자 이상으로 해 주세요.');
  }
  if (!$('su-consent').checked) return showMessage('개인정보 수집·이용에 동의해 주세요.');
  const domain = $('su-email-domain').value || $('su-email-custom').value.trim();
  try {
    const r = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        name: $('su-name').value,
        birthDate: $('su-birth').value,
        email: `${$('su-email-id').value.trim()}@${domain}`,
        password,
        consent: true,
      }),
    });
    e.target.reset();
    $('su-email-custom').hidden = true;
    if (r.needsEmailConfirm) {
      switchTab(false);
      showMessage('가입 완료! 받은 인증 메일의 링크를 누른 뒤 로그인해 주세요.', true);
    } else {
      showMessage('가입을 환영해요!', true);
      await showTodo();
    }
  } catch (err) {
    showMessage(err.message);
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
  todos = [];
  showAuth();
  showMessage('로그아웃했어요.', true);
});

$('withdraw').addEventListener('click', async () => {
  if (!window.confirm('정말 탈퇴할까요? 회원 정보와 할 일이 모두 지워지고 되돌릴 수 없어요.')) return;
  try {
    await api('/api/me', { method: 'DELETE' });
    todos = [];
    showAuth();
    showMessage('탈퇴했어요. 회원 정보와 할 일을 모두 지웠어요.', true);
  } catch (err) {
    handleError(err);
  }
});

// ---------- 시작 ----------
// 마감 배지는 30초마다 다시 계산한다 (손글씨는 다시 그리지 않음).
// 자정이 지나면 "오늘" 표시도 새 날짜로 바꿉니다.
setInterval(() => {
  if (todayString() !== shownDay) renderToday();
  document.querySelectorAll('#list li').forEach((li) => li._due && paintDue(li._due, li._todo));
}, 30 * 1000);

// 화면 폭이 바뀌면 손글씨 줄바꿈을 다시 맞춘다
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(render, 150);
});

// ---------- 접속 화면 (ATDT) — 심야접속의 접속 연출을 이어받음 ----------
// 시간표는 심야접속과 같다 (약 15초)
const LOG_DIAL = [
  [0, 'ATDT 01310334'],
  [300, 'DIALING ........'],
  [2200, 'CARRIER DETECTED'],
  [3100, 'HANDSHAKE  V.32bis'],
  [4800, 'TRAINING ............'],
  [8800, 'EQUALIZING ......'],
  [11700, 'PROTOCOL: LAP-M   COMPRESSION: V.42bis'],
  [14900, 'CONNECT 14400'],
  [15500, '할일접속 BBS에 오신 것을 환영합니다.\n회선은 느려도, 할 일은 끝냅니다.'],
];
// 광랜: 기다림 없이 바로
const LOG_FAST = [
  [0, 'LAN LINK UP  1000Mbps FULL-DUPLEX'],
  [250, 'CONNECT 1000000000'],
  [500, '할일접속 BBS에 오신 것을 환영합니다.'],
];
let bootTimers = [];
let entered = false;

function enterApp() {
  if (entered) return;
  entered = true;
  bootTimers.forEach(clearTimeout);
  sessionStorage.setItem('connected', '1');
  $('intro').hidden = true;
  $('main').hidden = false;
  start();
}

function dial(lines, endPause) {
  if (bootTimers.length) return;
  $('dialbtn').disabled = true;
  $('fastbtn').disabled = true;
  const log = $('bootlog');
  log.hidden = false;
  log.textContent = '';
  lines.forEach(([at, text], i) => {
    bootTimers.push(
      setTimeout(() => {
        const line = document.createElement('span');
        if (i === lines.length - 1 || text.startsWith('CONNECT')) line.className = 'brite';
        line.textContent = (log.textContent ? '\n' : '') + text;
        log.append(line);
      }, at),
    );
  });
  bootTimers.push(setTimeout(() => ($('skiphint').hidden = false), 600));
  bootTimers.push(setTimeout(enterApp, lines[lines.length - 1][0] + endPause));
  // 접속 중에 화면을 누르면 바로 들어간다
  setTimeout(() => $('intro').addEventListener('click', enterApp, { once: true }), 50);
}

$('dialbtn').addEventListener('click', () => dial(LOG_DIAL, 1500));
$('fastbtn').addEventListener('click', () => dial(LOG_FAST, 600));

async function start() {
  try {
    config = await api('/api/config');
  } catch (err) {
    showMessage(err.message);
    return;
  }
  $('store').textContent = `저장소: ${config.storeLabel}`;
  $('store').dataset.kind = config.store;
  if (!config.auth) return showTodo();
  try {
    await api('/api/me');
    await showTodo();
  } catch {
    showAuth();
  }
}

renderToday();
// 같은 창에서 이미 접속했으면(새로고침) 접속 화면을 건너뛴다
if (sessionStorage.getItem('connected')) enterApp();
else $('dialbtn').focus();

// PWA: 서비스 워커를 등록하면 "앱 설치(홈 화면에 추가)"를 할 수 있습니다.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
