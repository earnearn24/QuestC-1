// Supabase 단계 테스트: 진짜 Supabase 대신 "가짜 Supabase"를 세워 두고,
// 백엔드가 (1) 로그인한 사람의 토큰으로만 요청하는지, (2) 관리자 키를 거부하는지,
// (3) 화면에 키·토큰을 내주지 않는지, (4) 남의 할 일은 "없는 할 일"로 처리하는지 확인합니다.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createServer,
  createSupabaseClient,
  createSupabaseStore,
  createSupabaseAuth,
  makeCipher,
} from '../server.js';

const KEY = 'sb_publishable_test_key';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (sub) => `${b64({ alg: 'HS256' })}.${b64({ sub, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

// ---- 가짜 Supabase: 사용자별로 할 일을 나눠 보관하고, RLS처럼 남의 행은 안 보여 준다 ----
const users = new Map(); // email -> { id, password, meta }
const rows = []; // { id, user_id, title_enc, due_date, done }
let nextId = 1;
const seen = []; // 백엔드가 보낸 요청 기록

function userOf(headers) {
  const auth = headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const sub = JSON.parse(Buffer.from(auth.slice(7).split('.')[1], 'base64url')).sub;
  return sub;
}

async function fakeFetch(url, init) {
  const u = new URL(url);
  const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
  seen.push({ path: u.pathname, method: init.method, headers });
  const body = init.body ? JSON.parse(init.body) : null;
  const json = (status, data) => new Response(data === undefined ? '' : JSON.stringify(data), { status });
  if (headers.apikey !== KEY) return json(401, { message: 'bad key' });

  if (u.pathname === '/auth/v1/signup') {
    if (users.has(body.email)) return json(422, { error_code: 'user_already_exists' });
    const id = crypto.randomUUID();
    users.set(body.email, { id, password: body.password, meta: body.data });
    return json(200, { access_token: jwt(id), refresh_token: 'r-' + id, expires_in: 3600 });
  }
  if (u.pathname === '/auth/v1/token') {
    const us = users.get(body.email);
    if (!us || us.password !== body.password) return json(400, { error_code: 'invalid_credentials' });
    return json(200, { access_token: jwt(us.id), refresh_token: 'r-' + us.id, expires_in: 3600 });
  }
  if (u.pathname === '/auth/v1/user') {
    const sub = userOf(headers);
    const email = [...users].find(([, v]) => v.id === sub)?.[0];
    return email ? json(200, { email }) : json(401, {});
  }
  if (u.pathname === '/rest/v1/profiles') {
    const sub = userOf(headers);
    const us = [...users.values()].find((v) => v.id === sub);
    return json(200, us ? [{ name_enc: us.meta.name_enc }] : []);
  }
  if (u.pathname === '/rest/v1/todos') {
    const sub = userOf(headers);
    const mine = rows.filter((r) => r.user_id === sub); // ← RLS 흉내
    const idEq = u.searchParams.get('id')?.replace('eq.', '');
    const pick = (r) => ({ id: r.id, title_enc: r.title_enc, due_date: r.due_date, due_time: r.due_time ?? null, done: r.done });
    if (init.method === 'GET') return json(200, mine.map(pick));
    if (init.method === 'POST') {
      if (!sub) return json(401, {});
      const r = { id: nextId++, user_id: sub, title_enc: body.title_enc, due_date: body.due_date, due_time: body.due_time ?? null, done: false };
      rows.push(r);
      return json(201, [pick(r)]);
    }
    const hit = mine.filter((r) => String(r.id) === idEq);
    if (init.method === 'PATCH') {
      hit.forEach((r) => (r.done = body.done));
      return json(200, hit.map(pick));
    }
    if (init.method === 'DELETE') {
      hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return json(200, hit.map((r) => ({ id: r.id })));
    }
  }
  return json(404, {});
}

// ---- 백엔드 ----
let server;
let base;
const encKey = crypto.randomBytes(32);

before(async () => {
  const client = createSupabaseClient({ url: 'https://fake.supabase.co', key: KEY, fetchImpl: fakeFetch });
  server = createServer({
    key: encKey,
    store: createSupabaseStore(client),
    auth: createSupabaseAuth(client, makeCipher(encKey)),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

// 쿠키를 기억하는 작은 브라우저
function browser() {
  let cookies = {};
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(';');
      const [k, v] = kv.split('=');
      if (v) cookies[k] = v;
      else delete cookies[k];
    }
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null, raw: text };
  };
}

const signupBody = (email) => ({ name: '홍길동', birthDate: '1990-03-02', email, password: 'abcd1234', consent: true });

test('관리자 키(service_role / sb_secret_)로는 시작하지 않는다', () => {
  assert.throws(() => createSupabaseClient({ url: 'https://x.supabase.co', key: 'sb_secret_abc' }));
  const adminJwt = `${b64({ alg: 'HS256' })}.${b64({ role: 'service_role' })}.sig`;
  assert.throws(() => createSupabaseClient({ url: 'https://x.supabase.co', key: adminJwt }));
});

test('로그인하지 않으면 할 일을 볼 수 없다', async () => {
  const r = await browser()('/api/todos');
  assert.equal(r.status, 401);
});

test('회원가입 검증: 동의 안 함, 만 14세 미만, 쉬운 비밀번호는 거절', async () => {
  const b = browser();
  assert.equal((await b('/api/auth/signup', { method: 'POST', body: { ...signupBody('x@naver.com'), consent: false } })).status, 400);
  assert.equal((await b('/api/auth/signup', { method: 'POST', body: { ...signupBody('x@naver.com'), birthDate: '2020-01-01' } })).status, 400);
  assert.equal((await b('/api/auth/signup', { method: 'POST', body: { ...signupBody('x@naver.com'), password: 'password' } })).status, 400);
});

test('A와 B는 서로의 할 일을 보거나 바꿀 수 없다 (RLS)', async () => {
  const A = browser();
  const B = browser();
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: signupBody('a@naver.com') })).status, 201);
  assert.equal((await B('/api/auth/signup', { method: 'POST', body: signupBody('b@gmail.com') })).status, 201);

  const a1 = (await A('/api/todos', { method: 'POST', body: { title: 'A의 비밀 할 일', dueDate: '2026-12-16' } })).data;
  assert.equal(a1.title, 'A의 비밀 할 일');

  assert.deepEqual((await B('/api/todos')).data, []); // B 목록에 A 것이 없다
  assert.equal((await B(`/api/todos/${a1.id}`, { method: 'PATCH', body: { done: true } })).status, 404);
  assert.equal((await B(`/api/todos/${a1.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await A('/api/todos')).data.length, 1); // A 것은 그대로

  const me = (await A('/api/me')).data;
  assert.equal(me.email, 'a@naver.com');
  assert.equal(me.name, '홍길동');
});

