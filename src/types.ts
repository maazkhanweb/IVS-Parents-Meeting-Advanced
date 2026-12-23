export type QueueStatus = 'waiting' | 'now_serving' | 'completed';

export type ConnectionStatus = 'connected' | 'syncing' | 'offline' | 'error' | 'local';

export interface ParentQueueItem {
  id: string;
  departmentId?: string;
  tokenNumber: string;
  parentName: string;
  studentName: string;
  issue?: string;
  status: QueueStatus;
  createdAt: string;
  deskQueuedAt?: string;
  servedAt?: string;
  completedAt?: string;
  notes?: string;
}

export interface DepartmentRoom {
  id: string;
  waitingRoomId?: string;
  name: string; // e.g. "Accounts", "Accounts 1", "IT Support", "Management", "Academics"
  tokenPrefix?: string; // Unique prefix e.g. "ACC", "ACC1", "ACC2", "IT", "ADM"
  zoomLink: string; // Configured Zoom link
  createdAt: string;
  updatedAt?: string;
  queue: ParentQueueItem[];
}

export interface WaitingRoom {
  id: string;
  name: string; // e.g. "Waiting Room 1", "Waiting Room 2", "Primary Section"
  createdAt: string;
  updatedAt?: string;
  departments: DepartmentRoom[];
}

export interface AppData {
  waitingRooms: WaitingRoom[];
  soundEnabled: boolean;
  schoolName: string;
  lastUpdated: string;
}

export interface TokenLookupResult {
  itemId: string;
  tokenNumber: string;
  status: QueueStatus;
  waitingRoomId: string;
  waitingRoomName: string;
  departmentId: string;
  departmentName: string;
  zoomLink: string;
  parentsAhead: number;
  estimatedWaitMinutes: number;
  position: number;
  isDeskBusy: boolean;
  createdAt: string;
  servedAt?: string;
  completedAt?: string;
  // Populated only for authenticated staff / local mode
  parentName?: string;
  studentName?: string;
  issue?: string;
}
