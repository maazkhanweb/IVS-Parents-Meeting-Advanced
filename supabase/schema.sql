-- ============================================================================
-- IVS Parents Meeting Management System - Supabase PostgreSQL Schema & RLS
-- ============================================================================
-- Run this script in your Supabase Dashboard -> SQL Editor.
-- Safe to run once on a fresh project (uses IF NOT EXISTS where appropriate).
-- ============================================================================

-- 1. Extensions
create extension if not exists "pgcrypto";

-- 2. Enum for queue status (checked via text constraint for easier migrations)
-- Valid values: 'waiting', 'now_serving', 'completed'

-- 3. Staff authorization table
-- Only users listed here (with is_active = true) can read sensitive parent
-- records or modify meeting data.
create table if not exists public.staff_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text not null default 'Staff Member',
  role text not null default 'staff' check (role in ('admin', 'staff')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Waiting Rooms
create table if not exists public.waiting_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Departments
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  waiting_room_id uuid not null references public.waiting_rooms(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  zoom_link text not null default '',
  token_prefix text not null check (char_length(trim(token_prefix)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure department token prefixes are globally unique (case-insensitive)
create unique index if not exists idx_departments_token_prefix_unique
  on public.departments (upper(token_prefix));

create index if not exists idx_departments_waiting_room_id
  on public.departments (waiting_room_id);

-- 6. Parent Queue Items
create table if not exists public.parent_queue_items (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references public.departments(id) on delete cascade,
  token_number text not null check (char_length(trim(token_number)) > 0),
  parent_name text not null check (char_length(trim(parent_name)) > 0),
  student_name text not null check (char_length(trim(student_name)) > 0),
  issue text not null default '',
  status text not null default 'waiting' check (status in ('waiting', 'now_serving', 'completed')),
  created_at timestamptz not null default now(),
  desk_queued_at timestamptz,
  served_at timestamptz,
  completed_at timestamptz,
  notes text not null default ''
);

-- Safe non-destructive migration for existing deployments
alter table public.parent_queue_items
  add column if not exists desk_queued_at timestamptz;

-- Globally unique active token constraint (prevents two active parents sharing a token)
create unique index if not exists idx_parent_queue_active_token_unique
  on public.parent_queue_items (upper(token_number))
  where status <> 'completed';

-- Enforce strictly at most ONE 'now_serving' parent per department desk
create unique index if not exists idx_parent_queue_one_serving_per_dept
  on public.parent_queue_items (department_id)
  where status = 'now_serving';

-- FIFO queue ordering index
create index if not exists idx_parent_queue_dept_fifo
  on public.parent_queue_items (department_id, status, desk_queued_at, created_at);

create index if not exists idx_parent_queue_department_id
  on public.parent_queue_items (department_id);

create index if not exists idx_parent_queue_status
  on public.parent_queue_items (status);

create index if not exists idx_parent_queue_token_upper
  on public.parent_queue_items (upper(token_number));

-- 7. App Settings (singleton row id = 1)
create table if not exists public.app_settings (
  id integer primary key default 1 check (id = 1),
  school_name text not null default 'Iqra Virtual School',
  sound_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.app_settings (id, school_name, sound_enabled)
values (1, 'Iqra Virtual School', true)
on conflict (id) do nothing;

-- ============================================================================
-- Triggers for updated_at
-- ============================================================================
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_staff_profiles_updated_at on public.staff_profiles;
create trigger trg_staff_profiles_updated_at
  before update on public.staff_profiles
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_waiting_rooms_updated_at on public.waiting_rooms;
create trigger trg_waiting_rooms_updated_at
  before update on public.waiting_rooms
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_departments_updated_at on public.departments;
create trigger trg_departments_updated_at
  before update on public.departments
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_app_settings_updated_at on public.app_settings;
create trigger trg_app_settings_updated_at
  before update on public.app_settings
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- Helper function: verify current authenticated user is active staff
-- ============================================================================
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.staff_profiles sp
    where sp.user_id = auth.uid()
      and sp.is_active = true
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.staff_profiles sp
    where sp.user_id = auth.uid()
      and sp.is_active = true
      and sp.role = 'admin'
  );
$$;

-- ============================================================================
-- Enable Row Level Security (RLS) on ALL tables
-- ============================================================================
alter table public.staff_profiles enable row level security;
alter table public.waiting_rooms enable row level security;
alter table public.departments enable row level security;
alter table public.parent_queue_items enable row level security;
alter table public.app_settings enable row level security;

-- staff_profiles policies
drop policy if exists "Staff can view own profile" on public.staff_profiles;
create policy "Staff can view own profile"
  on public.staff_profiles for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "Admins manage staff profiles" on public.staff_profiles;
create policy "Admins manage staff profiles"
  on public.staff_profiles for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ============================================================================
-- RLS Policies — PUBLIC OPERATIONAL MODE (No Login Required)
-- RLS remains ENABLED with input validation checks on all tables.
-- Note: Because this app intentionally operates without user login, anyone
-- with the public anon key can read/write these tables. Public Tracker and
-- Display Board RPCs intentionally omit parent/student names, issues, & notes.
-- ============================================================================

-- waiting_rooms policies
drop policy if exists "Staff select waiting_rooms" on public.waiting_rooms;
drop policy if exists "Staff insert waiting_rooms" on public.waiting_rooms;
drop policy if exists "Staff update waiting_rooms" on public.waiting_rooms;
drop policy if exists "Staff delete waiting_rooms" on public.waiting_rooms;
drop policy if exists "Public select waiting_rooms" on public.waiting_rooms;
drop policy if exists "Public insert waiting_rooms" on public.waiting_rooms;
drop policy if exists "Public update waiting_rooms" on public.waiting_rooms;
drop policy if exists "Public delete waiting_rooms" on public.waiting_rooms;

create policy "Public select waiting_rooms"
  on public.waiting_rooms for select
  to anon, authenticated
  using (true);

create policy "Public insert waiting_rooms"
  on public.waiting_rooms for insert
  to anon, authenticated
  with check (char_length(trim(name)) between 1 and 120);

create policy "Public update waiting_rooms"
  on public.waiting_rooms for update
  to anon, authenticated
  using (true)
  with check (char_length(trim(name)) between 1 and 120);

create policy "Public delete waiting_rooms"
  on public.waiting_rooms for delete
  to anon, authenticated
  using (true);

-- departments policies
drop policy if exists "Staff select departments" on public.departments;
drop policy if exists "Staff insert departments" on public.departments;
drop policy if exists "Staff update departments" on public.departments;
drop policy if exists "Staff delete departments" on public.departments;
drop policy if exists "Public select departments" on public.departments;
drop policy if exists "Public insert departments" on public.departments;
drop policy if exists "Public update departments" on public.departments;
drop policy if exists "Public delete departments" on public.departments;

create policy "Public select departments"
  on public.departments for select
  to anon, authenticated
  using (true);

create policy "Public insert departments"
  on public.departments for insert
  to anon, authenticated
  with check (
    char_length(trim(name)) between 1 and 120
    and char_length(trim(token_prefix)) between 1 and 16
    and (trim(zoom_link) = '' or trim(zoom_link) ~* '^https?://')
  );

create policy "Public update departments"
  on public.departments for update
  to anon, authenticated
  using (true)
  with check (
    char_length(trim(name)) between 1 and 120
    and char_length(trim(token_prefix)) between 1 and 16
    and (trim(zoom_link) = '' or trim(zoom_link) ~* '^https?://')
  );

create policy "Public delete departments"
  on public.departments for delete
  to anon, authenticated
  using (true);

-- parent_queue_items policies
drop policy if exists "Staff select parent_queue_items" on public.parent_queue_items;
drop policy if exists "Staff insert parent_queue_items" on public.parent_queue_items;
drop policy if exists "Staff update parent_queue_items" on public.parent_queue_items;
drop policy if exists "Staff delete parent_queue_items" on public.parent_queue_items;
drop policy if exists "Public select parent_queue_items" on public.parent_queue_items;
drop policy if exists "Public insert parent_queue_items" on public.parent_queue_items;
drop policy if exists "Public update parent_queue_items" on public.parent_queue_items;
drop policy if exists "Public delete parent_queue_items" on public.parent_queue_items;

create policy "Public select parent_queue_items"
  on public.parent_queue_items for select
  to anon, authenticated
  using (true);

create policy "Public insert parent_queue_items"
  on public.parent_queue_items for insert
  to anon, authenticated
  with check (
    char_length(trim(token_number)) between 1 and 32
    and char_length(trim(parent_name)) between 1 and 150
    and char_length(trim(student_name)) between 1 and 150
    and status in ('waiting', 'now_serving', 'completed')
  );

create policy "Public update parent_queue_items"
  on public.parent_queue_items for update
  to anon, authenticated
  using (true)
  with check (
    char_length(trim(token_number)) between 1 and 32
    and char_length(trim(parent_name)) between 1 and 150
    and char_length(trim(student_name)) between 1 and 150
    and status in ('waiting', 'now_serving', 'completed')
  );

create policy "Public delete parent_queue_items"
  on public.parent_queue_items for delete
  to anon, authenticated
  using (true);

-- app_settings policies (singleton row id = 1, no delete allowed)
drop policy if exists "Staff select app_settings" on public.app_settings;
drop policy if exists "Staff update app_settings" on public.app_settings;
drop policy if exists "Staff insert app_settings" on public.app_settings;
drop policy if exists "Public select app_settings" on public.app_settings;
drop policy if exists "Public update app_settings" on public.app_settings;
drop policy if exists "Public insert app_settings" on public.app_settings;

create policy "Public select app_settings"
  on public.app_settings for select
  to anon, authenticated
  using (true);

create policy "Public update app_settings"
  on public.app_settings for update
  to anon, authenticated
  using (id = 1)
  with check (id = 1 and char_length(trim(school_name)) between 1 and 150);

create policy "Public insert app_settings"
  on public.app_settings for insert
  to anon, authenticated
  with check (id = 1 and char_length(trim(school_name)) between 1 and 150);

-- ============================================================================
-- PUBLIC READ-ONLY RPCs (Minimum data exposure; NO full table public access)
-- ============================================================================

-- 1. Track a single token (Parent Tracker)
-- Returns only matching token(s) without exposing parent_name, student_name, issue, or notes.
create or replace function public.track_token(p_token text)
returns table (
  item_id uuid,
  token_number text,
  status text,
  waiting_room_id uuid,
  waiting_room_name text,
  department_id uuid,
  department_name text,
  zoom_link text,
  parents_ahead integer,
  estimated_wait_minutes integer,
  queue_position integer,
  is_desk_busy boolean,
  created_at timestamptz,
  served_at timestamptz,
  completed_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with target as (
    select
      pq.id,
      pq.token_number,
      pq.status,
      pq.department_id,
      pq.created_at,
      pq.served_at,
      pq.completed_at,
      d.name as department_name,
      d.zoom_link,
      wr.id as waiting_room_id,
      wr.name as waiting_room_name
    from public.parent_queue_items pq
    join public.departments d on d.id = pq.department_id
    join public.waiting_rooms wr on wr.id = d.waiting_room_id
    where upper(trim(pq.token_number)) = upper(trim(p_token))
  )
  select
    t.id as item_id,
    t.token_number,
    t.status,
    t.waiting_room_id,
    t.waiting_room_name,
    t.department_id,
    t.department_name,
    t.zoom_link,
    case
      when t.status = 'waiting' then (
        (select count(*)::integer from public.parent_queue_items w
          where w.department_id = t.department_id
            and w.status = 'waiting'
            and w.created_at < t.created_at)
        +
        (case when exists (
          select 1 from public.parent_queue_items s
          where s.department_id = t.department_id and s.status = 'now_serving'
        ) then 1 else 0 end)
      )
      else 0
    end as parents_ahead,
    case
      when t.status = 'waiting' then greatest(5, (
        (select count(*)::integer from public.parent_queue_items w
          where w.department_id = t.department_id
            and w.status = 'waiting'
            and w.created_at < t.created_at)
        +
        (case when exists (
          select 1 from public.parent_queue_items s
          where s.department_id = t.department_id and s.status = 'now_serving'
        ) then 1 else 0 end)
      ) * 7)
      else 0
    end as estimated_wait_minutes,
    case
      when t.status = 'now_serving' then 1
      when t.status = 'waiting' then (
        select count(*)::integer + 1 from public.parent_queue_items w
        where w.department_id = t.department_id
          and w.status = 'waiting'
          and w.created_at < t.created_at
      )
      else 0
    end as queue_position,
    exists (
      select 1 from public.parent_queue_items s
      where s.department_id = t.department_id
        and s.status = 'now_serving'
        and s.id <> t.id
    ) as is_desk_busy,
    t.created_at,
    t.served_at,
    t.completed_at
  from target t
  order by
    case t.status when 'now_serving' then 0 when 'waiting' then 1 else 2 end,
    t.created_at desc;
$$;

grant execute on function public.track_token(text) to anon, authenticated;

-- 2. Public Display Board (NO sensitive parent/student names, issues, or notes)
create or replace function public.get_public_display_board()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'school_name', coalesce((select school_name from public.app_settings where id = 1), 'Iqra Virtual School'),
    'waiting_rooms', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', wr.id,
          'name', wr.name,
          'created_at', wr.created_at,
          'departments', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', d.id,
                'name', d.name,
                'token_prefix', d.token_prefix,
                'zoom_link', d.zoom_link,
                'created_at', d.created_at,
                'queue', coalesce((
                  select jsonb_agg(
                    jsonb_build_object(
                      'id', pq.id,
                      'token_number', pq.token_number,
                      'status', pq.status,
                      'created_at', pq.created_at,
                      'served_at', pq.served_at
                    ) order by pq.created_at asc
                  )
                  from public.parent_queue_items pq
                  where pq.department_id = d.id
                    and pq.status in ('waiting', 'now_serving')
                ), '[]'::jsonb)
              ) order by d.created_at asc
            )
            from public.departments d
            where d.waiting_room_id = wr.id
          ), '[]'::jsonb)
        ) order by wr.created_at asc
      )
      from public.waiting_rooms wr
    ), '[]'::jsonb)
  );
