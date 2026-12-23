import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured, supabaseConfigError, supabaseHost } from '../lib/supabase';
import {
  AppData,
  DepartmentRoom,
  ParentQueueItem,
  QueueStatus,
  TokenLookupResult,
  WaitingRoom,
} from '../types';
import { getDepartmentPrefix, normalizeTokenNumber } from '../utils/token';

export interface MigrationReport {
  roomsCreated: number;
  roomsSkipped: number;
  departmentsCreated: number;
  departmentsSkipped: number;
  parentsCreated: number;
  parentsSkipped: number;
  errors: string[];
}

type DbErrorLike = string | { message?: string; code?: string; details?: string | null; hint?: string | null };

function formatDbError(action: string, error: DbErrorLike): string {
  const message = typeof error === 'string' ? error : error.message || 'Unknown database error';
  const isNetworkFailure = /failed to fetch|networkerror|load failed|enotfound/i.test(message);
  if (isNetworkFailure) {
    const hostInfo = supabaseHost ? `"${supabaseHost}"` : 'configured Supabase URL';
    return `${action}: Cannot reach Supabase host ${hostInfo} (DNS/network failure, typo in VITE_SUPABASE_URL, or paused/deleted project). Check Vercel Environment Variables and Supabase project status.`;
  }
  if (typeof error !== 'string') {
    const meta = [
      error.code ? `code=${error.code}` : '',
      error.details ? error.details : '',
      error.hint ? `hint: ${error.hint}` : '',
    ].filter(Boolean);
    if (meta.length > 0) {
      return `${action}: ${message} (${meta.join(' | ')})`;
    }
  }
  return `${action}: ${message}`;
}

function assertClient() {
  if (supabaseConfigError) {
    throw new Error(supabaseConfigError);
  }
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
  return supabase;
}

function mapQueueRow(row: Record<string, unknown>): ParentQueueItem {
  return {
    id: String(row.id),
    departmentId: row.department_id ? String(row.department_id) : undefined,
    tokenNumber: String(row.token_number),
    parentName: String(row.parent_name ?? ''),
    studentName: String(row.student_name ?? ''),
    issue: row.issue ? String(row.issue) : '',
    status: (row.status as QueueStatus) || 'waiting',
    createdAt: String(row.created_at || new Date().toISOString()),
    deskQueuedAt: row.desk_queued_at ? String(row.desk_queued_at) : undefined,
    servedAt: row.served_at ? String(row.served_at) : undefined,
    completedAt: row.completed_at ? String(row.completed_at) : undefined,
    notes: row.notes ? String(row.notes) : '',
  };
}

/**
 * Hydrate full meeting dataset from Supabase (public operational access).
 */
