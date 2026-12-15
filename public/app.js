// My Todo 화면 동작 (프론트엔드)
// 할 일 내용은 textContent로만 화면에 넣어서, 할 일에 HTML 코드를 적어도 실행되지 않게 합니다.

const $ = (id) => document.getElementById(id);
const form = $('add-form');
const titleInput = $('title');
const dueInput = $('due');
const listEl = $('list');
const emptyEl = $('empty');
const msgEl = $('msg');
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

let todos = [];
let shownDay = '';
let msgTimer;

function pad(n) {
  return String(n).padStart(2, '0');
}

// 이 기기의 시간대 기준 오늘 날짜 (YYYY-MM-DD)
function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function renderToday() {
  const d = new Date();
  $('today').textContent = `오늘 ${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
  shownDay = todayString();
}

function showMessage(text) {
  msgEl.textContent = text;
  clearTimeout(msgTimer);
  if (text) msgTimer = setTimeout(() => (msgEl.textContent = ''), 4000);
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch {
    throw new Error('서버(노트북 백엔드)에 연결할 수 없어요. 백엔드가 켜져 있는지 확인하세요.');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청을 처리하지 못했어요.');
  return data;
}

function makeItem(todo, today) {
  const li = document.createElement('li');
  li.className = todo.done ? 'item done' : 'item';

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.id = `todo-${todo.id}`;
  check.checked = todo.done;
  check.addEventListener('change', () => toggle(todo, check));

  const title = document.createElement('label');
  title.className = 'title';
  title.htmlFor = check.id;
  title.textContent = todo.title;

  li.append(check, title);

  if (todo.dueDate) {
    const due = document.createElement('span');
    due.className = 'due';
    if (!todo.done && todo.dueDate === today) {
      due.classList.add('is-today');
      due.textContent = '오늘 마감';
    } else if (!todo.done && todo.dueDate < today) {
      due.classList.add('is-over');
      due.textContent = `마감 지남 ${todo.dueDate}`;
    } else {
      due.textContent = `마감 ${todo.dueDate}`;
    }
    li.append(due);
  }

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'del';
  del.textContent = '✕';
  del.setAttribute('aria-label', `${todo.title} 삭제`);
  del.addEventListener('click', () => remove(todo, del));
  li.append(del);

  return li;
}

function render() {
  const today = todayString();
  listEl.replaceChildren(...todos.map((t) => makeItem(t, today)));
  emptyEl.hidden = todos.length > 0;
}

async function load() {
  try {
    todos = await api('/api/todos');
    render();
  } catch (err) {
    showMessage(err.message);
  }
}

async function toggle(todo, check) {
  check.disabled = true;
  try {
    await api(`/api/todos/${todo.id}`, { method: 'PATCH', body: JSON.stringify({ done: check.checked }) });
    await load();
  } catch (err) {
    check.checked = !check.checked;
    check.disabled = false;
    showMessage(err.message);
  }
}

async function remove(todo, button) {
  button.disabled = true;
  try {
    await api(`/api/todos/${todo.id}`, { method: 'DELETE' });
    await load();
  } catch (err) {
    button.disabled = false;
    showMessage(err.message);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = titleInput.value.trim();
  if (!title) {
    showMessage('할 일을 적어 주세요.');
    titleInput.focus();
    return;
  }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/todos', { method: 'POST', body: JSON.stringify({ title, dueDate: dueInput.value || null }) });
    titleInput.value = '';
    dueInput.value = '';
    showMessage('');
    await load();
  } catch (err) {
    showMessage(err.message);
  } finally {
    button.disabled = false;
    titleInput.focus();
  }
});

// 자정이 지나면 "오늘" 표시와 마감 배지를 새 날짜로 바꿉니다.
setInterval(() => {
  if (todayString() !== shownDay) {
    renderToday();
    render();
  }
}, 60 * 1000);

renderToday();
load();

// PWA: 서비스 워커를 등록하면 "앱 설치(홈 화면에 추가)"를 할 수 있습니다.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
