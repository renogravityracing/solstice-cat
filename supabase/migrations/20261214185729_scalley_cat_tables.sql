create extension if not exists pgcrypto with schema extensions;

create table if not exists public.config (
  id      boolean primary key default true check (id),
  hq_hash text not null
);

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

create table if not exists public.team_codes (
  team_id uuid primary key references public.teams (id) on delete cascade,
  code    text not null unique
);

create table if not exists public.members (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  team_id   uuid not null references public.teams (id) on delete cascade,
  joined_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 1 and 120),
  points     int  not null check (points between 1 and 1000),
  sort_order bigint not null default (extract(epoch from clock_timestamp()) * 1000)::bigint,
  created_at timestamptz not null default now()
);

create table if not exists public.completions (
  id        uuid primary key default gen_random_uuid(),
  team_id   uuid not null references public.teams (id) on delete cascade,
  task_id   uuid not null references public.tasks (id) on delete cascade,
  posted_by uuid default auth.uid(),
  path      text not null check (path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  kind      text not null check (kind in ('image', 'video')),
  posted_at timestamptz not null default now(),
  unique (team_id, task_id),
  check (left(path, 36) = team_id::text)
);

create table if not exists public.attempts (
  id      bigserial primary key,
  user_id uuid not null,
  kind    text not null,
  at      timestamptz not null default now()
);
create index if not exists attempts_lookup on public.attempts (user_id, kind, at);

alter table public.config      enable row level security;
alter table public.admins      enable row level security;
alter table public.teams       enable row level security;
alter table public.team_codes  enable row level security;
alter table public.members     enable row level security;
alter table public.tasks       enable row level security;
alter table public.completions enable row level security;
alter table public.attempts    enable row level security;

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