export async function fetchAppData(): Promise<AppData> {
  const client = assertClient();

  const [roomsRes, deptsRes, queueRes, settingsRes] = await Promise.all([
    client.from('waiting_rooms').select('*').order('created_at', { ascending: true }),
    client.from('departments').select('*').order('created_at', { ascending: true }),
    client.from('parent_queue_items').select('*').order('created_at', { ascending: true }),
    client.from('app_settings').select('*').eq('id', 1).maybeSingle(),
  ]);

  if (roomsRes.error) throw new Error(formatDbError('Failed to load waiting rooms', roomsRes.error));
  if (deptsRes.error) throw new Error(formatDbError('Failed to load departments', deptsRes.error));
  if (queueRes.error) throw new Error(formatDbError('Failed to load parent queue', queueRes.error));
  if (settingsRes.error) throw new Error(formatDbError('Failed to load settings', settingsRes.error));

  const queueByDept = new Map<string, ParentQueueItem[]>();
  for (const row of queueRes.data || []) {
    const deptId = String(row.department_id);
    const list = queueByDept.get(deptId) || [];
    list.push(mapQueueRow(row as Record<string, unknown>));
    queueByDept.set(deptId, list);
  }

  const deptsByRoom = new Map<string, DepartmentRoom[]>();
  for (const row of deptsRes.data || []) {
    const roomId = String(row.waiting_room_id);
    const list = deptsByRoom.get(roomId) || [];
    list.push({
      id: String(row.id),
      waitingRoomId: roomId,
      name: String(row.name),
      tokenPrefix: String(row.token_prefix || getDepartmentPrefix(String(row.name))),
      zoomLink: String(row.zoom_link || ''),
      createdAt: String(row.created_at),
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
      queue: queueByDept.get(String(row.id)) || [],
    });
    deptsByRoom.set(roomId, list);
  }

  const waitingRooms: WaitingRoom[] = (roomsRes.data || []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    createdAt: String(row.created_at),
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    departments: deptsByRoom.get(String(row.id)) || [],
  }));

  return {
    waitingRooms,
    schoolName: settingsRes.data?.school_name || 'Iqra Virtual School',
    soundEnabled:
      typeof settingsRes.data?.sound_enabled === 'boolean'
        ? settingsRes.data.sound_enabled
        : true,
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Public read-only RPC for Display Board (NO sensitive parent names, issues, or notes).
 */
export async function fetchPublicDisplayBoard(): Promise<{
  schoolName: string;
  waitingRooms: WaitingRoom[];
}> {
  const client = assertClient();
  const { data, error } = await client.rpc('get_public_display_board');
  if (error) {
    throw new Error(formatDbError('Failed to load public display board', error));
  }

  const payload = (data || {}) as {
    school_name?: string;
    waiting_rooms?: Array<{
      id: string;
      name: string;
      created_at: string;
      departments?: Array<{
        id: string;
        name: string;
        token_prefix?: string;
        zoom_link?: string;
        created_at: string;
        queue?: Array<{
          id: string;
          token_number: string;
          status: QueueStatus;
          created_at: string;
          served_at?: string | null;
        }>;
      }>;
    }>;
  };

  const waitingRooms: WaitingRoom[] = (payload.waiting_rooms || []).map((wr) => ({
    id: wr.id,
    name: wr.name,
    createdAt: wr.created_at,
    departments: (wr.departments || []).map((d) => ({
      id: d.id,
      waitingRoomId: wr.id,
      name: d.name,
      tokenPrefix: d.token_prefix,
      zoomLink: d.zoom_link || '',
      createdAt: d.created_at,
      queue: (d.queue || []).map((q) => ({
        id: q.id,
        departmentId: d.id,
        tokenNumber: q.token_number,
        parentName: '', // Intentionally omitted on public display board
        studentName: '',
        status: q.status,
        createdAt: q.created_at,
        servedAt: q.served_at || undefined,
      })),
    })),
  }));

  return {
    schoolName: payload.school_name || 'Iqra Virtual School',
    waitingRooms,
  };
}

/**
 * Public read-only RPC for Parent Tracker (returns ONLY matching token(s)).
 */
export async function trackTokenPublic(rawToken: string): Promise<TokenLookupResult[]> {
  const client = assertClient();
  const clean = normalizeTokenNumber(rawToken);
  if (!clean) return [];

  const { data, error } = await client.rpc('track_token', { p_token: clean });
  if (error) {
    throw new Error(formatDbError('Failed to track token', error));
  }

  return (data || []).map((row: Record<string, unknown>) => ({
    itemId: String(row.item_id),
    tokenNumber: String(row.token_number),
    status: (row.status as QueueStatus) || 'waiting',
    waitingRoomId: String(row.waiting_room_id),
    waitingRoomName: String(row.waiting_room_name),
    departmentId: String(row.department_id),
    departmentName: String(row.department_name),
    zoomLink: String(row.zoom_link || ''),
    parentsAhead: Number(row.parents_ahead || 0),
    estimatedWaitMinutes: Number(row.estimated_wait_minutes || 0),
    position: Number(row.queue_position || 0),
    isDeskBusy: Boolean(row.is_desk_busy),
    createdAt: String(row.created_at),
    servedAt: row.served_at ? String(row.served_at) : undefined,
    completedAt: row.completed_at ? String(row.completed_at) : undefined,
  }));
}

/**
 * Waiting Room CRUD
 */
export async function createWaitingRoomDb(name: string): Promise<WaitingRoom> {
  const client = assertClient();
  const { data, error } = await client
    .from('waiting_rooms')
    .insert({ name: name.trim() })
    .select()
    .single();
  if (error) throw new Error(formatDbError('Could not create waiting room', error));
  return {
    id: String(data.id),
    name: String(data.name),
    createdAt: String(data.created_at),
    updatedAt: data.updated_at ? String(data.updated_at) : undefined,
    departments: [],
  };
}

export async function renameWaitingRoomDb(roomId: string, newName: string): Promise<void> {
  const client = assertClient();
  const { error } = await client
    .from('waiting_rooms')
    .update({ name: newName.trim() })
    .eq('id', roomId);
  if (error) throw new Error(formatDbError('Could not rename waiting room', error));
}

export async function deleteWaitingRoomDb(roomId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('waiting_rooms').delete().eq('id', roomId);
  if (error) throw new Error(formatDbError('Could not delete waiting room', error));
}

/**
 * Department CRUD
 */
export async function createDepartmentDb(
  waitingRoomId: string,
  name: string,
  zoomLink: string,
  tokenPrefix: string
): Promise<DepartmentRoom> {
  const client = assertClient();
  const { data, error } = await client
    .from('departments')
    .insert({
      waiting_room_id: waitingRoomId,
      name: name.trim(),
      zoom_link: zoomLink.trim(),
      token_prefix: tokenPrefix.trim().toUpperCase(),
    })
    .select()
    .single();
  if (error) throw new Error(formatDbError('Could not create department', error));
  return {
    id: String(data.id),
    waitingRoomId: String(data.waiting_room_id),
    name: String(data.name),
    tokenPrefix: String(data.token_prefix),
    zoomLink: String(data.zoom_link || ''),
    createdAt: String(data.created_at),
    updatedAt: data.updated_at ? String(data.updated_at) : undefined,
    queue: [],
  };
}

export async function updateDepartmentDb(
  departmentId: string,
  updates: { name?: string; zoomLink?: string; tokenPrefix?: string }
): Promise<void> {
  const client = assertClient();
  const payload: Record<string, unknown> = {};
  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.zoomLink !== undefined) payload.zoom_link = updates.zoomLink.trim();
  if (updates.tokenPrefix !== undefined) payload.token_prefix = updates.tokenPrefix.trim().toUpperCase();

  const { error } = await client.from('departments').update(payload).eq('id', departmentId);
  if (error) throw new Error(formatDbError('Could not update department', error));
}