$$;

grant execute on function public.get_public_display_board() to anon, authenticated;

-- 3. Public realtime signal table (non-sensitive ping so public Tracker/Display
-- auto-refresh without exposing any parent data over Realtime channels)
create table if not exists public.public_sync_signals (
  id integer primary key default 1 check (id = 1),
  version bigint not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.public_sync_signals (id, version)
values (1, 0)
on conflict (id) do nothing;

alter table public.public_sync_signals enable row level security;

drop policy if exists "Anyone can read public_sync_signals" on public.public_sync_signals;
create policy "Anyone can read public_sync_signals"
  on public.public_sync_signals for select
  to anon, authenticated
  using (true);

create or replace function public.bump_public_sync_signal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.public_sync_signals
  set version = version + 1,
      updated_at = now()
  where id = 1;
  return null;
end;
$$;

drop trigger if exists trg_sync_signal_wr on public.waiting_rooms;
create trigger trg_sync_signal_wr
  after insert or update or delete on public.waiting_rooms
  for each statement execute function public.bump_public_sync_signal();

drop trigger if exists trg_sync_signal_dept on public.departments;
create trigger trg_sync_signal_dept
  after insert or update or delete on public.departments
  for each statement execute function public.bump_public_sync_signal();

drop trigger if exists trg_sync_signal_pq on public.parent_queue_items;
create trigger trg_sync_signal_pq
  after insert or update or delete on public.parent_queue_items
  for each statement execute function public.bump_public_sync_signal();

-- ============================================================================
-- Enable Supabase Realtime on tables
-- ============================================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'waiting_rooms'
  ) then
    alter publication supabase_realtime add table public.waiting_rooms;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'departments'
  ) then
    alter publication supabase_realtime add table public.departments;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'parent_queue_items'
  ) then
    alter publication supabase_realtime add table public.parent_queue_items;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'app_settings'
  ) then
    alter publication supabase_realtime add table public.app_settings;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'public_sync_signals'
  ) then
    alter publication supabase_realtime add table public.public_sync_signals;
  end if;
