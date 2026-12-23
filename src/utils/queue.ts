import { ParentQueueItem, QueueStatus, WaitingRoom } from '../types';

/**
 * Deterministic FIFO ordering for parents waiting at a department desk.
 * Prioritizes parents explicitly dispatched to the desk queue (`deskQueuedAt`)
 * ordered earliest-first, falling back to `createdAt`.
 */
export function sortWaitingFifo(items: ParentQueueItem[]): ParentQueueItem[] {
  return [...items]
    .filter((q) => q.status === 'waiting')
    .sort((a, b) => {
      const aDispatched = Boolean(a.deskQueuedAt);
      const bDispatched = Boolean(b.deskQueuedAt);

      // Parents explicitly dispatched to the desk queue come before un-dispatched ones
      if (aDispatched !== bDispatched) {
        return aDispatched ? -1 : 1;
      }

      const aTime = new Date(a.deskQueuedAt || a.createdAt).getTime();
      const bTime = new Date(b.deskQueuedAt || b.createdAt).getTime();
      if (aTime !== bTime) {
        return aTime - bTime;
      }

      const aCreated = new Date(a.createdAt).getTime();
      const bCreated = new Date(b.createdAt).getTime();
      if (aCreated !== bCreated) {
        return aCreated - bCreated;
      }

      return a.id.localeCompare(b.id);
    });
}

export function isWaitingAtDesk(item: ParentQueueItem): boolean {
  return item.status === 'waiting' && Boolean(item.deskQueuedAt);
}

export function isWaitingInMainRoom(item: ParentQueueItem): boolean {
  return item.status === 'waiting' && !item.deskQueuedAt;
}

export interface MoveResult {
  waitingRooms: WaitingRoom[];
  assignedStatus: QueueStatus;
  wasQueued: boolean;
}

/**
 * Moves a parent to a destination department desk WITHOUT ever completing
 * the destination desk's currently serving parent.
 * - If destination desk is FREE -> parent becomes `now_serving`.
 * - If destination desk is OCCUPIED -> parent joins desk queue as `waiting` (FIFO).
 */
export function moveParentToDeskLocal(
  waitingRooms: WaitingRoom[],
  fromWaitingRoomId: string,
  fromDeptId: string,
  parentId: string,
  toWaitingRoomId: string,
  toDeptId: string,
  now: string = new Date().toISOString()
): MoveResult {
  const fromRoom = waitingRooms.find((r) => r.id === fromWaitingRoomId);
  const fromDept = fromRoom?.departments.find((d) => d.id === fromDeptId);
  const parentItem = fromDept?.queue.find((q) => q.id === parentId);
  if (!parentItem) {
    return { waitingRooms, assignedStatus: 'waiting', wasQueued: true };
  }

  const toRoom = waitingRooms.find((r) => r.id === toWaitingRoomId);
  const toDept = toRoom?.departments.find((d) => d.id === toDeptId);
  if (!toDept) {
    return { waitingRooms, assignedStatus: 'waiting', wasQueued: true };
  }

  const isDeskOccupied = toDept.queue.some(
    (q) => q.status === 'now_serving' && q.id !== parentId
  );

  const assignedStatus: QueueStatus = isDeskOccupied ? 'waiting' : 'now_serving';
  const movedItem: ParentQueueItem = {
    ...parentItem,
    departmentId: toDeptId,
    status: assignedStatus,
    deskQueuedAt: now,
    servedAt: assignedStatus === 'now_serving' ? now : undefined,
    completedAt: undefined,
  };

  const nextRooms = waitingRooms.map((r) => ({
    ...r,
    departments: r.departments.map((d) => {
      if (r.id === fromWaitingRoomId && d.id === fromDeptId && r.id === toWaitingRoomId && d.id === toDeptId) {
        // Same desk: update in place without touching any other parent
        return {
          ...d,
          queue: d.queue.map((q) => (q.id === parentId ? movedItem : q)),
        };
      }
      if (r.id === fromWaitingRoomId && d.id === fromDeptId) {
        return { ...d, queue: d.queue.filter((q) => q.id !== parentId) };
      }
      if (r.id === toWaitingRoomId && d.id === toDeptId) {
        return { ...d, queue: [...d.queue, movedItem] };
      }
      return d;
    }),
  }));

  return {
    waitingRooms: nextRooms,
    assignedStatus,
    wasQueued: isDeskOccupied,
  };
}

export interface TransitionResult {
  waitingRooms: WaitingRoom[];
  promotedItem: ParentQueueItem | null;
  deskBusy?: boolean;
  servingToken?: string;
}

/**
 * Manually marks ONLY `parentId` as `completed`, then automatically promotes
 * the earliest FIFO waiting parent in the same desk (if no one else is serving).
 */
