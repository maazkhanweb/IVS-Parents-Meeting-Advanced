import { DepartmentRoom, ParentQueueItem, WaitingRoom } from '../types';

export interface TokenMatch {
  room: WaitingRoom;
  department: DepartmentRoom;
  item: ParentQueueItem;
}

/**
 * Normalizes a token number for consistent comparison and storage
 */
export function normalizeTokenNumber(token: string): string {
  return (token || '').trim().toUpperCase();
}

/**
 * Extracts base name and trailing number from a department name.
 * e.g. "Accounts 1" -> { base: "ACCOUNTS", numberSuffix: "1" }
 *      "Accounts"   -> { base: "ACCOUNTS", numberSuffix: "" }
 *      "IT Support 2" -> { base: "IT SUPPORT", numberSuffix: "2" }
 */
function splitDepartmentName(deptName: string): { base: string; numberSuffix: string } {
  const clean = (deptName || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const match = clean.match(/^(.*?)\s*(\d+)$/);
  if (match && match[1].trim().length > 0) {
    return {
      base: match[1].trim(),
      numberSuffix: match[2],
    };
  }
  return { base: clean, numberSuffix: '' };
}

/**
 * Derives a clean uppercase base prefix from a department name without trailing numbers.
 */
function getBasePrefix(baseName: string): string {
  if (!baseName) return 'TOK';

  if (baseName.startsWith('ACC')) return 'ACC';
  if (baseName === 'IT' || baseName.startsWith('IT ')) return 'IT';
  if (baseName.startsWith('ACAD')) return 'ACAD';
  if (baseName.startsWith('MAN') || baseName.startsWith('MGT')) return 'MGT';
  if (baseName.startsWith('ADM')) return 'ADM';
  if (baseName.startsWith('FEE')) return 'FEE';
  if (baseName.startsWith('EXAM')) return 'EXAM';
  if (baseName.startsWith('URDU')) return 'URD';
  if (baseName.startsWith('ENG')) return 'ENG';
  if (baseName.startsWith('ISL') || baseName.startsWith('QUR')) return 'ISL';
  if (baseName.startsWith('SCI')) return 'SCI';
  if (baseName.startsWith('MATH')) return 'MATH';

  // Multi-word custom department names -> initials (up to 4 chars)
  const words = baseName.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const initials = words.map((w) => w.replace(/[^A-Z0-9]/g, '')[0] || '').join('').substring(0, 4);
    if (initials.length >= 2) return initials;
  }

  // Single-word custom names -> first 3-4 alphanumeric characters
  return baseName.replace(/[^A-Z0-9]/g, '').substring(0, 4) || 'TOK';
}

/**
 * Derives a clean uppercase prefix from department name, preserving numeric suffixes.
 * Examples:
 *   "Accounts"     -> "ACC"
 *   "Accounts 1"   -> "ACC1"
 *   "Accounts 2"   -> "ACC2"
 *   "IT Support"   -> "IT"
 *   "IT Support 1" -> "IT1"
 *   "Admissions"   -> "ADM"
 *   "Academics"    -> "ACAD"
 *
 * When existingPrefixes is provided, guarantees uniqueness by appending a numeric suffix if needed.
 */
export function getDepartmentPrefix(deptName: string, existingPrefixes?: Iterable<string>): string {
  if (!deptName || !deptName.trim()) {
    return resolveCollision('TOK', existingPrefixes);
  }

  const { base, numberSuffix } = splitDepartmentName(deptName);
  const basePrefix = getBasePrefix(base);
  const candidate = `${basePrefix}${numberSuffix}`.toUpperCase();

  return resolveCollision(candidate, existingPrefixes);
}

/**
 * Ensures a prefix does not collide with any existing prefix in the provided set.
 */