export async function deleteDepartmentDb(departmentId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('departments').delete().eq('id', departmentId);
  if (error) throw new Error(formatDbError('Could not delete department', error));
}

/**
 * Parent Queue CRUD
 */
export async function addParentDb(
  departmentId: string,
  parentData: Omit<ParentQueueItem, 'id' | 'createdAt'>
): Promise<ParentQueueItem> {
  const client = assertClient();
  const { data, error } = await client
    .from('parent_queue_items')
    .insert({
      department_id: departmentId,
      token_number: normalizeTokenNumber(parentData.tokenNumber),
      parent_name: parentData.parentName.trim(),
      student_name: parentData.studentName.trim(),
      issue: (parentData.issue || '').trim(),
      status: parentData.status || 'waiting',
      notes: (parentData.notes || '').trim(),
    })
    .select()
    .single();
  if (error) {
    if (error.code === '23505') {
      throw new Error(`Token "${normalizeTokenNumber(parentData.tokenNumber)}" is already active in another queue.`);
    }
    throw new Error(formatDbError('Could not add parent', error));
  }
  return mapQueueRow(data as Record<string, unknown>);
}

export interface StatusTransitionResponse {
  promotedId: string | null;
  promotedToken: string | null;
  deskBusy?: boolean;
  servingToken?: string;
}

export async function updateParentStatusDb(
  _departmentId: string,
  parentId: string,
  status: QueueStatus
): Promise<StatusTransitionResponse> {
  const client = assertClient();

  if (status === 'completed') {
    // Manual completion only: completes parentId and atomically promotes next FIFO waiting parent
    const { data, error } = await client.rpc('complete_parent_and_promote_next', {
      p_parent_id: parentId,
    });
    if (error) {
      throw new Error(formatDbError('Could not complete meeting', error));
    }
    const payload = (data || {}) as { promoted_id?: string | null; promoted_token?: string | null };
    return {
      promotedId: payload.promoted_id ?? null,
      promotedToken: payload.promoted_token ?? null,
    };
  }

  if (status === 'waiting') {
    // Reverts parent to waiting (never completed) and promotes next eligible FIFO parent if desk is free
    const { data, error } = await client.rpc('revert_parent_to_waiting', {
      p_parent_id: parentId,
    });
    if (error) {
      throw new Error(formatDbError('Could not revert parent to waiting', error));
    }
    const payload = (data || {}) as { promoted_id?: string | null; promoted_token?: string | null };
    return {
      promotedId: payload.promoted_id ?? null,
      promotedToken: payload.promoted_token ?? null,
    };
  }

  // status === 'now_serving': NEVER auto-completes an existing serving parent on the same desk!
  const { data, error } = await client.rpc('set_parent_now_serving', {
    p_parent_id: parentId,
  });
  if (error) {
    throw new Error(formatDbError('Could not set parent to Now Serving', error));
  }
  const payload = (data || {}) as {
    status?: string;
    desk_busy?: boolean;
    serving_token?: string;
  };
  return {
    promotedId: payload.status === 'now_serving' ? parentId : null,
    promotedToken: payload.status === 'now_serving' ? payload.serving_token ?? null : null,
    deskBusy: Boolean(payload.desk_busy),
    servingToken: payload.serving_token,
  };
}

