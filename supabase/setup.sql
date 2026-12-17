-- =====================================================================
-- $calley Cat: database setup for Supabase
--
-- Run this once in the Supabase dashboard: SQL Editor > New query >
-- paste this whole file > Run. It is safe to run again later: it only
-- creates what is missing and refreshes the security rules.
--
-- What it sets up
--   * tables for teams, team codes, members, tasks (the Bible) and proof uploads
--   * row level security, so each person only reaches what they should
--   * server-side checks for team codes and the HQ password (nothing secret
--     is ever sent to the browser)
--   * a "proofs" storage bucket for photos and videos
--   * live updates for the feed and leaderboard
--
-- The starting HQ password is CIA2026. Change it in the app (HQ > Password)
-- as soon as you have signed in for the first time.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- One row holding the HQ password (stored as a salted hash, never as text).
create table if not exists public.config (
  id      boolean primary key default true check (id),
  hq_hash text not null
);

-- People who have unlocked HQ on this device right now.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  since   timestamptz not null default now()
);

create table if not exists public.teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null default '' check (char_length(name) <= 40),
  claimed    boolean not null default false,
  created_at timestamptz not null default now()
);

-- Team codes live apart from the teams table so they are never exposed.
create table if not exists public.team_codes (
  team_id uuid primary key references public.teams (id) on delete cascade,
  code    text not null unique
);

-- Which team each device belongs to.
create table if not exists public.members (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  team_id   uuid not null references public.teams (id) on delete cascade,
  joined_at timestamptz not null default now()
);

-- The Bible: the master task list.
create table if not exists public.tasks (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 1 and 120),
  points     int  not null check (points between 1 and 25000),
  sort_order bigint not null default (extract(epoch from clock_timestamp()) * 1000)::bigint,
  created_at timestamptz not null default now(),
  -- optional group heading for the task; empty means "Other"
  category   text not null default '' check (char_length(category) <= 30)
);

-- Projects set up with the older 1,000-point ceiling get the 25,000 one here (safe to repeat).
alter table public.tasks drop constraint if exists tasks_points_check;
alter table public.tasks add constraint tasks_points_check check (points between 1 and 25000);

-- Projects set up before categories existed get the column here (no-op otherwise).
alter table public.tasks
  add column if not exists category text not null default '' check (char_length(category) <= 30);

-- One proof upload (photo or video) per team per task. A task counts for
-- points as long as it has a row here.
create table if not exists public.completions (
  id        uuid primary key default gen_random_uuid(),
  team_id   uuid not null references public.teams (id) on delete cascade,
  task_id   uuid not null references public.tasks (id) on delete cascade,
  posted_by uuid default auth.uid(),
  path      text not null check (path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  kind      text not null check (kind in ('image', 'video')),
  posted_at timestamptz not null default now(),
  unique (team_id, task_id),
  -- a team can only point at files inside its own folder
  check (left(path, 36) = team_id::text)
);

-- Failed code and password tries, used to slow down guessing.
create table if not exists public.attempts (
  id      bigserial primary key,
  user_id uuid not null,
  kind    text not null,
  at      timestamptz not null default now()
);
create index if not exists attempts_lookup on public.attempts (user_id, kind, at);

-- The posting time is always set by the server, never by the browser.
create or replace function public.touch_posted_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.posted_at := now();
  return new;
end $$;

drop trigger if exists completions_touch on public.completions;
create trigger completions_touch
  before insert or update on public.completions
  for each row execute function public.touch_posted_at();

-- ---------------------------------------------------------------------
-- Who is who (used by the security rules below)
-- ---------------------------------------------------------------------

create or replace function public.my_team() returns uuid
language sql stable security definer set search_path = '' as $$
  select m.team_id from public.members m where m.user_id = auth.uid()
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.user_id = auth.uid())
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid())
$$;

-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------

alter table public.config      enable row level security;
alter table public.admins      enable row level security;
alter table public.teams       enable row level security;
alter table public.team_codes  enable row level security;
alter table public.members     enable row level security;
alter table public.tasks       enable row level security;
alter table public.completions enable row level security;
alter table public.attempts    enable row level security;

-- These four have no policies at all and no direct access: only the
-- functions further down can touch them.
revoke all on public.config, public.admins, public.team_codes, public.attempts
  from anon, authenticated;

-- Nobody writes these directly; changes go through the functions below.
revoke insert, update, delete on public.teams, public.members from anon, authenticated;
revoke all on public.teams, public.members, public.tasks, public.completions from anon;

-- Newer Supabase projects give the API roles no table rights by default, so say
-- exactly what signed-in people (anonymous devices included) may do. Row level
-- security below still decides which rows each person can see or change.
grant select on public.tasks, public.completions, public.teams, public.members to authenticated;
grant insert, update, delete on public.tasks, public.completions to authenticated;

