# QuestC-2 · 코드피어리뷰 "할일접속"

아이펠 에이전트 4기 Quest C-2 코드피어리뷰 실습을 위한 레포지토리입니다.

**할일접속**은 PC통신(BBS) 화면을 닮은 할 일(Todo) 웹앱(PWA)입니다. 처음에는 노트북의 **로컬 DB(SQLite)**로 만들고, 이어서 **클라우드 DB(Supabase)**로 바꿨습니다.

- 요구사항: [PRD.md](PRD.md)
- 시행착오 기록: [docs/devlog.md](docs/devlog.md) (시간순, 시행착오 12건)

![접속 화면: ATDT 01310334](screenshots/00-intro-atdt.jpg)

## 무엇을 하나요

| 기능 | 설명 |
|---|---|
| 접속 화면 | `ATDT 01310334` 모뎀 접속(약 15초) 또는 `광랜 접속`(바로). 접속 중 화면을 누르면 건너뜁니다 |
| 할 일 추가 | 할 일 + 마감일 + 마감 시각(시:분, 선택). 새 할 일은 **한 획씩 손글씨로** 써집니다 |
| 완료 | 체크하면 취소선이 그어지고, **화면 전체에 콘페티**가 터집니다 |
| 삭제 | ✕ 버튼 |
| 마감 강조 | 오늘 마감은 색 반전, 마감 지남은 빨간색, **1시간 이내 마감은 깜박임**("35분 남음") |
| 회원 | 회원가입(이름·생년월일·이메일·비밀번호·개인정보 동의), 로그인, 로그아웃, 회원 탈퇴 (Supabase 모드) |
| PWA | 브라우저에서 바로 쓰거나 "앱 설치(홈 화면에 추가)"로 아이콘을 만들어 앱처럼 사용 |

## 실행 방법

Node.js 22.13 이상이 필요합니다. 따로 설치할 패키지는 없습니다.

```powershell
cd C:\QuestC-1
npm.cmd start
```

브라우저에서 http://localhost:3000 을 엽니다. 끌 때는 터미널에서 `Ctrl + C`를 누릅니다.

> Windows PowerShell에서는 `npm` 대신 `npm.cmd`라고 씁니다. 그냥 `npm`이라고 치면 실행 정책 때문에 `npm.ps1`이 막힙니다 (devlog 시행착오 8).

- 처음 실행하면 `.env` 파일(할 일 암호화 키, 저장소 설정)과 DB 파일 `data/todo.db`가 생깁니다. **둘 다 GitHub에 올라가지 않습니다** (`.gitignore`).
- `.env`를 잃어버리면 저장된 할 일을 읽을 수 없으니 따로 백업해 두세요. 키가 밖으로 새면 `npm.cmd run rotate-key`로 바꿉니다.

### 저장소 바꾸기: SQLite ↔ Supabase

`.env`의 `DB_DRIVER` 한 줄로 고릅니다. 화면 아래 상태줄에 지금 저장소가 표시됩니다.

```ini
DB_DRIVER=sqlite                 # 로컬: data/todo.db
DB_DRIVER=supabase               # 클라우드
SUPABASE_URL=https://<프로젝트>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<publishable 키>
```

Supabase를 처음 쓸 때는 다음 순서로 준비합니다.

1. Supabase 프로젝트를 만듭니다.
2. **SQL Editor**에서 [`supabase/schema.sql`](supabase/schema.sql)을 실행합니다. 표, RLS 정책, 트리거가 만들어집니다. 다시 실행해도 안전합니다.
3. `.env`에 주소와 **publishable 키**를 넣습니다. 키는 채팅이나 코드에 붙여 넣지 않습니다.
4. 앱에서 회원가입을 합니다.
5. SQLite에 있던 할 일을 옮기려면 `npm.cmd run migrate`를 실행합니다. 이때는 **앱에서 가입한 계정**으로 로그인합니다. Supabase 대시보드 계정이 아닙니다.

> 실습 편의를 위해 이메일 인증(Confirm email)을 껐고, 실서비스에선 켠다.

### 테스트

```powershell
npm.cmd test
```

테스트 15개가 있습니다.
- **SQLite 8개:** CRUD, 마감 시각, SQL Injection, 암호문 저장, 입력 검증, 경로 탈출, PWA 파일
- **가짜 Supabase 7개:** 관리자 키 거부, 로그인 필요, 가입 검증, A/B 계정 분리, 토큰 사용, 암호문만 전송, 키 노출 없음

## 작동 화면

### 1단계: 로컬 DB (SQLite)

| 추가(손글씨) | 추가 완료 | 완료 + 콘페티 |
|---|---|---|
| ![](screenshots/local-1-handwriting.jpg) | ![](screenshots/local-2-added.jpg) | ![](screenshots/local-3-complete-confetti.jpg) |

| 삭제 | 서버를 껐다 켠 뒤에도 남아 있음 |
|---|---|
| ![](screenshots/local-4-deleted.jpg) | ![](screenshots/local-5-after-restart.jpg) |

- DB 파일을 직접 열어 보면 할 일 내용은 `v1:...` 암호문으로만 들어 있습니다: [local-6-db-encrypted.txt](screenshots/local-6-db-encrypted.txt)

### 2단계: 클라우드 DB (Supabase)

| schema.sql 실행 | SQLite → Supabase 옮기기 |
|---|---|
| ![](screenshots/supabase-1-schema-success.png) | ![](screenshots/supabase-2-migrate.png) |

| 추가 + 1시간 이내 깜박임 | 손글씨로 써지는 중 | 완료 + 콘페티 |
|---|---|---|
| ![](screenshots/supabase-3-added-blink.png) | ![](screenshots/supabase-3b-handwriting.png) | ![](screenshots/supabase-4-complete-confetti.png) |