function resolveCollision(candidate: string, existingPrefixes?: Iterable<string>): string {
  if (!existingPrefixes) return candidate;

  const used = new Set<string>();
  for (const p of existingPrefixes) {
    if (p && p.trim()) {
      used.add(p.trim().toUpperCase());
    }
  }

  if (!used.has(candidate)) return candidate;

  // Strip trailing digits to increment cleanly (e.g. ACC -> ACC1 -> ACC2)
  const match = candidate.match(/^(.*?)(\d*)$/);
  const stem = (match && match[1]) || candidate;
  let counter = match && match[2] ? parseInt(match[2], 10) + 1 : 1;
  while (used.has(`${stem}${counter}`)) {
    counter++;
  }
  return `${stem}${counter}`;
}

/**
 * Computes a guaranteed-unique department token prefix across all waiting rooms and departments.
 */
export function getUniqueDepartmentPrefix(
  deptName: string,
  allWaitingRooms: WaitingRoom[],
  excludeDeptId?: string
): string {
  const usedPrefixes: string[] = [];
  for (const room of allWaitingRooms) {
    for (const dept of room.departments) {
      if (excludeDeptId && dept.id === excludeDeptId) continue;
      const prefix = dept.tokenPrefix
        ? dept.tokenPrefix.trim().toUpperCase()
        : getDepartmentPrefix(dept.name, usedPrefixes);
      usedPrefixes.push(prefix);
    }
  }
  return getDepartmentPrefix(deptName, usedPrefixes);
}

/**
 * Returns the effective unique prefix for a specific department.
 */
export function getEffectiveDepartmentPrefix(
  department: DepartmentRoom,
  allWaitingRooms?: WaitingRoom[]
): string {
  if (department.tokenPrefix && department.tokenPrefix.trim()) {
    return department.tokenPrefix.trim().toUpperCase();
  }
  if (allWaitingRooms && allWaitingRooms.length > 0) {
    return getUniqueDepartmentPrefix(department.name, allWaitingRooms, department.id);
  }
  return getDepartmentPrefix(department.name);
}

/**
 * Extracts the trailing numeric sequence from a token number.
 * Correctly handles prefixes containing digits like "ACC1-01" -> 1, "ACC2-05" -> 5.
 */
export function extractTokenSequence(tokenNumber: string, expectedPrefix?: string): number | null {
  const clean = normalizeTokenNumber(tokenNumber);
  if (!clean) return null;

  // Preferred: trailing digits after a hyphen or separator (e.g. ACC1-01 -> 1)
  const hyphenMatch = clean.match(/-(\d+)$/);
  if (hyphenMatch) {
    const n = parseInt(hyphenMatch[1], 10);
    return isNaN(n) ? null : n;
  }

  // If expectedPrefix matches the start, parse the remaining digits
  if (expectedPrefix) {
    const upperPrefix = expectedPrefix.trim().toUpperCase();
    if (clean.startsWith(upperPrefix)) {
      const rest = clean.slice(upperPrefix.length).replace(/^[^0-9]+/, '');
      if (/^\d+$/.test(rest)) {
        const n = parseInt(rest, 10);
        return isNaN(n) ? null : n;
      }
    }
  }

  // Fallback: trailing digits at the very end (e.g. 101 -> 101, A05 -> 5)
  const trailingMatch = clean.match(/(\d+)$/);
  if (trailingMatch) {
    const n = parseInt(trailingMatch[1], 10);
    return isNaN(n) ? null : n;
  }

  return null;
}

/**
 * Calculates the next globally unique available token number for a department.
 * e.g. Accounts   -> ACC-01, ACC-02
 *      Accounts 1 -> ACC1-01, ACC1-02
 *      Accounts 2 -> ACC2-01, ACC2-02
 */
