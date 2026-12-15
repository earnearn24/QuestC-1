// PWA 아이콘(검은 바탕 + 밝은 회색 체크 표시, 심야접속 톤) PNG를 만듭니다. 실행: npm run icons
// 외부 프로그램 없이 PNG 파일 형식을 직접 써서 만듭니다.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const BG = [0x00, 0x00, 0x00];
const FG = [0xc5, 0xc5, 0xc5];
// 체크 표시 꺾은선 (0~1 비율 좌표). 가운데 60% 안에 들어가서 둥근 아이콘으로 잘려도 보입니다.
const CHECK = [
  [0.29, 0.52],
  [0.44, 0.67],
  [0.72, 0.37],
];

function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
}

function makePng(size) {
  const half = (size * 0.085) / 2; // 선 두께의 절반
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3); // 맨 앞 1바이트는 필터 종류(0 = 없음)
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const d = Math.min(
        distToSegment(px, py, CHECK[0].map((v) => v * size), CHECK[1].map((v) => v * size)),
        distToSegment(px, py, CHECK[1].map((v) => v * size), CHECK[2].map((v) => v * size)),
      );
      const a = Math.max(0, Math.min(1, half + 0.5 - d)); // 가장자리를 부드럽게
      for (let c = 0; c < 3; c++) row[1 + x * 3 + c] = Math.round(BG[c] * (1 - a) + FG[c] * a);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 색 깊이
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(OUT_DIR, `icon-${size}.png`), makePng(size));
  console.log(`icon-${size}.png 만듦`);
}
