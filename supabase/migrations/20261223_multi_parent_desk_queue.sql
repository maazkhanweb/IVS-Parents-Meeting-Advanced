-- ============================================================================
-- Migration: 20261223_multi_parent_desk_queue.sql
-- Purpose: Safe, non-destructive migration for FIFO multi-parent desk queues
--          and atomic race-condition-free queue RPCs.
--
-- Safety guarantees:
--   - Does NOT drop or recreate any existing tables.
--   - Does NOT delete or modify any existing parent records.
--   - Does NOT alter any existing RLS policies.
--   - Checks for multiple `now_serving` rows per desk before creating the
--     unique index (aborts cleanly if found so no data is silently altered).
--   - Safe to re-run (uses IF NOT EXISTS / CREATE OR REPLACE).
-- ============================================================================

begin;

-- 1. Pre-flight check: abort cleanly if any desk currently has >1 now_serving row
do $$
declare
  v_conflict_count integer;
  v_dup_tokens integer;
begin
  select count(*) into v_conflict_count
  from (
    select department_id
    from public.parent_queue_items
    where status = 'now_serving'
    group by department_id
    having count(*) > 1
  ) conflicts;

  if v_conflict_count > 0 then
    raise exception
      'Migration aborted: % department desk(s) currently have more than one row with status = ''now_serving''. Resolve them manually before creating idx_parent_queue_one_serving_per_dept.',
      v_conflict_count;
  end if;

  select count(*) into v_dup_tokens
  from (
    select upper(token_number)
    from public.parent_queue_items
    where status <> 'completed'
    group by upper(token_number)
    having count(*) > 1
  ) dups;

  if v_dup_tokens > 0 then
    raise notice
      'Note: % duplicate active token number(s) already exist in parent_queue_items. This migration does NOT modify or delete them, and does NOT alter idx_parent_queue_active_token_unique.',
      v_dup_tokens;
  end if;
end $$;

-- 2. Add nullable desk_queued_at column for deterministic FIFO desk ordering
alter table public.parent_queue_items
  add column if not exists desk_queued_at timestamptz;

-- 3. Enforce strictly at most ONE 'now_serving' parent per department desk
create unique index if not exists idx_parent_queue_one_serving_per_dept
  on public.parent_queue_items (department_id)
  where status = 'now_serving';

-- 4. FIFO queue lookup index
create index if not exists idx_parent_queue_dept_fifo
  on public.parent_queue_items (department_id, status, desk_queued_at, created_at);

-- 5. Atomic RPC: move_parent_to_desk(p_parent_id, p_to_dept_id)
-- Matches frontend call: client.rpc('move_parent_to_desk', { p_parent_id, p_to_dept_id })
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

-- 6. Atomic RPC: complete_parent_and_promote_next(p_parent_id)
-- Matches frontend call: client.rpc('complete_parent_and_promote_next', { p_parent_id })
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

-- 7. Atomic RPC: revert_parent_to_waiting(p_parent_id)
-- Matches frontend call: client.rpc('revert_parent_to_waiting', { p_parent_id })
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

-- 8. Atomic RPC: set_parent_now_serving(p_parent_id)
-- Matches frontend call: client.rpc('set_parent_now_serving', { p_parent_id })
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

commit;
