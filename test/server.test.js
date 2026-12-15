// 백엔드 테스트. 실행: npm test
// 실제 DB 파일 대신 메모리 DB를 써서, 내 할 일 데이터는 건드리지 않습니다.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer, createSqliteStore } from '../server.js';

let server;
let base;

before(async () => {
  server = createServer({ key: crypto.randomBytes(32), store: createSqliteStore(':memory:') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('할 일을 추가하고, 완료 표시하고, 삭제할 수 있다', async () => {
  const created = await (await fetch(`${base}/api/todos`, json('POST', { title: '교안 초안 작성하기', dueDate: '2026-12-21' }))).json();
  assert.equal(created.title, '교안 초안 작성하기');
  assert.equal(created.dueDate, '2026-12-21');
  assert.equal(created.done, false);

  const patched = await (await fetch(`${base}/api/todos/${created.id}`, json('PATCH', { done: true }))).json();
  assert.equal(patched.done, true);

  const del = await fetch(`${base}/api/todos/${created.id}`, { method: 'DELETE' });
  assert.equal(del.status, 204);
  const list = await (await fetch(`${base}/api/todos`)).json();
  assert.ok(!list.some((t) => t.id === created.id));
});

test('마감 시각(시:분)을 저장하고, 같은 날이면 시각 순으로 정렬한다', async () => {
  const late = await (await fetch(`${base}/api/todos`, json('POST', { title: '밤', dueDate: '2030-01-01', dueTime: '21:00' }))).json();
  const early = await (await fetch(`${base}/api/todos`, json('POST', { title: '아침', dueDate: '2030-01-01', dueTime: '08:30' }))).json();
  assert.equal(late.dueTime, '21:00');
  const list = await (await fetch(`${base}/api/todos`)).json();
  assert.ok(list.findIndex((t) => t.id === early.id) < list.findIndex((t) => t.id === late.id));
});

test('SQL Injection: 공격용 문자열은 글자 그대로 저장될 뿐 SQL로 실행되지 않는다', async () => {
  const attacks = ["' OR '1'='1", "x'); DROP TABLE todos; --", '"; DELETE FROM todos; --'];
  for (const title of attacks) {
    const res = await fetch(`${base}/api/todos`, json('POST', { title }));
    assert.equal(res.status, 201);
    assert.equal((await res.json()).title, title);
  }
  // 테이블이 그대로 있고, 세 개가 모두 글자 그대로 들어 있다
  const list = await (await fetch(`${base}/api/todos`)).json();
  for (const title of attacks) assert.ok(list.some((t) => t.title === title));
});

test('SQL Injection: 주소의 id에 SQL을 넣으면 거절된다', async () => {
  const res = await fetch(`${base}/api/todos/1%20OR%201=1`, { method: 'DELETE' });
  assert.equal(res.status, 404);
});

test('할 일 내용은 DB에 암호문으로 저장된다', async () => {
  const created = await (await fetch(`${base}/api/todos`, json('POST', { title: '비밀 할 일' }))).json();
  const row = server.store.db.prepare('SELECT title_enc FROM todos WHERE id = ?').get(created.id);
  assert.ok(row.title_enc.startsWith('v1:'));
  assert.ok(!row.title_enc.includes('비밀'));
});

test('잘못된 입력은 거절된다', async () => {
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: '   ' }))).status, 400);
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: 'a'.repeat(201) }))).status, 400);
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: 'ok', dueDate: '2026-02-30' }))).status, 400);
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: 'ok', dueDate: '2030-01-01', dueTime: '25:00' }))).status, 400);
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: 'ok', dueDate: '2030-01-01', dueTime: "9'; DROP" }))).status, 400);
  assert.equal((await fetch(`${base}/api/todos`, json('POST', { title: 'ok', dueTime: '09:00' }))).status, 400); // 날짜 없이 시각만
  assert.equal((await fetch(`${base}/api/todos`, { method: 'POST', body: 'title=x' })).status, 415);
});

test('public 폴더 밖의 파일(.env, server.js)은 내려받을 수 없다', async () => {
  for (const p of ['/../server.js', '/%2e%2e/.env', '/..%2fserver.js']) {
    assert.equal((await fetch(`${base}${p}`)).status, 404, p);
  }
});

test('화면과 PWA 파일이 제공된다', async () => {
  for (const p of ['/', '/manifest.webmanifest', '/sw.js', '/icons/icon-192.png', '/icons/icon-512.png']) {
    assert.equal((await fetch(`${base}${p}`)).status, 200, p);
  }
});