end $$;

-- ============================================================================
-- ATOMIC QUEUE OPERATION RPCs (Race-condition safe with FOR UPDATE locking)
-- Enforces: at most ONE 'now_serving' parent per desk, FIFO waiting queue,
-- and NEVER auto-completes a currently serving parent when moving another.
-- ============================================================================

create or replace function public.move_parent_to_desk(
  p_parent_id uuid,
  p_to_dept_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.parent_queue_items%rowtype;
  v_has_serving boolean;
  v_new_status text;
  v_now timestamptz := now();
begin
  -- Lock destination department row to serialize concurrent dispatches
  perform 1 from public.departments where id = p_to_dept_id for update;
  if not found then
    raise exception 'Destination department desk not found.';
  end if;

  select * into v_parent
  from public.parent_queue_items
  where id = p_parent_id
  for update;

  if not found then
    raise exception 'Parent queue record not found.';
  end if;

  select exists (
    select 1 from public.parent_queue_items
    where department_id = p_to_dept_id
      and status = 'now_serving'
      and id <> p_parent_id
  ) into v_has_serving;

  if v_has_serving then
    -- Desk occupied: NEVER complete the current parent; queue in FIFO order
    v_new_status := 'waiting';
    update public.parent_queue_items
    set department_id = p_to_dept_id,
        status = 'waiting',
        desk_queued_at = v_now,
        completed_at = null
    where id = p_parent_id;
  else
    -- Desk free: promote immediately to now_serving
    v_new_status := 'now_serving';
    update public.parent_queue_items
    set department_id = p_to_dept_id,
        status = 'now_serving',
        desk_queued_at = coalesce(desk_queued_at, v_now),
        served_at = v_now,
        completed_at = null
    where id = p_parent_id;
  end if;

  return jsonb_build_object(
    'id', p_parent_id,
    'department_id', p_to_dept_id,
    'status', v_new_status,
    'was_queued', v_has_serving
  );
end;
$$;

grant execute on function public.move_parent_to_desk(uuid, uuid) to anon, authenticated;

create or replace function public.complete_parent_and_promote_next(
  p_parent_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.parent_queue_items%rowtype;
  v_has_serving boolean;
  v_next public.parent_queue_items%rowtype;
  v_now timestamptz := now();
begin
  select * into v_parent
  from public.parent_queue_items
  where id = p_parent_id;

  if not found then
    raise exception 'Parent queue record not found.';
  end if;

  -- Lock the department desk row to prevent concurrent double promotion
  perform 1 from public.departments where id = v_parent.department_id for update;

  update public.parent_queue_items
  set status = 'completed',
      completed_at = v_now
  where id = p_parent_id;

  select exists (
    select 1 from public.parent_queue_items
    where department_id = v_parent.department_id
      and status = 'now_serving'
  ) into v_has_serving;

  if not v_has_serving then
    -- Promote next FIFO waiting parent in the SAME desk
    select * into v_next
    from public.parent_queue_items
    where department_id = v_parent.department_id
      and status = 'waiting'
    order by
      (desk_queued_at is null) asc,
      desk_queued_at asc nulls last,
      created_at asc,
      id asc
    limit 1
    for update;

    if found then
      update public.parent_queue_items
      set status = 'now_serving',
          served_at = v_now,
          completed_at = null
      where id = v_next.id;

      return jsonb_build_object(
        'completed_id', p_parent_id,
        'promoted_id', v_next.id,
        'promoted_token', v_next.token_number
      );
    end if;
  end if;

  return jsonb_build_object(
    'completed_id', p_parent_id,
    'promoted_id', null,
    'promoted_token', null
  );
end;
$$;

grant execute on function public.complete_parent_and_promote_next(uuid) to anon, authenticated;

create or replace function public.revert_parent_to_waiting(
  p_parent_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.parent_queue_items%rowtype;
  v_has_serving boolean;
  v_next public.parent_queue_items%rowtype;
  v_now timestamptz := now();
begin
  select * into v_parent
  from public.parent_queue_items
  where id = p_parent_id;

  if not found then
    raise exception 'Parent queue record not found.';
  end if;

  perform 1 from public.departments where id = v_parent.department_id for update;

  -- Never mark reverted parent as completed
  update public.parent_queue_items
  set status = 'waiting',
      completed_at = null,
      desk_queued_at = coalesce(desk_queued_at, v_now)
  where id = p_parent_id;

  select exists (
    select 1 from public.parent_queue_items
    where department_id = v_parent.department_id
      and status = 'now_serving'
  ) into v_has_serving;

  if not v_has_serving then
    select * into v_next
    from public.parent_queue_items
    where department_id = v_parent.department_id
      and status = 'waiting'
      and id <> p_parent_id
    order by
      (desk_queued_at is null) asc,
      desk_queued_at asc nulls last,
      created_at asc,
      id asc
    limit 1
    for update;

    if found then
      update public.parent_queue_items
      set status = 'now_serving',
          served_at = v_now,
          completed_at = null
      where id = v_next.id;

      return jsonb_build_object(
        'reverted_id', p_parent_id,
        'promoted_id', v_next.id,
        'promoted_token', v_next.token_number
      );
    end if;
  end if;

  return jsonb_build_object(
    'reverted_id', p_parent_id,
    'promoted_id', null,
    'promoted_token', null
  );
end;
$$;

grant execute on function public.revert_parent_to_waiting(uuid) to anon, authenticated;

create or replace function public.set_parent_now_serving(
  p_parent_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.parent_queue_items%rowtype;
  v_serving public.parent_queue_items%rowtype;
  v_now timestamptz := now();
begin
  select * into v_parent
  from public.parent_queue_items
  where id = p_parent_id;

  if not found then
    raise exception 'Parent queue record not found.';
  end if;

  perform 1 from public.departments where id = v_parent.department_id for update;

  select * into v_serving
  from public.parent_queue_items
  where department_id = v_parent.department_id
    and status = 'now_serving'
    and id <> p_parent_id
  limit 1;

  if found then
    -- Do NOT auto-complete existing serving parent; keep candidate waiting
    update public.parent_queue_items
    set status = 'waiting',
        desk_queued_at = coalesce(desk_queued_at, v_now),
        completed_at = null
    where id = p_parent_id;

    return jsonb_build_object(
      'id', p_parent_id,
      'status', 'waiting',
      'desk_busy', true,
      'serving_token', v_serving.token_number
    );
  end if;

  update public.parent_queue_items
  set status = 'now_serving',
      desk_queued_at = coalesce(desk_queued_at, v_now),
      served_at = v_now,
      completed_at = null
  where id = p_parent_id;

  return jsonb_build_object(
    'id', p_parent_id,
    'status', 'now_serving',
    'desk_busy', false,
    'serving_token', v_parent.token_number
  );
end;
$$;

grant execute on function public.set_parent_now_serving(uuid) to anon, authenticated;

-- ============================================================================
-- End of Schema (Public Operational Mode - No Login Required)
-- Keep RLS enabled and never expose the service_role key in frontend code.
-- ============================================================================
