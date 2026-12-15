// My Todo 백엔드 (1단계: 노트북에서 실행 + SQLite)
// 외부 패키지 없이 Node.js 기본 기능만 씁니다. 실행: npm start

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

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- 암호화 (PRD 7장) ----------
// 할 일 내용은 AES-256-GCM으로 암호화해서 DB에 넣습니다.
// 키는 DB가 아니라 .env 파일에 있으므로, DB 파일만 새어 나가서는 내용을 읽을 수 없습니다.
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
      const [version, iv, tag, data] = stored.split(':');
      if (version !== 'v1') throw new Error('알 수 없는 암호문 형식입니다.');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

// ---------- DB (PRD 4장) ----------
// DB를 다루는 코드는 이 함수와 아래 stmt 묶음에만 모아 둡니다.
// 2단계에서 Supabase로 바꿀 때 이 부분만 고치면 됩니다.
export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS todos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      title_enc  TEXT    NOT NULL,
      due_date   TEXT,
      done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
      created_at TEXT    NOT NULL DEFAULT (datetime('now'))
    )
  `);
  return db;
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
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

export function createServer({ dbPath, key }) {
  const db = openDb(dbPath);
  const cipher = makeCipher(key);

  // SQL Injection 방지 (PRD 6장): 모든 SQL은 미리 준비해 두고(prepare),
  // 사용자 입력은 ? 자리에 "값"으로만 넘깁니다. 입력을 SQL 문장에 이어 붙이는 곳은 없습니다.
  const stmt = {
    list: db.prepare(`
      SELECT id, title_enc, due_date, done FROM todos
      ORDER BY done ASC, due_date IS NULL ASC, due_date ASC, id ASC
    `),
    get: db.prepare('SELECT id, title_enc, due_date, done FROM todos WHERE id = ?'),
    insert: db.prepare('INSERT INTO todos (title_enc, due_date) VALUES (?, ?)'),
    setDone: db.prepare('UPDATE todos SET done = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM todos WHERE id = ?'),
  };

  const toJson = (row) => ({
    id: Number(row.id),
    title: cipher.decrypt(row.title_enc),
    dueDate: row.due_date,
    done: row.done === 1,
  });

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'todos', id?]
    if (parts[1] !== 'todos' || parts.length > 3) throw new HttpError(404, '없는 주소입니다.');

    if (parts.length === 2) {
      if (req.method === 'GET') return send(res, 200, stmt.list.all().map(toJson));
      if (req.method === 'POST') {
        const body = await readJson(req);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title || title.length > MAX_TITLE) throw new HttpError(400, `할 일은 1~${MAX_TITLE}자로 적어 주세요.`);
        const dueDate = body.dueDate === undefined || body.dueDate === null || body.dueDate === '' ? null : body.dueDate;
        if (dueDate !== null && (typeof dueDate !== 'string' || !isValidDate(dueDate))) {
          throw new HttpError(400, '마감일은 YYYY-MM-DD 형식이어야 합니다.');
        }
        const result = stmt.insert.run(cipher.encrypt(title), dueDate);
        return send(res, 201, toJson(stmt.get.get(Number(result.lastInsertRowid))));
      }
      throw new HttpError(405, '허용되지 않는 요청입니다.');
    }

    // 주소의 id는 숫자만 받습니다. ("1 OR 1=1" 같은 값은 여기서 막힙니다.)
    if (!/^\d{1,15}$/.test(parts[2])) throw new HttpError(404, '없는 할 일입니다.');
    const id = Number(parts[2]);

    if (req.method === 'PATCH') {
      const body = await readJson(req);
      if (typeof body.done !== 'boolean') throw new HttpError(400, 'done은 true 또는 false여야 합니다.');
      if (stmt.setDone.run(body.done ? 1 : 0, id).changes === 0) throw new HttpError(404, '없는 할 일입니다.');
      return send(res, 200, toJson(stmt.get.get(id)));
    }
    if (req.method === 'DELETE') {
      if (stmt.remove.run(id).changes === 0) throw new HttpError(404, '없는 할 일입니다.');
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
  server.db = db;
  server.on('close', () => db.close());
  return server;
}

// ---------- 암호화 키 준비 ----------
// 처음 실행하면 .env 파일을 만들고 무작위 키를 넣습니다. (.env는 GitHub에 올라가지 않습니다.)
function loadKey() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) {
    const key = crypto.randomBytes(32).toString('base64');
    fs.writeFileSync(
      envPath,
      '# 할 일 암호화 키입니다. 잃어버리면 저장된 할 일을 읽을 수 없습니다. GitHub에 올리지 마세요.\n' +
        `TODO_ENC_KEY=${key}\n`,
    );
    console.log('새 암호화 키를 .env 파일에 만들었습니다.');
  }
  process.loadEnvFile(envPath);
  return Buffer.from(process.env.TODO_ENC_KEY ?? '', 'base64');
}

const thisFile = fileURLToPath(import.meta.url).toLowerCase();
const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === thisFile;

if (isMain) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT) || 3000;
  const server = createServer({ dbPath: path.join(ROOT, 'data', 'todo.db'), key: loadKey() });
  server.listen(port, host, () => {
    console.log(`My Todo 실행 중: http://localhost:${port}  (끄려면 Ctrl + C)`);
  });
}