export async function updateParentDetailsDb(
  parentId: string,
  details: Partial<ParentQueueItem>
): Promise<void> {
  const client = assertClient();
  const payload: Record<string, unknown> = {};
  if (details.tokenNumber !== undefined) payload.token_number = normalizeTokenNumber(details.tokenNumber);
  if (details.parentName !== undefined) payload.parent_name = details.parentName.trim();
  if (details.studentName !== undefined) payload.student_name = details.studentName.trim();
  if (details.issue !== undefined) payload.issue = details.issue.trim();
  if (details.status !== undefined) {
    payload.status = details.status;
    if (details.status === 'now_serving') payload.served_at = new Date().toISOString();
    if (details.status === 'completed') payload.completed_at = new Date().toISOString();
    if (details.status === 'waiting') payload.completed_at = null;
  }
  if (details.notes !== undefined) payload.notes = details.notes.trim();

  const { error } = await client.from('parent_queue_items').update(payload).eq('id', parentId);
  if (error) {
    if (error.code === '23505') {
      throw new Error(`Token "${details.tokenNumber}" is already assigned to another active parent.`);
    }
    throw new Error(formatDbError('Could not update parent details', error));
  }
}

export interface MoveParentResponse {
  id: string;
  departmentId: string;
  status: QueueStatus;
  wasQueued: boolean;
}

export async function moveParentDepartmentDb(
  parentId: string,
  toDeptId: string
): Promise<MoveParentResponse> {
  const client = assertClient();

  // Atomic PostgreSQL RPC: locks desk row, NEVER completes existing now_serving parent,
  // assigns 'now_serving' only if desk is free, otherwise queues as 'waiting' in FIFO order.
  const { data, error } = await client.rpc('move_parent_to_desk', {
    p_parent_id: parentId,
    p_to_dept_id: toDeptId,
  });

  if (error) {
    throw new Error(formatDbError('Could not move parent to department', error));
  }

  const payload = (data || {}) as {
    id?: string;
    department_id?: string;
    status?: QueueStatus;
    was_queued?: boolean;
  };

  return {
    id: payload.id || parentId,
    departmentId: payload.department_id || toDeptId,
    status: payload.status || 'waiting',
    wasQueued: Boolean(payload.was_queued),
  };
}

export async function removeParentDb(parentId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('parent_queue_items').delete().eq('id', parentId);
  if (error) throw new Error(formatDbError('Could not remove parent', error));
}

/**
 * App Settings
 */
export async function updateAppSettingsDb(updates: {
  schoolName?: string;
  soundEnabled?: boolean;
}): Promise<void> {
  const client = assertClient();
  const payload: Record<string, unknown> = { id: 1 };
  if (updates.schoolName !== undefined) payload.school_name = updates.schoolName;
  if (updates.soundEnabled !== undefined) payload.sound_enabled = updates.soundEnabled;

  const { error } = await client.from('app_settings').upsert(payload, { onConflict: 'id' });
  if (error) throw new Error(formatDbError('Could not save settings', error));
}

/**
 * Realtime Subscriptions (public multi-device live sync)
 */
export function subscribeRealtime(
  onDataChange: () => void,
  onStatusChange: (status: 'SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT') => void
): () => void {
  const client = assertClient();

  let timer: ReturnType<typeof setTimeout> | null = null;
  const triggerDebounced = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onDataChange();
    }, 150);
  };

  const channel: RealtimeChannel = client
    .channel('ivs-live-sync')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'waiting_rooms' }, triggerDebounced)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'departments' }, triggerDebounced)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'parent_queue_items' }, triggerDebounced)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, triggerDebounced)
    .subscribe((status) => {
      onStatusChange(status as 'SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT');
    });

  return () => {
    if (timer) clearTimeout(timer);
    client.removeChannel(channel);
  };
}

/**
 * Realtime Subscription for Public Tracker / Display Board (non-sensitive ping only)
 */
export function subscribePublicSyncSignal(
  onChange: () => void,
  onStatusChange?: (status: 'SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT') => void
): () => void {
  const client = assertClient();

  let timer: ReturnType<typeof setTimeout> | null = null;
  const triggerDebounced = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => onChange(), 200);
  };

  const channel = client
    .channel('ivs-public-sync-signal')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'public_sync_signals' },
      triggerDebounced
    )
    .subscribe((status) => {
      onStatusChange?.(status as 'SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT');
    });

  return () => {
    if (timer) clearTimeout(timer);
    client.removeChannel(channel);
  };
}

