// 암호화 키 바꾸기 (키가 밖에 노출됐을 때). 실행: npm run rotate-key
// SQLite에 있는 할 일을 옛 키로 풀어 새 키로 다시 암호화한 뒤, .env의 TODO_ENC_KEY를 새 키로 바꿉니다.
// 주의: Supabase에 이미 올린 할 일이 있으면 그쪽은 옛 키로 남습니다. Supabase로 옮기기 "전에" 실행하세요.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { makeCipher } from '../server.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(ROOT, '.env');
const env = fs.readFileSync(envPath, 'utf8');
const oldB64 = env.match(/^TODO_ENC_KEY=(.*)$/m)?.[1]?.trim();
if (!oldB64) throw new Error('.env에 TODO_ENC_KEY가 없습니다.');
const oldC = makeCipher(Buffer.from(oldB64, 'base64'));
const newKey = crypto.randomBytes(32);
const newC = makeCipher(newKey);

const dbPath = path.join(ROOT, 'data', 'todo.db');
let n = 0;
if (fs.existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare('SELECT id, title_enc FROM todos').all();
  const upd = db.prepare('UPDATE todos SET title_enc = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      upd.run(newC.encrypt(oldC.decrypt(r.title_enc)), r.id);
      n++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.close();
}
fs.writeFileSync(envPath, env.replace(/^TODO_ENC_KEY=.*$/m, `TODO_ENC_KEY=${newKey.toString('base64')}`));
console.log(`새 키로 바꿨습니다. SQLite 할 일 ${n}개를 새 키로 다시 암호화했습니다. (옛 키는 이제 쓸모없습니다)`);