drop policy if exists "see own membership" on public.members;
create policy "see own membership" on public.members
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "see teams" on public.teams;
create policy "see teams" on public.teams
  for select to authenticated
  using ((claimed and public.is_member()) or public.is_admin());

drop policy if exists "see tasks" on public.tasks;
create policy "see tasks" on public.tasks
  for select to authenticated using (public.is_member() or public.is_admin());

drop policy if exists "admin adds tasks" on public.tasks;
create policy "admin adds tasks" on public.tasks
  for insert to authenticated with check (public.is_admin());

drop policy if exists "admin edits tasks" on public.tasks;
create policy "admin edits tasks" on public.tasks
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admin deletes tasks" on public.tasks;
create policy "admin deletes tasks" on public.tasks
  for delete to authenticated using (public.is_admin());

drop policy if exists "see proof" on public.completions;
create policy "see proof" on public.completions
  for select to authenticated using (public.is_member() or public.is_admin());

drop policy if exists "team adds proof" on public.completions;
create policy "team adds proof" on public.completions
  for insert to authenticated with check (team_id = public.my_team());

drop policy if exists "team swaps proof" on public.completions;
create policy "team swaps proof" on public.completions
  for update to authenticated
  using (team_id = public.my_team()) with check (team_id = public.my_team());

drop policy if exists "team or admin removes proof" on public.completions;
create policy "team or admin removes proof" on public.completions
  for delete to authenticated using (team_id = public.my_team() or public.is_admin());

-- ---------------------------------------------------------------------
-- Functions the app calls (these run with full rights and do their own checks)
-- ---------------------------------------------------------------------

-- Slows down guessing: too many recent failures and the call is refused.
create or replace function public.check_throttle(p_kind text, p_max int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  delete from public.attempts where at < now() - interval '1 day';
  if (select count(*) from public.attempts a
       where a.user_id = auth.uid() and a.kind = p_kind
         and a.at > now() - interval '15 minutes') >= p_max then
    raise exception 'too_many_attempts';
  end if;
end $$;

-- Join a team with its code. A brand new code needs a team name the first
-- time; the app asks for one when this returns status 'needs_name'.
create or replace function public.join_team(p_code text, p_name text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare
  t  public.teams;
  nm text := nullif(btrim(coalesce(p_name, '')), '');
begin
  perform public.check_throttle('join', 10);

  select tm.* into t
    from public.teams tm
    join public.team_codes c on c.team_id = tm.id
   where regexp_replace(c.code, '-', '', 'g') = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));

  if not found then
    insert into public.attempts (user_id, kind) values (auth.uid(), 'join');
    return json_build_object('status', 'invalid');
  end if;

  if not t.claimed then
    if nm is null then
      return json_build_object('status', 'needs_name');
    end if;
    update public.teams set name = left(nm, 40), claimed = true where id = t.id and not claimed;
    select * into t from public.teams where id = t.id;
  end if;

  insert into public.members (user_id, team_id) values (auth.uid(), t.id)
    on conflict (user_id) do update set team_id = excluded.team_id, joined_at = now();

  return json_build_object('status', 'joined', 'team_id', t.id, 'name', t.name);
end $$;

create or replace function public.leave_team() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.members where user_id = auth.uid();
end $$;

-- Unlock HQ with the password.
create or replace function public.hq_unlock(p_password text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  perform public.check_throttle('hq', 8);
  select c.hq_hash into h from public.config c where c.id;
  if h is not null and extensions.crypt(coalesce(p_password, ''), h) = h then
    insert into public.admins (user_id) values (auth.uid()) on conflict do nothing;
    return true;
  end if;
  insert into public.attempts (user_id, kind) values (auth.uid(), 'hq');
  return false;
end $$;

create or replace function public.hq_lock() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.admins where user_id = auth.uid();
end $$;

-- Change the HQ password. Everyone else who had HQ open is locked out.
create or replace function public.hq_set_password(p_current text, p_new text) returns text
language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  if not public.is_admin() then
    raise exception 'not_admin';
  end if;
  perform public.check_throttle('hq', 8);
  select c.hq_hash into h from public.config c where c.id;
  if h is null or extensions.crypt(coalesce(p_current, ''), h) <> h then
    insert into public.attempts (user_id, kind) values (auth.uid(), 'hq');
    return 'wrong_current';
  end if;
  if char_length(coalesce(p_new, '')) < 6 then
    return 'too_short';
  end if;
  update public.config set hq_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id;
  delete from public.admins where user_id <> auth.uid();
  return 'ok';
end $$;

-- Make a new team code (HQ only). The team is created empty and unclaimed.
create or replace function public.admin_mint_code() returns text
language plpgsql security definer set search_path = '' as $$
declare
  alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  c   text;
  tid uuid;
  i   int;
begin
  if not public.is_admin() then
    raise exception 'not_admin';
  end if;
  loop
    c := 'SPOKE-';
    for i in 1..6 loop
      c := c || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % length(alphabet)), 1);
      if i = 3 then c := c || '-'; end if;
    end loop;
    exit when not exists (select 1 from public.team_codes tc where tc.code = c);
  end loop;
  insert into public.teams default values returning id into tid;
  insert into public.team_codes (team_id, code) values (tid, c);
  return c;