| 삭제 ("교안 초안 작성하기" 지움) | 서버를 껐다 켠 뒤에도 남아 있음 |
|---|---|
| ![](screenshots/supabase-5-deleted.png) | ![](screenshots/supabase-6-after-restart.png) |

- 서버 재시작 기록: [supabase-restart-log.txt](screenshots/supabase-restart-log.txt)
- 로그인하지 않고 Supabase에 직접 요청하면 `401 permission denied`: [supabase-0-anon-blocked.txt](screenshots/supabase-0-anon-blocked.txt)
- 공개 저장소라서 화면의 이메일과 이름은 회색으로 가렸습니다.

### RLS: 내 할 일만 보인다

| B로 가입: 빈 목록 | B가 자기 할 일 추가 | 다시 A로 로그인: B의 할 일 없음 |
|---|---|---|
| ![](screenshots/rls-1-B-empty.png) | ![](screenshots/rls-2-B-adds-own.png) | ![](screenshots/rls-3-A-cannot-see-B.png) |

## 확인 기록

<!-- 시윤이 직접 쓴 문장입니다 -->

- **클라우드 전환:** 웹앱 아래 상태줄이 "저장소: Supabase · 클라우드"로 바뀌었고, 옮기기 도구가 "3개를 옮겼습니다"라고 알려 줬으며, 서버를 껐다 켠 뒤에도 할 일이 그대로 남아 있는 것을 확인했다.
- **RLS:** 강력 새로고침(Ctrl+F5) 후 B로 로그인했다가 로그아웃하고 A로 다시 로그인하면 B의 할 일 목록은 전혀 보이지 않았다. 반대로 A에서 B로 바꿔도 마찬가지였고, 상대의 할 일이 0.1초쯤 보였다 사라지던 현상(시행착오 12)도 양쪽 모두 사라진 것을 확인했다.

## 보안

### SQL Injection 방지 (PRD 6장)

1. SQLite는 모든 SQL을 `db.prepare()`로 미리 준비하고, 사용자 입력은 `?` 자리에 값으로만 넘깁니다. 입력을 SQL 문장에 이어 붙이는 코드는 없습니다.
2. Supabase는 SQL을 직접 쓰지 않고 REST API(PostgREST)로만 요청합니다.
3. 백엔드에서 입력을 다시 검사합니다. 할 일은 1~200자, 마감일은 실제 있는 날짜, 마감 시각은 `00:00~23:59`, 주소의 id는 숫자만 받습니다.
4. JSON 형식 요청만 받고, 요청 크기를 10KB로 제한합니다.
5. 테스트에서 `' OR '1'='1`, `'); DROP TABLE todos; --` 같은 공격 문자열을 넣어도 글자 그대로 저장될 뿐 테이블이 멀쩡한지 확인합니다.

### 개인정보와 키 (PRD 7장)

| 항목 | 어떻게 지켰나 |
|---|---|
| 암호화 | 할 일 내용·이름·생년월일은 AES-256-GCM으로 암호화해서 저장합니다. 키는 `.env`에만 있어서, DB나 Supabase만 봐서는 내용을 읽을 수 없습니다 |
| 타협 지점 | 마감일·마감 시각·완료 여부는 정렬과 "오늘 마감" 판단을 위해 암호화하지 않습니다 (PRD 7-2) |
| RLS | `todos`, `profiles` 모두 `(select auth.uid()) = user_id`인 행만 읽기·쓰기 가능. 로그인 안 한 요청(anon)은 권한 자체를 회수 |
| 키 관리 | 키는 `.env`에만 두고 `.gitignore`로 제외. 화면(브라우저)에는 키를 보내지 않음. 관리자 키(`service_role`, `sb_secret_`)를 넣으면 서버가 시작을 거부 |
| 로그인 토큰 | HttpOnly·SameSite=Strict 쿠키에 보관해서 화면의 스크립트가 읽을 수 없음 |
| 로그 | 서버 로그에 할 일 내용이나 개인정보를 남기지 않음 |

## 폴더 구조

| 경로 | 하는 일 |
|---|---|
| `server.js` | 백엔드: 화면 파일 제공, REST API, 저장소(SQLite/Supabase), 회원, 암호화 |
| `public/` | 프론트엔드: 화면, 손글씨 엔진(`stroke-engine.js`, `handwriting.js`), 콘페티, PWA 파일 |
| `supabase/schema.sql` | Supabase 표, RLS 정책, 트리거, 탈퇴 함수 |
| `tools/` | 옮기기(`migrate`), 암호화 키 교체(`rotate-key`), 아이콘 만들기(`icons`) |
| `test/` | 테스트 |
| `docs/devlog.md` | 시행착오 기록 |
| `screenshots/` | 작동 화면 |

## API

| 요청 | 하는 일 |
|---|---|
| `GET /api/todos` | 내 할 일 목록 |
| `POST /api/todos` `{ "title": "...", "dueDate": "2026-12-21", "dueTime": "21:00" }` | 추가 |
| `PATCH /api/todos/:id` `{ "done": true }` | 완료 / 완료 취소 |
| `DELETE /api/todos/:id` | 삭제 |
| `POST /api/auth/signup` · `/login` · `/logout` | 회원가입 · 로그인 · 로그아웃 (Supabase 모드) |
| `GET /api/me` · `DELETE /api/me` | 내 정보 · 회원 탈퇴 |

## 휴대폰·태블릿에서 쓰기

기본 설정은 이 노트북에서만 열립니다. 다른 기기에서 쓰고 PWA로 설치하려면 HTTPS 주소가 필요하므로, 터널링 도구(예: Cloudflare Tunnel)로 `http://localhost:3000`에 https 주소를 붙여 접속합니다.
