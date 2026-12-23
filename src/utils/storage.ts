import { AppData, WaitingRoom } from '../types';
import { getDepartmentPrefix } from '../utils/token';

export const STORAGE_KEY = 'ivs_parents_meeting_data_v1';

export const DEFAULT_APP_DATA: AppData = {
  waitingRooms: [],
  soundEnabled: true,
  schoolName: 'Iqra Virtual School',
  lastUpdated: new Date().toISOString(),
};

/**
 * Checks whether any meaningful localStorage data exists (used for migration prompt).
 */
export function hasLocalStorageData(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.waitingRooms) && parsed.waitingRooms.length > 0;
  } catch {
    return false;
  }
}

/**
 * Returns a quick summary of what is currently saved in localStorage.
 */
export function getLocalDataSummary(): { rooms: number; departments: number; parents: number } {
  const data = loadAppData();
  const rooms = data.waitingRooms.length;
  const departments = data.waitingRooms.reduce((acc, r) => acc + r.departments.length, 0);
  const parents = data.waitingRooms.reduce(
    (acc, r) => acc + r.departments.reduce((dAcc, d) => dAcc + d.queue.length, 0),
    0
  );
  return { rooms, departments, parents };
}

/**
 * Load app data from localStorage
 */
export function loadAppData(): AppData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APP_DATA;
    }
    const parsed = JSON.parse(raw);
    return {
      waitingRooms: Array.isArray(parsed.waitingRooms) ? parsed.waitingRooms : [],
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      schoolName: parsed.schoolName || 'Iqra Virtual School',
      lastUpdated: parsed.lastUpdated || new Date().toISOString(),
    };
  } catch (err) {
    console.error('Error loading data from localStorage:', err);
    return DEFAULT_APP_DATA;
  }
}

/**
 * Save app data to localStorage
 */
export function saveAppData(data: AppData): void {
  try {
    const dataToSave: AppData = {
      ...data,
      lastUpdated: new Date().toISOString(),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(dataToSave));
  } catch (err) {
    console.error('Error saving data to localStorage:', err);
  }
}

/**
 * Clear localStorage backup after a confirmed migration (only when user requests)
 */
export function clearLocalStorageData(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.error('Error clearing localStorage:', err);
  }
}

/**
 * Generates an initial starter structure if requested (without fake queue entries)
 */
export function getStarterRooms(): WaitingRoom[] {
  const now = new Date().toISOString();
  const usedPrefixes: string[] = [];
  const makeDept = (id: string, name: string) => {
    const tokenPrefix = getDepartmentPrefix(name, usedPrefixes);
    usedPrefixes.push(tokenPrefix);
    return {
      id,
      name,
      tokenPrefix,
      zoomLink: '',
      createdAt: now,
      queue: [],
    };
  };

  return [
    {
      id: 'wr-1',
      name: 'Waiting Room 1',
      createdAt: now,
      departments: [
        makeDept('dept-acc', 'Accounts'),
        makeDept('dept-it', 'IT Support'),
        makeDept('dept-acad', 'Academics'),
      ],
    },
  ];
}

/**
 * Export data as downloadable JSON file
 */
export function exportDataAsJson(data: AppData): void {
  const jsonStr = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().split('T')[0];
  a.href = url;
  a.download = `ivs-parents-meeting-backup-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