end $$;

-- Every team with its code (HQ only).
create or replace function public.admin_list_teams()
returns table (team_id uuid, name text, claimed boolean, code text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'not_admin';
  end if;
  return query
    select t.id, t.name, t.claimed, c.code, t.created_at
      from public.teams t
      join public.team_codes c on c.team_id = t.id
     order by t.created_at desc;
end $$;

-- Delete a team, its code, its members and its proof rows (HQ only).
-- The app removes the uploaded files from storage just before calling this.
create or replace function public.admin_delete_team(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'not_admin';
  end if;
  delete from public.teams where id = p_team;
end $$;

-- Lock the functions down to signed-in people (anonymous visitors included,
-- since the app signs each device in anonymously) and keep the helper private.
revoke all on function public.check_throttle(text, int) from public, anon, authenticated;
revoke all on function public.touch_posted_at() from public, anon, authenticated;

revoke all on function
  public.my_team(), public.is_member(), public.is_admin(),
  public.join_team(text, text), public.leave_team(),
  public.hq_unlock(text), public.hq_lock(), public.hq_set_password(text, text),
  public.admin_mint_code(), public.admin_list_teams(), public.admin_delete_team(uuid)
  from public, anon;

grant execute on function
  public.my_team(), public.is_member(), public.is_admin(),
  public.join_team(text, text), public.leave_team(),
  public.hq_unlock(text), public.hq_lock(), public.hq_set_password(text, text),
  public.admin_mint_code(), public.admin_list_teams(), public.admin_delete_team(uuid)
  to authenticated;

-- ---------------------------------------------------------------------
-- Storage: photos and videos
-- ---------------------------------------------------------------------

-- 50 MB per file matches the Supabase free plan. On a paid plan you can
-- raise the global limit in Storage settings, then raise this number.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proofs', 'proofs', true, 52428800,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif',
              'video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/3gpp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Files are stored under <team id>/<file name>. A team can only add, replace
-- and remove files inside its own folder; HQ can remove anyone's.
drop policy if exists "proofs: members read" on storage.objects;
create policy "proofs: members read" on storage.objects
  for select to authenticated
  using (bucket_id = 'proofs' and (public.is_member() or public.is_admin()));

drop policy if exists "proofs: team uploads" on storage.objects;
create policy "proofs: team uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = public.my_team()::text);

drop policy if exists "proofs: team replaces" on storage.objects;
create policy "proofs: team replaces" on storage.objects
  for update to authenticated
  using (bucket_id = 'proofs' and (storage.foldername(name))[1] = public.my_team()::text)
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = public.my_team()::text);

drop policy if exists "proofs: team or HQ removes" on storage.objects;
create policy "proofs: team or HQ removes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'proofs'
         and ((storage.foldername(name))[1] = public.my_team()::text or public.is_admin()));

-- ---------------------------------------------------------------------
-- Live updates for the feed, leaderboard and task list
-- ---------------------------------------------------------------------

do $$
declare tbl text;
begin
  foreach tbl in array array['completions', 'teams', 'tasks'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = tbl) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Starting data
-- ---------------------------------------------------------------------

-- HQ password: CIA2026 (change it in the app: HQ > Password).
insert into public.config (id, hq_hash)
values (true, extensions.crypt('CIA2026', extensions.gen_salt('bf')))
on conflict (id) do nothing;

-- Placeholder tasks so the app is not empty. Edit or delete them in HQ > Bible.
insert into public.tasks (title, points, sort_order, category)
select v.title, v.points, v.ord, v.category
  from (values
    ('Team photo with every bike in the crew', 10, 1, 'Team'),
    ('Fix a flat tire by the side of the road', 15, 2, 'Repairs'),
    ('Ride 20 miles together in one day', 25, 3, 'Riding'),
    ('Get a stranger to sign your zine page', 10, 4, 'Community'),
    ('Visit a local bike shop and learn one repair trick', 15, 5, 'Repairs'),
    ('Ride a hill nobody wanted to climb', 20, 6, 'Riding'),
    ('Make a team patch or sticker and wear it', 20, 7, 'Team'),
    ('Night ride with lights on every bike', 15, 8, 'Riding'),
    ('Pick up trash along your route', 10, 9, 'Community'),
    ('Play a punk song on speaker at a rest stop', 5, 10, 'Team')
  ) as v (title, points, ord, category)
 where not exists (select 1 from public.tasks);
