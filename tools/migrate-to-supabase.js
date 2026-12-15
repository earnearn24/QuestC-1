// SQLite(내 노트북)에 있던 할 일을 Supabase(클라우드)의 "내 계정"으로 옮깁니다. (PRD 4-1)
// 실행: npm run migrate
// - 이메일과 비밀번호는 이 터미널에서 직접 입력합니다(화면에 비밀번호가 보이지 않음).
// - 할 일 내용은 이미 암호문이므로 복호화하지 않고 암호문 그대로 옮깁니다.
// - 같은 할 일을 두 번 옮기지 않도록, 옮긴 SQLite id를 data/migrated.json에 적어 둡니다.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createSupabaseClient } from '../server.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => rl.output.write(s.includes(question) ? s : '');
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

const dbPath = path.join(ROOT, 'data', 'todo.db');
if (!fs.existsSync(dbPath)) {
  console.log('옮길 SQLite 파일(data/todo.db)이 없습니다.');
  process.exit(0);
}
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare('SELECT * FROM todos ORDER BY id').all();
const donePath = path.join(ROOT, 'data', 'migrated.json');
const migrated = new Set(fs.existsSync(donePath) ? JSON.parse(fs.readFileSync(donePath, 'utf8')) : []);
const todo = rows.filter((r) => !migrated.has(r.id));
console.log(`SQLite 할 일 ${rows.length}개 중 옮길 것 ${todo.length}개`);
if (!todo.length) process.exit(0);

const client = createSupabaseClient({
  url: process.env.SUPABASE_URL?.trim(),
  key: process.env.SUPABASE_PUBLISHABLE_KEY?.trim(),
});
console.log('※ Supabase 대시보드(운영자) 계정이 아니라, 할일접속 앱에서 회원가입한 계정으로 로그인합니다.');
const email = await ask('할일접속 앱에서 가입한 이메일: ');
const password = await ask('그 계정의 비밀번호(입력이 보이지 않아요): ', true);
const login = await client.call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
if (!login.ok) {
  console.log('로그인하지 못했어요.');
  console.log('  → Supabase 대시보드에 들어갈 때 쓰는 계정이 아니라, http://localhost:3000 의 할일접속 앱에서 [회원가입]한 계정이어야 해요.');
  console.log('  → 아직 앱에서 가입하지 않았다면 먼저 가입한 뒤 다시 실행하세요.');
  process.exit(1);
}

let ok = 0;
for (const r of todo) {
  const res = await client.call('/rest/v1/todos', {
    method: 'POST',
    token: login.data.access_token,
    body: { title_enc: r.title_enc, due_date: r.due_date, due_time: r.due_time ?? null, done: r.done === 1 },
  });
  if (res.ok) {
    migrated.add(r.id);
    ok++;
  } else {
    console.log(`SQLite ${r.id}번을 옮기지 못했어요 (상태 ${res.status}${res.data?.code ? ' ' + res.data.code : ''}).`);
    if (res.data?.code === '42703' || res.data?.code === 'PGRST204') console.log('  → Supabase 표에 due_time 칸이 없어요. schema.sql을 SQL Editor에서 다시 실행하세요.');
  }
}
fs.writeFileSync(donePath, JSON.stringify([...migrated]));
console.log(`완료: ${ok}개를 ${email} 계정으로 옮겼습니다. (Supabase에는 암호문으로 저장)`);
