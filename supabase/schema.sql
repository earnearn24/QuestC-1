-- My Todo: Supabase 표·RLS 설정
-- Supabase 대시보드 → SQL Editor → New query 에 이 파일 내용을 통째로 붙여 넣고 Run.
-- 여러 번 실행해도 안전하게 만들었습니다.

-- ============================================================
-- 1. 표 만들기
-- ============================================================

-- 회원 표: Supabase가 관리하는 auth.users(이메일, 비밀번호 해시)와 1:1
create table if not exists public.profiles (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  name_enc       text not null,             -- 이름 (백엔드에서 암호화한 값)
  birth_enc      text not null,             -- 생년월일 (백엔드에서 암호화한 값)
  consent_agreed boolean not null check (consent_agreed),  -- 개인정보 동의(필수)
  consent_at     timestamptz not null default now(),
  created_at     timestamptz not null default now()
);

-- 할 일 표: 회원 1명에 할 일 여러 개 (1:N). 회원 정보는 다시 적지 않고 user_id만 적는다.
create table if not exists public.todos (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title_enc  text not null check (length(title_enc) < 2000),  -- 할 일 (암호문)
  due_date   date,                                             -- 마감일
  done       boolean not null default false,                   -- 완료 여부
  created_at timestamptz not null default now()
);
create index if not exists todos_user_id_idx on public.todos (user_id);
-- (추가 2026-12-15) 마감 시각. 이미 표를 만든 뒤라면 이 줄이 칸만 더한다.
alter table public.todos add column if not exists due_time time;

-- ============================================================
-- 2. RLS: 로그인한 사람은 자기 행만 읽고 쓸 수 있다
-- ============================================================
alter table public.profiles enable row level security;
alter table public.todos enable row level security;

drop policy if exists "내 프로필만 보기" on public.profiles;
create policy "내 프로필만 보기" on public.profiles
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "내 할 일만 보기" on public.todos;
create policy "내 할 일만 보기" on public.todos
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "내 할 일만 추가" on public.todos;
create policy "내 할 일만 추가" on public.todos
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "내 할 일만 수정" on public.todos;
create policy "내 할 일만 수정" on public.todos
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "내 할 일만 삭제" on public.todos;
create policy "내 할 일만 삭제" on public.todos
  for delete to authenticated using ((select auth.uid()) = user_id);

-- 권한: 로그인한 사람(authenticated)에게만 필요한 만큼. 로그인 안 한 사람(anon)은 아무것도 못 한다.
revoke all on public.profiles, public.todos from anon;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.todos to authenticated;

-- ============================================================
-- 3. 회원가입하면 profiles 행을 자동으로 만든다
--    (백엔드가 가입할 때 넘긴 암호문 이름·생년월일을 옮겨 적는다)
-- ============================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.raw_user_meta_data ? 'name_enc' then
    insert into public.profiles (user_id, name_enc, birth_enc, consent_agreed)
    values (
      new.id,
      new.raw_user_meta_data ->> 'name_enc',
      new.raw_user_meta_data ->> 'birth_enc',
      coalesce((new.raw_user_meta_data ->> 'consent_agreed')::boolean, false)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- 4. 회원 탈퇴: 로그인한 사람이 "자기 자신"만 지울 수 있다
--    auth.users 행을 지우면 profiles와 todos도 함께 지워진다(on delete cascade)
-- ============================================================
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from auth.users where id = auth.uid();
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 표 모양을 바꾼 뒤 Supabase API(PostgREST)가 새 칸을 바로 알도록 다시 읽게 한다
notify pgrst, 'reload schema';
