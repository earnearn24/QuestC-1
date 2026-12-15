// 할일접속 백엔드
// 1단계: 노트북 + SQLite / 2단계: 노트북 + Supabase(클라우드 DB, 회원가입·로그인, RLS)
// .env의 DB_DRIVER 한 줄로 저장소를 바꿉니다. 외부 패키지 없이 Node.js 기본 기능만 씁니다.
// 실행: npm start

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_BODY_BYTES = 10 * 1024;
const MAX_TITLE = 200;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

// 브라우저가 이 사이트 밖의 스크립트를 실행하지 못하게 하는 보안 규칙
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; worker-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- 암호화 (PRD 7장) ----------
// 할 일 내용·이름·생년월일은 AES-256-GCM으로 암호화해서 DB에 넣습니다.
// 키는 DB가 아니라 .env 파일에 있으므로, DB만 새어 나가서는 내용을 읽을 수 없습니다.
export function makeCipher(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('암호화 키는 32바이트여야 합니다. .env의 TODO_ENC_KEY를 확인하세요.');
  }
  return {
    encrypt(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return ['v1', iv, cipher.getAuthTag(), data].map((p) => (Buffer.isBuffer(p) ? p.toString('base64') : p)).join(':');
    },
    decrypt(stored) {
      const [version, iv, tag, data] = String(stored).split(':');
      if (version !== 'v1') throw new Error('알 수 없는 암호문 형식입니다.');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

// ---------- 저장소 1: SQLite (PRD 4장 1단계) ----------
// SQL Injection 방지 (PRD 6장): 모든 SQL은 미리 준비해 두고(prepare),
// 사용자 입력은 ? 자리에 "값"으로만 넘깁니다. 입력을 SQL 문장에 이어 붙이는 곳은 없습니다.
export function createSqliteStore(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS todos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      title_enc  TEXT    NOT NULL,
      due_date   TEXT,
      due_time   TEXT,
      done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
      created_at TEXT    NOT NULL DEFAULT (datetime('now'))
    )
  `);
  // 예전 DB 파일에 마감 시각 칸이 없으면 추가한다 (표 구조 바꾸기)
  if (!db.prepare('PRAGMA table_info(todos)').all().some((c) => c.name === 'due_time')) {
    db.exec('ALTER TABLE todos ADD COLUMN due_time TEXT');
  }
  const stmt = {
    list: db.prepare(`
      SELECT id, title_enc, due_date, due_time, done FROM todos
      ORDER BY done ASC, due_date IS NULL ASC, due_date ASC, due_time IS NULL ASC, due_time ASC, id ASC
    `),
    get: db.prepare('SELECT id, title_enc, due_date, due_time, done FROM todos WHERE id = ?'),
    insert: db.prepare('INSERT INTO todos (title_enc, due_date, due_time) VALUES (?, ?, ?)'),
    setDone: db.prepare('UPDATE todos SET done = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM todos WHERE id = ?'),
  };
  return {
    kind: 'sqlite',
    label: 'SQLite · 내 노트북',
    db,
    async list() {
      return stmt.list.all();
    },
    async add(_ctx, titleEnc, dueDate, dueTime) {
      const r = stmt.insert.run(titleEnc, dueDate, dueTime);
      return stmt.get.get(Number(r.lastInsertRowid));
    },
    async setDone(_ctx, id, done) {
      if (stmt.setDone.run(done ? 1 : 0, id).changes === 0) return null;
      return stmt.get.get(id);
    },
    async remove(_ctx, id) {
      return stmt.remove.run(id).changes > 0;
    },
    close() {
      db.close();
    },
  };
}

// ---------- 저장소 2: Supabase (PRD 4장 2단계) ----------
// 화면은 이 백엔드에만 요청하고, 백엔드가 "로그인한 사람의 토큰"으로 Supabase에 요청합니다.
// 그래서 Supabase의 RLS 규칙(내 user_id 행만)이 그대로 적용됩니다.
// 모든 권한을 가진 관리자 키(service_role / secret 키)는 쓰지 않습니다.
// SQL 문장을 만들지 않고 Supabase의 REST API(PostgREST)에 값만 보내므로 SQL Injection 여지가 없습니다.
export function createSupabaseClient({ url, key, fetchImpl = fetch }) {
  if (!url || !key) throw new Error('.env에 SUPABASE_URL과 SUPABASE_PUBLISHABLE_KEY를 채워 주세요.');
  if (looksLikeAdminKey(key)) {
    throw new Error('관리자 키(service_role / sb_secret_)는 쓰지 않습니다. publishable(또는 anon) 키를 넣어 주세요.');
  }
  const base = url.replace(/\/+$/, '');
  return {
    async call(pathAndQuery, { method = 'GET', token, body, prefer } = {}) {
      const headers = { apikey: key, 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (prefer) headers.Prefer = prefer;
      let res;
      try {
        res = await fetchImpl(base + pathAndQuery, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new HttpError(502, 'Supabase에 연결할 수 없어요. 인터넷 연결을 확인하세요.');
      }
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { status: res.status, ok: res.ok, data };
    },
  };
}

function looksLikeAdminKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const payload = decodeJwtPayload(key);
  return payload?.role === 'service_role';
}

function decodeJwtPayload(token) {
  const part = String(token).split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function restFailure(r) {
  if (r.status === 401) return new HttpError(401, '로그인이 필요해요.');
  console.error('Supabase 오류 상태:', r.status, r.data?.code ?? '');
  // 42703(읽을 때)·PGRST204(쓸 때) = 없는 칸. 코드는 새 칸(due_time)을 쓰는데 Supabase 표가 옛 모양일 때
  if (r.data?.code === '42703' || r.data?.code === 'PGRST204') {
    console.error('  → Supabase 표가 최신이 아니에요. SQL Editor에서 supabase/schema.sql을 다시 실행하세요.');
    return new HttpError(502, 'Supabase 표가 최신 모양이 아니에요. schema.sql을 다시 실행해 주세요.');
  }
  return new HttpError(502, 'Supabase에서 처리하지 못했어요. 잠시 뒤 다시 해 주세요.');
}

export function createSupabaseStore(client) {
  const cols = 'id,title_enc,due_date,due_time,done';
  return {
    kind: 'supabase',
    label: 'Supabase · 클라우드',
    async list(ctx) {
      const r = await client.call(`/rest/v1/todos?select=${cols}&order=done.asc,due_date.asc.nullslast,due_time.asc.nullslast,id.asc`, { token: ctx.token });
      if (!r.ok) throw restFailure(r);
      return r.data;
    },
    async add(ctx, titleEnc, dueDate, dueTime) {
      const r = await client.call(`/rest/v1/todos?select=${cols}`, {
        method: 'POST',
        token: ctx.token,
        prefer: 'return=representation',
        body: { title_enc: titleEnc, due_date: dueDate, due_time: dueTime },
      });
      if (!r.ok) throw restFailure(r);
      return r.data[0];
    },
    async setDone(ctx, id, done) {
      const r = await client.call(`/rest/v1/todos?id=eq.${id}&select=${cols}`, {
        method: 'PATCH',
        token: ctx.token,
        prefer: 'return=representation',
        body: { done },
      });
      if (!r.ok) throw restFailure(r);
      return r.data[0] ?? null; // 남의 할 일이면 RLS 때문에 0개 → 없는 할 일
    },
    async remove(ctx, id) {
      const r = await client.call(`/rest/v1/todos?id=eq.${id}&select=id`, {
        method: 'DELETE',
        token: ctx.token,
        prefer: 'return=representation',
      });
      if (!r.ok) throw restFailure(r);
      return r.data.length > 0;
    },
    close() {},
  };
}

// ---------- 회원가입·로그인 (PRD 1장, Supabase 단계) ----------
const AUTH_MESSAGES = {
  user_already_exists: '이미 가입한 이메일이에요. 로그인해 주세요.',
  email_exists: '이미 가입한 이메일이에요. 로그인해 주세요.',
  weak_password: '비밀번호가 너무 쉬워요. 영문과 숫자를 섞어 8자 이상으로 해 주세요.',
  invalid_credentials: '이메일 또는 비밀번호가 맞지 않아요.',
  email_not_confirmed: '이메일 인증을 먼저 해 주세요. 받은 편지함을 확인하세요.',
  over_email_send_rate_limit: '인증 메일을 너무 자주 보냈어요. 잠시 뒤 다시 해 주세요.',
  over_request_rate_limit: '요청이 너무 많아요. 잠시 뒤 다시 해 주세요.',
  email_address_invalid: '사용할 수 없는 이메일 주소예요.',
  signup_disabled: '지금은 회원가입을 받지 않아요.',
};

function authFailure(r, fallback) {
  const code = r.data?.error_code || r.data?.code || r.data?.error;
  console.error('Supabase 인증 오류:', r.status, code ?? '');
  return new HttpError(r.status === 429 ? 429 : 400, AUTH_MESSAGES[code] || fallback);
}

export function createSupabaseAuth(client, cipher) {
  return {
    async signup({ email, password, name, birthDate }) {
      // 이름·생년월일은 암호문으로만 보냅니다. DB 트리거가 이 값을 profiles 표에 옮깁니다.
      const r = await client.call('/auth/v1/signup', {
        method: 'POST',
        body: {
          email,
          password,
          data: { name_enc: cipher.encrypt(name), birth_enc: cipher.encrypt(birthDate), consent_agreed: true },
        },
      });
      if (!r.ok) throw authFailure(r, '회원가입을 하지 못했어요.');
      return r.data?.access_token ? r.data : null; // 이메일 인증을 켜 두면 세션 없이 돌아옵니다
    },
    async login({ email, password }) {
      const r = await client.call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
      if (!r.ok) throw authFailure(r, '로그인하지 못했어요.');
      return r.data;
    },
    async refresh(refreshToken) {
      const r = await client.call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        body: { refresh_token: refreshToken },
      });
      return r.ok ? r.data : null;
    },
    async logout(token) {
      await client.call('/auth/v1/logout', { method: 'POST', token });
    },
    async me(token) {
      const [user, prof] = await Promise.all([
        client.call('/auth/v1/user', { token }),
        client.call('/rest/v1/profiles?select=name_enc', { token }),
      ]);
      if (user.status === 401) throw new HttpError(401, '로그인이 필요해요.');
      if (!user.ok) throw restFailure(user);
      const nameEnc = prof.ok && prof.data?.[0]?.name_enc;
      return { email: user.data.email, name: nameEnc ? cipher.decrypt(nameEnc) : '' };
    },
    async withdraw(token) {
      const r = await client.call('/rest/v1/rpc/delete_my_account', { method: 'POST', token, body: {} });
      if (!r.ok) throw restFailure(r);
    },
  };
}

// ---------- 공용 도우미 ----------
function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function ageOn(birth, today = new Date()) {
  const [y, m, d] = birth.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

function readEmail(body) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, '이메일 주소를 확인해 주세요.');
  return email;
}

function send(res, status, data) {
  if (status === 204) {
    res.writeHead(204, SECURITY_HEADERS).end();
    return;
  }
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const type = req.headers['content-type'] || '';
  if (!type.startsWith('application/json')) throw new HttpError(415, 'JSON 형식으로 보내 주세요.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '보낸 내용이 너무 깁니다.');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON을 읽을 수 없습니다.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '잘못된 요청입니다.');
  return body;
}

// 로그인 정보(토큰)는 화면의 자바스크립트가 읽을 수 없는 HttpOnly 쿠키에 둡니다.
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(req, name, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

function setSession(req, res, session) {
  res.setHeader('Set-Cookie', [
    cookie(req, 'sb_at', session.access_token, Math.max(60, Number(session.expires_in) || 3600)),
    cookie(req, 'sb_rt', session.refresh_token, 60 * 60 * 24 * 30),
  ]);
}

function clearSession(req, res) {
  res.setHeader('Set-Cookie', [cookie(req, 'sb_at', '', 0), cookie(req, 'sb_rt', '', 0)]);
}

// ---------- 서버 ----------
export function createServer({ key, store, auth = null }) {
  const cipher = makeCipher(key);

  const toJson = (row) => ({
    id: Number(row.id),
    title: cipher.decrypt(row.title_enc),
    dueDate: row.due_date,
    dueTime: row.due_time ? String(row.due_time).slice(0, 5) : null, // Supabase는 21:00:00 → 21:00
    done: row.done === 1 || row.done === true,
  });

  // 로그인한 사람의 토큰을 꺼냅니다. 만료가 가까우면 새 토큰으로 바꿉니다.
  async function requireSession(req, res) {
    if (!auth) return {};
    const c = parseCookies(req);
    let token = c.sb_at;
    const exp = token ? decodeJwtPayload(token)?.exp : 0;
    if ((!token || !exp || exp * 1000 < Date.now() + 30_000) && c.sb_rt) {
      const s = await auth.refresh(c.sb_rt);
      if (s?.access_token) {
        setSession(req, res, s);
        token = s.access_token;
      } else {
        token = null;
      }
    }
    if (!token) {
      clearSession(req, res);
      throw new HttpError(401, '로그인이 필요해요.');
    }
    return { token };
  }

  async function handleAuth(req, res, action) {
    if (!auth) throw new HttpError(404, '로그인은 Supabase 단계에서만 씁니다.');
    if (req.method !== 'POST') throw new HttpError(405, '허용되지 않는 요청입니다.');
    const body = await readJson(req);

    if (action === 'signup') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 40) throw new HttpError(400, '이름은 1~40자로 적어 주세요.');
      const birthDate = body.birthDate;
      if (!isValidDate(birthDate) || birthDate < '1900-01-01') throw new HttpError(400, '생년월일을 확인해 주세요.');
      if (ageOn(birthDate) < 14) throw new HttpError(400, '만 14세 미만은 가입할 수 없어요.');
      const email = readEmail(body);
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        throw new HttpError(400, '비밀번호는 영문과 숫자를 섞어 8~72자로 해 주세요.');
      }
      if (body.consent !== true) throw new HttpError(400, '개인정보 수집·이용에 동의해야 가입할 수 있어요.');
      const session = await auth.signup({ email, password, name, birthDate });
      if (!session) return send(res, 201, { needsEmailConfirm: true });
      setSession(req, res, session);
      return send(res, 201, { ok: true });
    }
    if (action === 'login') {
      const email = readEmail(body);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password || password.length > 72) throw new HttpError(400, '비밀번호를 확인해 주세요.');
      setSession(req, res, await auth.login({ email, password }));
      return send(res, 200, { ok: true });
    }
    if (action === 'logout') {
      const token = parseCookies(req).sb_at;
      if (token) await auth.logout(token).catch(() => {});
      clearSession(req, res);
      return send(res, 204);
    }
    throw new HttpError(404, '없는 주소입니다.');
  }

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

    if (parts[1] === 'config' && parts.length === 2 && req.method === 'GET') {
      return send(res, 200, { store: store.kind, storeLabel: store.label, auth: Boolean(auth) });
    }
    if (parts[1] === 'auth' && parts.length === 3) return handleAuth(req, res, parts[2]);
    if (parts[1] === 'me' && parts.length === 2) {
      if (!auth) throw new HttpError(404, '로그인은 Supabase 단계에서만 씁니다.');
      const ctx = await requireSession(req, res);
      if (req.method === 'GET') return send(res, 200, await auth.me(ctx.token));
      if (req.method === 'DELETE') {
        await auth.withdraw(ctx.token);
        clearSession(req, res);
        return send(res, 204);
      }
      throw new HttpError(405, '허용되지 않는 요청입니다.');
    }
    if (parts[1] !== 'todos' || parts.length > 3) throw new HttpError(404, '없는 주소입니다.');

    // 아래는 할 일 CRUD. 백엔드가 다시 검증합니다 (화면의 검사는 편의일 뿐, 최종 판단은 여기서).
    if (parts.length === 3 && !/^\d{1,15}$/.test(parts[2])) throw new HttpError(404, '없는 할 일입니다.');
    const ctx = await requireSession(req, res);

    if (parts.length === 2) {
      if (req.method === 'GET') return send(res, 200, (await store.list(ctx)).map(toJson)); // Read
      if (req.method === 'POST') {
        // Create
        const body = await readJson(req);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title || title.length > MAX_TITLE) throw new HttpError(400, `할 일은 1~${MAX_TITLE}자로 적어 주세요.`);
        const dueDate = body.dueDate === undefined || body.dueDate === null || body.dueDate === '' ? null : body.dueDate;
        if (dueDate !== null && !isValidDate(dueDate)) throw new HttpError(400, '마감일은 YYYY-MM-DD 형식이어야 합니다.');
        const dueTime = body.dueTime === undefined || body.dueTime === null || body.dueTime === '' ? null : body.dueTime;
        if (dueTime !== null && (typeof dueTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime))) {
          throw new HttpError(400, '마감 시각은 00:00~23:59 형식이어야 합니다.');
        }
        if (dueTime !== null && dueDate === null) throw new HttpError(400, '마감 시각을 넣으려면 마감일도 넣어 주세요.');
        return send(res, 201, toJson(await store.add(ctx, cipher.encrypt(title), dueDate, dueTime)));
      }
      throw new HttpError(405, '허용되지 않는 요청입니다.');
    }

    // 주소의 id는 숫자만 받습니다. ("1 OR 1=1" 같은 값은 위에서 막힙니다.)
    const id = Number(parts[2]);
    if (req.method === 'PATCH') {
      // Update
      const body = await readJson(req);
      if (typeof body.done !== 'boolean') throw new HttpError(400, 'done은 true 또는 false여야 합니다.');
      const row = await store.setDone(ctx, id, body.done);
      if (!row) throw new HttpError(404, '없는 할 일입니다.');
      return send(res, 200, toJson(row));
    }
    if (req.method === 'DELETE') {
      // Delete
      if (!(await store.remove(ctx, id))) throw new HttpError(404, '없는 할 일입니다.');
      return send(res, 204);
    }
    throw new HttpError(405, '허용되지 않는 요청입니다.');
  }

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '허용되지 않는 요청입니다.');
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, '잘못된 주소입니다.');
    }
    if (rel === '/') rel = '/index.html';
    const file = path.join(PUBLIC_DIR, path.normalize(rel));
    // public 폴더 바깥 파일(예: .env, DB 파일)은 절대 내보내지 않습니다.
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, '없는 파일입니다.');
    let data;
    try {
      data = await fs.promises.readFile(file);
    } catch {
      throw new HttpError(404, '없는 파일입니다.');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else await serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      // 개인정보가 로그에 남지 않도록 오류 종류만 기록합니다.
      console.error('서버 오류:', err.name, err.code ?? '');
      send(res, 500, { error: '서버에서 오류가 났어요. 잠시 뒤 다시 해 주세요.' });
    }
  });
  server.store = store;
  server.on('close', () => store.close());
  return server;
}

// ---------- 설정(.env) 준비 ----------
// 처음 실행하면 .env 파일을 만들고 무작위 암호화 키와 설정 틀을 넣습니다. (.env는 GitHub에 올라가지 않습니다.)
const ENV_TEMPLATE = `
# 저장소: sqlite(내 노트북) 또는 supabase(클라우드)
DB_DRIVER=sqlite

# Supabase 단계에서 채우기 (Supabase 대시보드 → Project Settings → API Keys)
# 관리자 키(service_role, sb_secret_...)는 넣지 마세요. publishable 키만 넣습니다.
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
`;

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) {
    fs.writeFileSync(
      envPath,
      '# 할 일 암호화 키입니다. 잃어버리면 저장된 할 일을 읽을 수 없습니다. GitHub에 올리지 마세요.\n' +
        `TODO_ENC_KEY=${crypto.randomBytes(32).toString('base64')}\n`,
    );
    console.log('새 암호화 키를 .env 파일에 만들었습니다.');
  }
  if (!/^DB_DRIVER=/m.test(fs.readFileSync(envPath, 'utf8'))) fs.appendFileSync(envPath, ENV_TEMPLATE);
  process.loadEnvFile(envPath);
}

const thisFile = fileURLToPath(import.meta.url).toLowerCase();
const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === thisFile;

if (isMain) {
  loadEnv();
  const key = Buffer.from(process.env.TODO_ENC_KEY ?? '', 'base64');
  const driver = (process.env.DB_DRIVER || 'sqlite').trim().toLowerCase();
  let store;
  let auth = null;
  try {
    if (driver === 'supabase') {
      const client = createSupabaseClient({
        url: process.env.SUPABASE_URL?.trim(),
        key: process.env.SUPABASE_PUBLISHABLE_KEY?.trim(),
      });
      store = createSupabaseStore(client);
      auth = createSupabaseAuth(client, makeCipher(key));
    } else if (driver === 'sqlite') {
      store = createSqliteStore(path.join(ROOT, 'data', 'todo.db'));
    } else {
      throw new Error(`DB_DRIVER는 sqlite 또는 supabase여야 합니다. (지금 값: ${driver})`);
    }
  } catch (err) {
    console.error(`시작하지 못했어요: ${err.message}`);
    process.exit(1);
  }
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT) || 3000;
  createServer({ key, store, auth }).listen(port, host, () => {
    console.log(`할일접속 실행 중: http://localhost:${port}  [저장소: ${store.label}]  (끄려면 Ctrl + C)`);
  });
}