export function getNextTokenNumber(
  department: DepartmentRoom,
  allWaitingRooms?: WaitingRoom[]
): string {
  const prefix = getEffectiveDepartmentPrefix(department, allWaitingRooms);

  const allExistingTokens = new Set<string>();
  let maxNum = 0;

  // Scan the target department queue
  for (const item of department.queue) {
    const normalized = normalizeTokenNumber(item.tokenNumber);
    if (normalized) allExistingTokens.add(normalized);

    const isSamePrefix = normalized.startsWith(`${prefix}-`) || !normalized.includes('-');
    if (isSamePrefix) {
      const num = extractTokenSequence(normalized, prefix);
      if (num !== null && num > maxNum) {
        maxNum = num;
      }
    }
  }

  // Also scan ALL waiting rooms to guarantee global uniqueness
  if (allWaitingRooms) {
    for (const room of allWaitingRooms) {
      for (const dept of room.departments) {
        for (const item of dept.queue) {
          const normalized = normalizeTokenNumber(item.tokenNumber);
          if (normalized) allExistingTokens.add(normalized);

          if (normalized.startsWith(`${prefix}-`)) {
            const num = extractTokenSequence(normalized, prefix);
            if (num !== null && num > maxNum) {
              maxNum = num;
            }
          }
        }
      }
    }
  }

  let nextNum = maxNum + 1;
  let candidate = `${prefix}-${String(nextNum).padStart(2, '0')}`;
  while (allExistingTokens.has(candidate)) {
    nextNum++;
    candidate = `${prefix}-${String(nextNum).padStart(2, '0')}`;
  }

  return candidate;
}

/**
 * Finds ALL occurrences of a token number across all waiting rooms and departments.
 * Never silently stops at the first match so duplicate tokens are surfaced safely.
 */
export function findTokenMatches(waitingRooms: WaitingRoom[], rawToken: string): TokenMatch[] {
  const target = normalizeTokenNumber(rawToken);
  if (!target) return [];

  const matches: TokenMatch[] = [];
  for (const room of waitingRooms) {
    for (const department of room.departments) {
      for (const item of department.queue) {
        if (normalizeTokenNumber(item.tokenNumber) === target) {
          matches.push({ room, department, item });
        }
      }
    }
  }
  return matches;
}

/**
 * Checks if an active (non-completed) parent anywhere in the meeting already uses this token.
 */
export function findActiveTokenCollision(
  waitingRooms: WaitingRoom[],
  rawToken: string,
  excludeParentId?: string
): TokenMatch | null {
  const target = normalizeTokenNumber(rawToken);
  if (!target) return null;

  for (const room of waitingRooms) {
    for (const department of room.departments) {
      for (const item of department.queue) {
        if (excludeParentId && item.id === excludeParentId) continue;
        if (item.status === 'completed') continue;
        if (normalizeTokenNumber(item.tokenNumber) === target) {
          return { room, department, item };
        }
      }
    }
  }
  return null;
}

/**
 * Detects any pre-existing duplicate active tokens across the whole meeting dataset.
 */
export function findDuplicateActiveTokens(waitingRooms: WaitingRoom[]): Map<string, TokenMatch[]> {
  const byToken = new Map<string, TokenMatch[]>();
  for (const room of waitingRooms) {
    for (const department of room.departments) {
      for (const item of department.queue) {
        if (item.status === 'completed') continue;
        const key = normalizeTokenNumber(item.tokenNumber);
        if (!key) continue;
        const existing = byToken.get(key) || [];
        existing.push({ room, department, item });
        byToken.set(key, existing);
      }
    }
  }

  const duplicates = new Map<string, TokenMatch[]>();
  for (const [token, matches] of byToken.entries()) {
    if (matches.length > 1) {
      duplicates.set(token, matches);
    }
  }
  return duplicates;
}

/**
 * Safely masks a parent or student name for unauthenticated public display boards.
 * e.g. "Muhammad Tariq" -> "M*** T***"
 */
export function maskDisplayName(name: string): string {
  if (!name || !name.trim()) return 'Guest';
  return name
    .trim()
    .split(/\s+/)
    .map((part) => (part.length <= 1 ? part : `${part[0]}${'*'.repeat(Math.min(part.length - 1, 3))}`))
    .join(' ');
}