export function completeParentAndPromoteLocal(
  waitingRooms: WaitingRoom[],
  waitingRoomId: string,
  departmentId: string,
  parentId: string,
  now: string = new Date().toISOString()
): TransitionResult {
  let promotedItem: ParentQueueItem | null = null;

  const nextRooms = waitingRooms.map((r) => {
    if (r.id !== waitingRoomId) return r;
    return {
      ...r,
      departments: r.departments.map((d) => {
        if (d.id !== departmentId) return d;

        const updatedQueue = d.queue.map((item) =>
          item.id === parentId
            ? { ...item, status: 'completed' as QueueStatus, completedAt: now }
            : item
        );

        const hasServing = updatedQueue.some((q) => q.status === 'now_serving');
        if (hasServing) {
          return { ...d, queue: updatedQueue };
        }

        const nextWaiting = sortWaitingFifo(updatedQueue)[0];
        if (!nextWaiting) {
          return { ...d, queue: updatedQueue };
        }

        promotedItem = {
          ...nextWaiting,
          status: 'now_serving',
          servedAt: now,
          completedAt: undefined,
        };

        return {
          ...d,
          queue: updatedQueue.map((q) => (q.id === nextWaiting.id ? promotedItem! : q)),
        };
      }),
    };
  });

  return { waitingRooms: nextRooms, promotedItem };
}

/**
 * Reverts `parentId` back to `waiting` (NEVER `completed`).
 * If the desk now has no active meeting, promotes the next eligible waiting
 * parent (excluding the reverted parent) in FIFO order.
 */
export function revertParentToWaitingLocal(
  waitingRooms: WaitingRoom[],
  waitingRoomId: string,
  departmentId: string,
  parentId: string,
  now: string = new Date().toISOString()
): TransitionResult {
  let promotedItem: ParentQueueItem | null = null;

  const nextRooms = waitingRooms.map((r) => {
    if (r.id !== waitingRoomId) return r;
    return {
      ...r,
      departments: r.departments.map((d) => {
        if (d.id !== departmentId) return d;

        const updatedQueue = d.queue.map((item) =>
          item.id === parentId
            ? {
                ...item,
                status: 'waiting' as QueueStatus,
                completedAt: undefined,
                deskQueuedAt: item.deskQueuedAt || now,
              }
            : item
        );

        const hasServing = updatedQueue.some((q) => q.status === 'now_serving');
        if (hasServing) {
          return { ...d, queue: updatedQueue };
        }

        const eligible = sortWaitingFifo(updatedQueue.filter((q) => q.id !== parentId))[0];
        if (!eligible) {
          return { ...d, queue: updatedQueue };
        }

        promotedItem = {
          ...eligible,
          status: 'now_serving',
          servedAt: now,
          completedAt: undefined,
        };

        return {
          ...d,
          queue: updatedQueue.map((q) => (q.id === eligible.id ? promotedItem! : q)),
        };
      }),
    };
  });

  return { waitingRooms: nextRooms, promotedItem };
}

/**
 * Explicitly tries to set `parentId` to `now_serving`.
 * NEVER auto-completes an existing `now_serving` parent on the same desk!
 */
export function setParentNowServingLocal(
  waitingRooms: WaitingRoom[],
  waitingRoomId: string,
  departmentId: string,
  parentId: string,
  now: string = new Date().toISOString()
): TransitionResult {
  const room = waitingRooms.find((r) => r.id === waitingRoomId);
  const dept = room?.departments.find((d) => d.id === departmentId);
  const existingServing = dept?.queue.find(
    (q) => q.status === 'now_serving' && q.id !== parentId
  );

  if (existingServing) {
    // Desk is occupied: do NOT complete existingServing!
    const nextRooms = waitingRooms.map((r) =>
      r.id !== waitingRoomId
        ? r
        : {
            ...r,
            departments: r.departments.map((d) =>
              d.id !== departmentId
                ? d
                : {
                    ...d,
                    queue: d.queue.map((q) =>
                      q.id === parentId
                        ? {
                            ...q,
                            status: 'waiting' as QueueStatus,
                            deskQueuedAt: q.deskQueuedAt || now,
                            completedAt: undefined,
                          }
                        : q
                    ),
                  }
            ),
          }
    );
    return {
      waitingRooms: nextRooms,
      promotedItem: null,
      deskBusy: true,
      servingToken: existingServing.tokenNumber,
    };
  }

  let promotedItem: ParentQueueItem | null = null;
  const nextRooms = waitingRooms.map((r) =>
    r.id !== waitingRoomId
      ? r
      : {
          ...r,
          departments: r.departments.map((d) =>
            d.id !== departmentId
              ? d
              : {
                  ...d,
                  queue: d.queue.map((q) => {
                    if (q.id !== parentId) return q;
                    promotedItem = {
                      ...q,
                      status: 'now_serving',
                      deskQueuedAt: q.deskQueuedAt || now,
                      servedAt: now,
                      completedAt: undefined,
                    };
                    return promotedItem;
                  }),
                }
          ),
        }
  );

  return { waitingRooms: nextRooms, promotedItem, deskBusy: false };
}
