import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import {
  AppData,
  DepartmentRoom,
  ParentQueueItem,
  QueueStatus,
  TokenLookupResult,
  WaitingRoom,
} from '../types';
import { getDepartmentPrefix, normalizeTokenNumber } from '../utils/token';

export interface StaffProfile {
  userId: string;
  email: string;
  fullName: string;
  role: 'admin' | 'staff';
  isActive: boolean;
}

export interface MigrationReport {
  roomsCreated: number;
  roomsSkipped: number;
  departmentsCreated: number;
  departmentsSkipped: number;
  parentsCreated: number;
  parentsSkipped: number;
  errors: string[];
}

function assertClient() {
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
    servedAt: row.served_at ? String(row.served_at) : undefined,
    completedAt: row.completed_at ? String(row.completed_at) : undefined,
    notes: row.notes ? String(row.notes) : '',
  };
}

/**
 * Auth helpers
 */
export async function fetchCurrentStaffProfile(): Promise<StaffProfile | null> {
  const client = assertClient();
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) return null;

  const { data, error } = await client
    .from('staff_profiles')
    .select('user_id, email, full_name, role, is_active')
    .eq('user_id', userData.user.id)
    .maybeSingle();

  if (error || !data || !data.is_active) {
    return null;
  }

  return {
    userId: String(data.user_id),
    email: String(data.email || userData.user.email || ''),
    fullName: String(data.full_name || 'Staff Member'),
    role: data.role === 'admin' ? 'admin' : 'staff',
    isActive: Boolean(data.is_active),
  };
}

export async function signInStaff(email: string, password: string): Promise<StaffProfile> {
  const client = assertClient();
  const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) {
    throw new Error(error.message || 'Sign-in failed.');
  }

  const profile = await fetchCurrentStaffProfile();
  if (!profile) {
    await client.auth.signOut();
    throw new Error(
      'Your account is not authorized as active staff. Ask an administrator to add your user to staff_profiles.'
    );
  }
  return profile;
}

export async function signOutStaff(): Promise<void> {
  const client = assertClient();
  await client.auth.signOut();
}

/**
 * Hydrate full meeting dataset (authorized staff only via RLS).
 */
export async function fetchAppData(): Promise<AppData> {
  const client = assertClient();

  const [roomsRes, deptsRes, queueRes, settingsRes] = await Promise.all([
    client.from('waiting_rooms').select('*').order('created_at', { ascending: true }),
    client.from('departments').select('*').order('created_at', { ascending: true }),
    client.from('parent_queue_items').select('*').order('created_at', { ascending: true }),
    client.from('app_settings').select('*').eq('id', 1).maybeSingle(),
  ]);

  if (roomsRes.error) throw new Error(`Failed to load waiting rooms: ${roomsRes.error.message}`);
  if (deptsRes.error) throw new Error(`Failed to load departments: ${deptsRes.error.message}`);
  if (queueRes.error) throw new Error(`Failed to load parent queue: ${queueRes.error.message}`);
  if (settingsRes.error) throw new Error(`Failed to load settings: ${settingsRes.error.message}`);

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
    throw new Error(`Failed to load public display board: ${error.message}`);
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
    throw new Error(`Failed to track token: ${error.message}`);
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
  if (error) throw new Error(`Could not create waiting room: ${error.message}`);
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
  if (error) throw new Error(`Could not rename waiting room: ${error.message}`);
}

export async function deleteWaitingRoomDb(roomId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('waiting_rooms').delete().eq('id', roomId);
  if (error) throw new Error(`Could not delete waiting room: ${error.message}`);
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
  if (error) throw new Error(`Could not create department: ${error.message}`);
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
  if (error) throw new Error(`Could not update department: ${error.message}`);
}

export async function deleteDepartmentDb(departmentId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('departments').delete().eq('id', departmentId);
  if (error) throw new Error(`Could not delete department: ${error.message}`);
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
    throw new Error(`Could not add parent: ${error.message}`);
  }
  return mapQueueRow(data as Record<string, unknown>);
}

export async function updateParentStatusDb(
  departmentId: string,
  parentId: string,
  status: QueueStatus
): Promise<void> {
  const client = assertClient();
  const now = new Date().toISOString();

  // If calling a new parent as now_serving, complete any previously serving parent in the same desk
  if (status === 'now_serving') {
    const { error: demoteErr } = await client
      .from('parent_queue_items')
      .update({ status: 'completed', completed_at: now })
      .eq('department_id', departmentId)
      .eq('status', 'now_serving')
      .neq('id', parentId);
    if (demoteErr) {
      throw new Error(`Could not update current serving parent: ${demoteErr.message}`);
    }
  }

  const payload: Record<string, unknown> = { status };
  if (status === 'now_serving') {
    payload.served_at = now;
    payload.completed_at = null;
  } else if (status === 'completed') {
    payload.completed_at = now;
  } else {
    payload.completed_at = null;
  }

  const { error } = await client.from('parent_queue_items').update(payload).eq('id', parentId);
  if (error) {
    if (error.code === '23505') {
      throw new Error('Cannot re-open this token because another active parent already uses the same token number.');
    }
    throw new Error(`Could not update parent status: ${error.message}`);
  }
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
    throw new Error(`Could not update parent details: ${error.message}`);
  }
}

export async function moveParentDepartmentDb(
  parentId: string,
  toDeptId: string,
  status: QueueStatus = 'now_serving'
): Promise<void> {
  const client = assertClient();
  const now = new Date().toISOString();

  if (status === 'now_serving') {
    await client
      .from('parent_queue_items')
      .update({ status: 'completed', completed_at: now })
      .eq('department_id', toDeptId)
      .eq('status', 'now_serving')
      .neq('id', parentId);
  }

  const { error } = await client
    .from('parent_queue_items')
    .update({
      department_id: toDeptId,
      status,
      served_at: status === 'now_serving' ? now : undefined,
      completed_at: status === 'completed' ? now : null,
    })
    .eq('id', parentId);

  if (error) throw new Error(`Could not move parent to department: ${error.message}`);
}

export async function removeParentDb(parentId: string): Promise<void> {
  const client = assertClient();
  const { error } = await client.from('parent_queue_items').delete().eq('id', parentId);
  if (error) throw new Error(`Could not remove parent: ${error.message}`);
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
  if (error) throw new Error(`Could not save settings: ${error.message}`);
}

/**
 * Realtime Subscriptions (staff full sync)
 */
export function subscribeStaffRealtime(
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
    .channel('ivs-staff-sync')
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