/**
 * Calculates live position and wait estimation for a parent inside their department
 */
export function getQueuePosition(department: DepartmentRoom, tokenIdOrNumber: string): {
  position: number;
  parentsAhead: number;
  status: 'now_serving' | 'waiting' | 'completed' | 'unknown';
  estimatedWaitMinutes: number;
  item: ParentQueueItem | null;
} {
  const normalizedTarget = normalizeTokenNumber(tokenIdOrNumber);
  const item = department.queue.find(
    (q) => q.id === tokenIdOrNumber || normalizeTokenNumber(q.tokenNumber) === normalizedTarget
  );

  if (!item) {
    return {
      position: 0,
      parentsAhead: 0,
      status: 'unknown',
      estimatedWaitMinutes: 0,
      item: null,
    };
  }

  if (item.status === 'now_serving') {
    return {
      position: 1,
      parentsAhead: 0,
      status: 'now_serving',
      estimatedWaitMinutes: 0,
      item,
    };
  }

  if (item.status === 'completed') {
    return {
      position: 0,
      parentsAhead: 0,
      status: 'completed',
      estimatedWaitMinutes: 0,
      item,
    };
  }

  // Waiting list ordered by creation time
  const waitingList = department.queue
    .filter((q) => q.status === 'waiting')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const index = waitingList.findIndex((q) => q.id === item.id);
  const isSomeoneServing = department.queue.some((q) => q.status === 'now_serving');

  const ahead = (index >= 0 ? index : 0) + (isSomeoneServing ? 1 : 0);
  const estimatedWaitMinutes = Math.max(5, ahead * 7);

  return {
    position: index >= 0 ? index + 1 : 1,
    parentsAhead: ahead,
    status: 'waiting',
    estimatedWaitMinutes,
    item,
  };
}

/**
 * Formats a clean WhatsApp / SMS message slip for the parent
 */
export function formatWhatsAppSlip(params: {
  schoolName: string;
  tokenNumber: string;
  parentName: string;
  studentName: string;
  departmentName: string;
  waitingRoomName: string;
  parentsAhead: number;
  estimatedWaitMinutes: number;
  zoomLink?: string;
  issue?: string;
}): string {
  const {
    schoolName,
    tokenNumber,
    parentName,
    studentName,
    departmentName,
    waitingRoomName,
    parentsAhead,
    estimatedWaitMinutes,
    zoomLink,
    issue,
  } = params;

  let msg = `*${schoolName} - Parents Meeting*\n`;
  msg += `----------------------------------------\n`;
  msg += `🎫 *Token Number:* *${tokenNumber}*\n`;
  msg += `👤 *Parent:* ${parentName}\n`;
  msg += `🎓 *Student:* ${studentName}\n`;
  msg += `🏢 *Room / Section:* ${waitingRoomName}\n`;
  msg += `💼 *Department Desk:* ${departmentName}\n`;
  if (issue) {
    msg += `📝 *Agenda / Issue:* ${issue}\n`;
  }
  msg += `----------------------------------------\n`;

  if (parentsAhead === 0) {
    msg += `🟢 *Status:* NOW SERVING (Aap ki baari hai!)\n`;
  } else {
    msg += `⏳ *Status:* WAITING\n`;
    msg += `👥 *Aap ke aage:* ${parentsAhead} parent(s)\n`;
    msg += `⏱️ *Takhmeenan Intezar:* ~${estimatedWaitMinutes} minutes\n`;
  }

  if (zoomLink) {
    msg += `\n🔗 *Meeting Zoom Link:*\n${zoomLink}\n`;
    msg += `_(Barahe karam token screen par call hote hi meeting join karein)_\n`;
  } else {
    msg += `\n_(Zoom link staff jald activate karega)_\n`;
  }

  msg += `----------------------------------------\n`;
  msg += `Iqra Virtual School Parents-Teacher Conference 2026`;

  return msg;
}