/**
 * Safely migrate localStorage or JSON backup data into Supabase without overwriting
 * existing cloud records and preventing duplicate imports.
 */
export async function importDataToSupabase(sourceData: AppData): Promise<MigrationReport> {
  const report: MigrationReport = {
    roomsCreated: 0,
    roomsSkipped: 0,
    departmentsCreated: 0,
    departmentsSkipped: 0,
    parentsCreated: 0,
    parentsSkipped: 0,
    errors: [],
  };

  const existing = await fetchAppData();
  const roomByName = new Map<string, WaitingRoom>();
  const usedPrefixes = new Set<string>();
  const existingActiveTokens = new Set<string>();
  const existingParentSignatures = new Set<string>();

  for (const r of existing.waitingRooms) {
    roomByName.set(r.name.trim().toLowerCase(), r);
    for (const d of r.departments) {
      if (d.tokenPrefix) usedPrefixes.add(d.tokenPrefix.trim().toUpperCase());
      for (const p of d.queue) {
        const tok = normalizeTokenNumber(p.tokenNumber);
        if (p.status !== 'completed') existingActiveTokens.add(tok);
        existingParentSignatures.add(
          `${d.name.trim().toLowerCase()}|${tok}|${p.parentName.trim().toLowerCase()}|${p.studentName.trim().toLowerCase()}`
        );
      }
    }
  }

  for (const srcRoom of sourceData.waitingRooms) {
    const roomKey = srcRoom.name.trim().toLowerCase();
    let targetRoom = roomByName.get(roomKey);

    if (!targetRoom) {
      try {
        targetRoom = await createWaitingRoomDb(srcRoom.name);
        roomByName.set(roomKey, targetRoom);
        report.roomsCreated++;
      } catch (err) {
        report.errors.push(`Room "${srcRoom.name}": ${(err as Error).message}`);
        continue;
      }
    } else {
      report.roomsSkipped++;
    }

    const deptByName = new Map<string, DepartmentRoom>();
    for (const d of targetRoom.departments) {
      deptByName.set(d.name.trim().toLowerCase(), d);
    }

    for (const srcDept of srcRoom.departments) {
      const deptKey = srcDept.name.trim().toLowerCase();
      let targetDept = deptByName.get(deptKey);

      if (!targetDept) {
        const prefix = srcDept.tokenPrefix
          ? srcDept.tokenPrefix.trim().toUpperCase()
          : getDepartmentPrefix(srcDept.name, usedPrefixes);
        const safePrefix = usedPrefixes.has(prefix)
          ? getDepartmentPrefix(srcDept.name, usedPrefixes)
          : prefix;
        try {
          targetDept = await createDepartmentDb(
            targetRoom.id,
            srcDept.name,
            srcDept.zoomLink || '',
            safePrefix
          );
          usedPrefixes.add(safePrefix);
          deptByName.set(deptKey, targetDept);
          report.departmentsCreated++;
        } catch (err) {
          report.errors.push(`Department "${srcDept.name}": ${(err as Error).message}`);
          continue;
        }
      } else {
        report.departmentsSkipped++;
      }

      for (const srcParent of srcDept.queue) {
        const normalizedTok = normalizeTokenNumber(srcParent.tokenNumber);
        const sig = `${srcDept.name.trim().toLowerCase()}|${normalizedTok}|${srcParent.parentName.trim().toLowerCase()}|${srcParent.studentName.trim().toLowerCase()}`;

        if (existingParentSignatures.has(sig)) {
          report.parentsSkipped++;
          continue;
        }
        if (srcParent.status !== 'completed' && existingActiveTokens.has(normalizedTok)) {
          report.errors.push(
            `Skipped duplicate active token "${normalizedTok}" for ${srcParent.parentName} (${srcDept.name}).`
          );
          report.parentsSkipped++;
          continue;
        }

        try {
          await addParentDb(targetDept.id, {
            tokenNumber: normalizedTok,
            parentName: srcParent.parentName,
            studentName: srcParent.studentName,
            issue: srcParent.issue || '',
            status: srcParent.status || 'waiting',
            notes: srcParent.notes || '',
          });
          existingParentSignatures.add(sig);
          if (srcParent.status !== 'completed') existingActiveTokens.add(normalizedTok);
          report.parentsCreated++;
        } catch (err) {
          report.errors.push(`Parent "${srcParent.tokenNumber}": ${(err as Error).message}`);
        }
      }
    }
  }

  return report;
}