test('백엔드는 로그인한 사람의 토큰으로만 할 일을 요청한다', () => {
  const todoCalls = seen.filter((s) => s.path === '/rest/v1/todos');
  assert.ok(todoCalls.length > 0);
  for (const s of todoCalls) {
    assert.match(s.headers.authorization, /^Bearer /);
    assert.equal(s.headers.apikey, KEY);
  }
});

test('Supabase에는 이름·생년월일·할 일이 암호문으로만 간다', () => {
  const meta = users.get('a@naver.com').meta;
  assert.ok(meta.name_enc.startsWith('v1:') && !meta.name_enc.includes('홍길동'));
  assert.ok(meta.birth_enc.startsWith('v1:'));
  assert.ok(rows.every((r) => r.title_enc.startsWith('v1:')));
});

test('화면이 받는 응답에는 키나 토큰이 들어 있지 않다', async () => {
  const b = browser();
  const r = await b('/api/auth/login', { method: 'POST', body: { email: 'a@naver.com', password: 'abcd1234' } });
  assert.equal(r.status, 200);
  assert.ok(!r.raw.includes('access_token') && !r.raw.includes(KEY));
  const cfg = await b('/api/config');
  assert.ok(!cfg.raw.includes(KEY));
  assert.equal(cfg.data.store, 'supabase');
});
