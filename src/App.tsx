import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  AppData,
  ConnectionStatus,
  DepartmentRoom,
  ParentQueueItem,
  QueueStatus,
  WaitingRoom,
} from './types';
import {
  DEFAULT_APP_DATA,
  exportDataAsJson,
  getStarterRooms,
  hasLocalStorageData,
  loadAppData,
  saveAppData,
} from './utils/storage';
import {
  findActiveTokenCollision,
  findDuplicateActiveTokens,
  getUniqueDepartmentPrefix,
  normalizeTokenNumber,
} from './utils/token';
import { playChime } from './utils/audio';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import {
  addParentDb,
  createDepartmentDb,
  createWaitingRoomDb,
  deleteDepartmentDb,
  deleteWaitingRoomDb,
  fetchAppData,
  fetchCurrentStaffProfile,
  importDataToSupabase,
  moveParentDepartmentDb,
  removeParentDb,
  renameWaitingRoomDb,
  signOutStaff,
  StaffProfile,
  subscribeStaffRealtime,
  updateAppSettingsDb,
  updateDepartmentDb,
  updateParentDetailsDb,
  updateParentStatusDb,
} from './services/database';
import { Header } from './components/Header';
import { Breadcrumb } from './components/Breadcrumb';
import { WaitingRoomsDashboard } from './components/WaitingRoomsDashboard';
import { WaitingRoomDetail } from './components/WaitingRoomDetail';
import { DepartmentRoomDetail } from './components/DepartmentRoomDetail';
import { ParentDisplayView } from './components/ParentDisplayView';
import { ParentTrackerView } from './components/ParentTrackerView';
import { InstructionsModal } from './components/InstructionsModal';
import { AuthModal } from './components/AuthModal';
import { MigrationModal } from './components/MigrationModal';
import { AlertTriangle, ShieldCheck, LogIn, Radio, Tv, RefreshCw, X } from 'lucide-react';

export default function App() {
  const isCloudMode = isSupabaseConfigured;

  // Initial state: never hydrate empty defaults into cloud mode
  const [appData, setAppData] = useState<AppData>(() =>
    isCloudMode ? DEFAULT_APP_DATA : loadAppData()
  );
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(isCloudMode);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(
    isCloudMode ? 'syncing' : 'local'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  // Auth & migration state
  const [staffProfile, setStaffProfile] = useState<StaffProfile | null>(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isMigrationOpen, setIsMigrationOpen] = useState(false);
  const [localDataAvailable, setLocalDataAvailable] = useState<boolean>(() => hasLocalStorageData());

  // Navigation state
  const [activeWaitingRoomId, setActiveWaitingRoomId] = useState<string | null>(null);
  const [activeDepartmentId, setActiveDepartmentId] = useState<string | null>(null);
  const [isPublicDisplay, setIsPublicDisplay] = useState(false);
  const [isParentTracker, setIsParentTracker] = useState(false);
  const [trackingToken, setTrackingToken] = useState('');
  const [isGuideOpen, setIsGuideOpen] = useState(false);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const showToast = useCallback((type: 'error' | 'success', text: string) => {
    setToastMessage({ type, text });
    window.setTimeout(() => {
      setToastMessage((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  // Persist to localStorage ONLY when NOT in cloud mode
  useEffect(() => {
    if (!isCloudMode) {
      saveAppData(appData);
    }
  }, [appData, isCloudMode]);

  // Network online/offline listeners
  useEffect(() => {
    if (!isCloudMode) return;
    const handleOnline = () => {
      setConnectionStatus((prev) => (prev === 'offline' ? 'syncing' : prev));
      if (staffProfile) {
        refreshFromCloud();
      } else {
        setConnectionStatus('connected');
      }
    };
    const handleOffline = () => {
      setConnectionStatus('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if (!navigator.onLine) {
      setConnectionStatus('offline');
    }
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [isCloudMode, staffProfile]);

  // Fetch live data from Supabase (never overwrites with empty data on failure)
  const refreshFromCloud = useCallback(async () => {
    if (!isCloudMode) return;
    if (!navigator.onLine) {
      setConnectionStatus('offline');
      return;
    }
    setConnectionStatus('syncing');
    try {
      const fresh = await fetchAppData();
      if (!isMountedRef.current) return;
      setAppData(fresh);
      setLastSyncedAt(new Date().toISOString());
      setDbError(null);
      setConnectionStatus('connected');
    } catch (err) {
      if (!isMountedRef.current) return;
      setDbError((err as Error).message || 'Failed to synchronize with Supabase.');
      setConnectionStatus('error');
    } finally {
      if (isMountedRef.current) {
        setIsInitialLoading(false);
      }
    }
  }, [isCloudMode]);

  // Initialize Supabase Auth session on mount
  useEffect(() => {
    if (!isCloudMode || !supabase) {
      setIsInitialLoading(false);
      return;
    }

    let cancelled = false;

    const initAuth = async () => {
      try {
        const profile = await fetchCurrentStaffProfile();
        if (cancelled) return;
        setStaffProfile(profile);
        if (profile) {
          await refreshFromCloud();
        } else {
          setConnectionStatus(navigator.onLine ? 'connected' : 'offline');
          setIsInitialLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        setDbError((err as Error).message);
        setConnectionStatus('error');
        setIsInitialLoading(false);
      }
    };

    initAuth();

    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setStaffProfile(null);
        setAppData(DEFAULT_APP_DATA);
        setActiveWaitingRoomId(null);
        setActiveDepartmentId(null);
      }
    });

    return () => {
      cancelled = true;
      authSub.subscription.unsubscribe();
    };
  }, [isCloudMode, refreshFromCloud]);

  // Subscribe to Supabase Realtime when authenticated as staff
  useEffect(() => {
    if (!isCloudMode || !staffProfile) return;

    const unsubscribe = subscribeStaffRealtime(
      () => {
        refreshFromCloud();
      },
      (status) => {
        if (!isMountedRef.current) return;
        if (status === 'SUBSCRIBED') {
          setConnectionStatus(navigator.onLine ? 'connected' : 'offline');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setConnectionStatus(navigator.onLine ? 'error' : 'offline');
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [isCloudMode, staffProfile, refreshFromCloud]);

  // URL Hash handling for direct links (#token=ACC-01, #track, #display)
  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash;
      if (hash.startsWith('#token=')) {
        const token = decodeURIComponent(hash.replace('#token=', '').trim());
        setTrackingToken(token);
        setIsParentTracker(true);
        setIsPublicDisplay(false);
      } else if (hash === '#track') {
        setIsParentTracker(true);
        setIsPublicDisplay(false);
      } else if (hash === '#display') {
        setIsPublicDisplay(true);
        setIsParentTracker(false);
      }
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  // Push history entries so browser back button works smoothly inside the SPA
  useEffect(() => {
    if (isParentTracker) {
      window.history.pushState({ page: 'tracker' }, '');
    } else if (isPublicDisplay) {
      window.history.pushState({ page: 'display' }, '');
    } else if (activeDepartmentId) {
      window.history.pushState({ page: 'department', id: activeDepartmentId }, '');
    } else if (activeWaitingRoomId) {
      window.history.pushState({ page: 'waitingRoom', id: activeWaitingRoomId }, '');
    } else {
      window.history.replaceState({ page: 'home' }, '');
    }
  }, [activeWaitingRoomId, activeDepartmentId, isPublicDisplay, isParentTracker]);

  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const state = e.state as { page?: string } | null;
      const page = state?.page ?? 'home';

      if (page === 'home') {
        setActiveWaitingRoomId(null);
        setActiveDepartmentId(null);
        setIsPublicDisplay(false);
        setIsParentTracker(false);
      } else if (page === 'waitingRoom') {
        setActiveDepartmentId(null);
        setIsPublicDisplay(false);
        setIsParentTracker(false);
      } else if (page === 'department') {
        setIsPublicDisplay(false);
        setIsParentTracker(false);
      } else if (page === 'display' || page === 'tracker') {
        setIsPublicDisplay(false);
        setIsParentTracker(false);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Sync changes from other browser tabs in Local Mode
  useEffect(() => {
    if (isCloudMode) return;
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'ivs_parents_meeting_data_v1' && e.newValue) {
        try {
          const incoming = JSON.parse(e.newValue);
          if (incoming && Array.isArray(incoming.waitingRooms)) {
            setAppData(incoming);
          }
        } catch {
          // Ignore invalid parse
        }
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [isCloudMode]);

  // Clear hash when exiting public views
  const clearHash = () => {
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  };

  // Helper to run cloud writes safely with status updates
  const runCloudMutation = useCallback(
    async <T,>(action: () => Promise<T>, successMsg?: string): Promise<T> => {
      if (!navigator.onLine) {
        setConnectionStatus('offline');
        const offlineErr = new Error('You are offline. Changes were NOT saved to the database.');
        showToast('error', offlineErr.message);
        throw offlineErr;
      }
      setConnectionStatus('syncing');
      try {
        const result = await action();
        await refreshFromCloud();
        if (successMsg) showToast('success', successMsg);
        return result;
      } catch (err) {
        const msg = (err as Error).message || 'Database save failed.';
        setConnectionStatus(navigator.onLine ? 'error' : 'offline');
        setDbError(msg);
        showToast('error', msg);
        throw err;
      }
    },
    [refreshFromCloud, showToast]
  );

  // Audio helper
  const triggerChime = useCallback(() => {
    if (appData.soundEnabled) {
      playChime();
    }
  }, [appData.soundEnabled]);

  // Toggle sound
  const handleToggleSound = async () => {
    const nextValue = !appData.soundEnabled;
    if (isCloudMode && staffProfile) {
      try {
        await runCloudMutation(() => updateAppSettingsDb({ soundEnabled: nextValue }));
      } catch {
        // Error toast already shown
      }
      return;
    }
    setAppData((prev) => ({
      ...prev,
      soundEnabled: nextValue,
    }));
  };

  // Duplicate active tokens warning detector
  const duplicateActiveTokens = findDuplicateActiveTokens(appData.waitingRooms);

  // Find active room & department
  const activeWaitingRoom = appData.waitingRooms.find((r) => r.id === activeWaitingRoomId);
  const activeDepartment = activeWaitingRoom?.departments.find((d) => d.id === activeDepartmentId);

  // Navigation handlers
  const handleGoHome = () => {
    clearHash();
    setActiveWaitingRoomId(null);
    setActiveDepartmentId(null);
    setIsPublicDisplay(false);
    setIsParentTracker(false);
  };

  const handleGoToWaitingRoom = () => {
    clearHash();
    setActiveDepartmentId(null);
    setIsPublicDisplay(false);
    setIsParentTracker(false);
  };

  const handleBack = () => {
    clearHash();
    if (isParentTracker) {
      setIsParentTracker(false);
      return;
    }
    if (isPublicDisplay) {
      setIsPublicDisplay(false);
      return;
    }
    if (activeDepartmentId) {
      setActiveDepartmentId(null);
      return;
    }
    if (activeWaitingRoomId) {
      setActiveWaitingRoomId(null);
    }
  };

  // Waiting Room CRUD
  const handleCreateWaitingRoom = async (name: string) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => createWaitingRoomDb(name), `Waiting room "${name}" created.`);
      return;
    }
    const newRoom: WaitingRoom = {
      id: 'wr-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6),
      name,
      createdAt: new Date().toISOString(),
      departments: [],
    };
    setAppData((prev) => ({
      ...prev,
      waitingRooms: [...prev.waitingRooms, newRoom],
    }));
  };

  const handleRenameWaitingRoom = async (roomId: string, newName: string) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => renameWaitingRoomDb(roomId, newName), 'Waiting room renamed.');
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === roomId ? { ...r, name: newName } : r
      ),
    }));
  };

  const handleDeleteWaitingRoom = async (roomId: string) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => deleteWaitingRoomDb(roomId), 'Waiting room deleted.');
    } else {
      setAppData((prev) => ({
        ...prev,
        waitingRooms: prev.waitingRooms.filter((r) => r.id !== roomId),
      }));
    }
    if (activeWaitingRoomId === roomId) {
      setActiveWaitingRoomId(null);
      setActiveDepartmentId(null);
    }
  };

  // Department CRUD (with guaranteed unique token prefix!)
  const handleCreateDepartment = async (waitingRoomId: string, name: string, zoomLink: string) => {
    const tokenPrefix = getUniqueDepartmentPrefix(name, appData.waitingRooms);
    if (isCloudMode && staffProfile) {
      await runCloudMutation(
        () => createDepartmentDb(waitingRoomId, name, zoomLink, tokenPrefix),
        `Department "${name}" created (Prefix: ${tokenPrefix}).`
      );
      return;
    }
    const newDept: DepartmentRoom = {
      id: 'dept-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6),
      waitingRoomId,
      name,
      tokenPrefix,
      zoomLink,
      createdAt: new Date().toISOString(),
      queue: [],
    };
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === waitingRoomId ? { ...r, departments: [...r.departments, newDept] } : r
      ),
    }));
  };

  const handleRenameDepartment = async (
    waitingRoomId: string,
    departmentId: string,
    newName: string
  ) => {
    const tokenPrefix = getUniqueDepartmentPrefix(newName, appData.waitingRooms, departmentId);
    if (isCloudMode && staffProfile) {
      await runCloudMutation(
        () => updateDepartmentDb(departmentId, { name: newName, tokenPrefix }),
        `Department renamed to "${newName}".`
      );
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === waitingRoomId
          ? {
              ...r,
              departments: r.departments.map((d) =>
                d.id === departmentId ? { ...d, name: newName, tokenPrefix } : d
              ),
            }
          : r
      ),
    }));
  };

  const handleUpdateZoomLink = async (
    waitingRoomId: string,
    departmentId: string,
    zoomLink: string
  ) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(
        () => updateDepartmentDb(departmentId, { zoomLink }),
        'Zoom link saved to cloud.'
      );
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === waitingRoomId
          ? {
              ...r,
              departments: r.departments.map((d) =>
                d.id === departmentId ? { ...d, zoomLink } : d
              ),
            }
          : r
      ),
    }));
  };

  const handleDeleteDepartment = async (waitingRoomId: string, departmentId: string) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => deleteDepartmentDb(departmentId), 'Department deleted.');
    } else {
      setAppData((prev) => ({
        ...prev,
        waitingRooms: prev.waitingRooms.map((r) =>
          r.id === waitingRoomId
            ? { ...r, departments: r.departments.filter((d) => d.id !== departmentId) }
            : r
        ),
      }));
    }
    if (activeDepartmentId === departmentId) {
      setActiveDepartmentId(null);
    }
  };

  // Queue Item CRUD
  const handleAddParentToDepartment = async (
    _waitingRoomId: string,
    departmentId: string,
    parentData: Omit<ParentQueueItem, 'id' | 'createdAt'>
  ): Promise<ParentQueueItem> => {
    const cleanToken = normalizeTokenNumber(parentData.tokenNumber);
    const collision = findActiveTokenCollision(appData.waitingRooms, cleanToken);
    if (collision) {
      throw new Error(
        `Token "${cleanToken}" is already active in ${collision.department.name} (${collision.room.name}).`
      );
    }

    if (isCloudMode && staffProfile) {
      return await runCloudMutation(
        () => addParentDb(departmentId, { ...parentData, tokenNumber: cleanToken }),
        `Token ${cleanToken} saved to cloud.`
      );
    }

    const newItem: ParentQueueItem = {
      ...parentData,
      departmentId,
      tokenNumber: cleanToken,
      id: 'pq-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6),
      createdAt: new Date().toISOString(),
    };

    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) => ({
        ...r,
        departments: r.departments.map((d) =>
          d.id === departmentId ? { ...d, queue: [...d.queue, newItem] } : d
        ),
      })),
    }));

    return newItem;
  };

  const handleAddParent = (
    parentData: Omit<ParentQueueItem, 'id' | 'createdAt'>
  ): Promise<ParentQueueItem> => {
    if (!activeWaitingRoomId || !activeDepartmentId) {
      return Promise.reject(new Error('No active department selected'));
    }
    return handleAddParentToDepartment(activeWaitingRoomId, activeDepartmentId, parentData);
  };

  const handleUpdateParentStatusInRoom = async (
    waitingRoomId: string,
    departmentId: string,
    parentId: string,
    status: QueueStatus
  ) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => updateParentStatusDb(departmentId, parentId, status));
      if (status === 'now_serving') triggerChime();
      return;
    }

    const now = new Date().toISOString();
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === waitingRoomId
          ? {
              ...r,
              departments: r.departments.map((d) => {
                if (d.id !== departmentId) return d;
                return {
                  ...d,
                  queue: d.queue.map((item) => {
                    if (status === 'now_serving' && item.status === 'now_serving' && item.id !== parentId) {
                      return { ...item, status: 'completed' as QueueStatus, completedAt: now };
                    }
                    if (item.id === parentId) {
                      return {
                        ...item,
                        status,
                        servedAt: status === 'now_serving' ? now : item.servedAt,
                        completedAt: status === 'completed' ? now : undefined,
                      };
                    }
                    return item;
                  }),
                };
              }),
            }
          : r
      ),
    }));

    if (status === 'now_serving') triggerChime();
  };

  const handleUpdateParentStatus = (parentId: string, status: QueueStatus) => {
    if (!activeWaitingRoomId || !activeDepartmentId) return;
    handleUpdateParentStatusInRoom(activeWaitingRoomId, activeDepartmentId, parentId, status);
  };

  const handleUpdateParentDetails = async (
    parentId: string,
    details: Partial<ParentQueueItem>
  ) => {
    if (!activeWaitingRoomId || !activeDepartmentId) return;
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => updateParentDetailsDb(parentId, details), 'Parent details updated.');
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === activeWaitingRoomId
          ? {
              ...r,
              departments: r.departments.map((d) =>
                d.id === activeDepartmentId
                  ? {
                      ...d,
                      queue: d.queue.map((item) =>
                        item.id === parentId ? { ...item, ...details } : item
                      ),
                    }
                  : d
              ),
            }
          : r
      ),
    }));
  };

  const handleRemoveParentFromRoom = async (
    waitingRoomId: string,
    departmentId: string,
    parentId: string
  ) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(() => removeParentDb(parentId), 'Parent removed from queue.');
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: prev.waitingRooms.map((r) =>
        r.id === waitingRoomId
          ? {
              ...r,
              departments: r.departments.map((d) =>
                d.id === departmentId
                  ? { ...d, queue: d.queue.filter((p) => p.id !== parentId) }
                  : d
              ),
            }
          : r
      ),
    }));
  };

  const handleRemoveParent = (parentId: string) => {
    if (!activeWaitingRoomId || !activeDepartmentId) return;
    handleRemoveParentFromRoom(activeWaitingRoomId, activeDepartmentId, parentId);
  };

  const handleMoveParentToDepartment = (
    waitingRoomId: string,
    departmentId: string,
    parentId: string
  ) => {
    handleUpdateParentStatusInRoom(waitingRoomId, departmentId, parentId, 'now_serving');
  };

  const handleMoveParentGlobal = async (
    fromWaitingRoomId: string,
    fromDeptId: string,
    parentId: string,
    toWaitingRoomId: string,
    toDeptId: string
  ) => {
    if (isCloudMode && staffProfile) {
      await runCloudMutation(
        () => moveParentDepartmentDb(parentId, toDeptId, 'now_serving'),
        'Parent moved to destination desk.'
      );
      triggerChime();
      return;
    }

    const now = new Date().toISOString();
    setAppData((prev) => {
      const fromRoom = prev.waitingRooms.find((r) => r.id === fromWaitingRoomId);
      const fromDept = fromRoom?.departments.find((d) => d.id === fromDeptId);
      const parentItem = fromDept?.queue.find((q) => q.id === parentId);
      if (!parentItem) return prev;

      return {
        ...prev,
        waitingRooms: prev.waitingRooms.map((r) => ({
          ...r,
          departments: r.departments.map((d) => {
            let nextQueue = d.queue;
            if (r.id === fromWaitingRoomId && d.id === fromDeptId) {
              nextQueue = nextQueue.filter((q) => q.id !== parentId);
            }
            if (r.id === toWaitingRoomId && d.id === toDeptId) {
              nextQueue = nextQueue.map((q) =>
                q.status === 'now_serving' && q.id !== parentId
                  ? { ...q, status: 'completed' as QueueStatus, completedAt: now }
                  : q
              );
              nextQueue = [
                ...nextQueue,
                { ...parentItem, departmentId: toDeptId, status: 'now_serving' as QueueStatus, servedAt: now },
              ];
            }
            return { ...d, queue: nextQueue };
          }),
        })),
      };
    });
    triggerChime();
  };

  const handleMoveCrossDepartment = (
    waitingRoomId: string,
    fromDeptId: string,
    parentId: string,
    toDeptId: string
  ) => {
    handleMoveParentGlobal(waitingRoomId, fromDeptId, parentId, waitingRoomId, toDeptId);
  };

  // Backup & Restore
  const handleExportData = () => {
    exportDataAsJson(appData);
  };

  const handleImportData = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (!parsed || !Array.isArray(parsed.waitingRooms)) {
          alert('Invalid backup file format.');
          return;
        }
        if (isCloudMode && staffProfile) {
          setConnectionStatus('syncing');
          const report = await importDataToSupabase(parsed);
          await refreshFromCloud();
          alert(
            `Cloud restore completed!\n\nRooms created: ${report.roomsCreated} (skipped: ${report.roomsSkipped})\nDepartments created: ${report.departmentsCreated} (skipped: ${report.departmentsSkipped})\nParents imported: ${report.parentsCreated} (skipped: ${report.parentsSkipped})` +
              (report.errors.length ? `\n\nWarnings:\n- ${report.errors.slice(0, 5).join('\n- ')}` : '')
          );
        } else {
          setAppData(parsed);
          saveAppData(parsed);
          alert('Data restored successfully!');
        }
      } catch (err) {
        alert(`Failed to restore backup: ${(err as Error).message}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleLoadStarterRooms = async () => {
    const starters = getStarterRooms();
    if (isCloudMode && staffProfile) {
      await runCloudMutation(async () => {
        for (const room of starters) {
          const createdRoom = await createWaitingRoomDb(room.name);
          for (const dept of room.departments) {
            await createDepartmentDb(
              createdRoom.id,
              dept.name,
              dept.zoomLink,
              dept.tokenPrefix || getUniqueDepartmentPrefix(dept.name, appData.waitingRooms)
            );
          }
        }
      }, 'Starter template created in Supabase.');
      return;
    }
    setAppData((prev) => ({
      ...prev,
      waitingRooms: starters,
    }));
  };

  const handleOpenPublicDisplay = (roomId?: string) => {
    if (roomId) setActiveWaitingRoomId(roomId);
    setIsPublicDisplay(true);
  };

  const handleSignOut = async () => {
    try {
      await signOutStaff();
      setStaffProfile(null);
      setAppData(DEFAULT_APP_DATA);
      showToast('success', 'Signed out successfully.');
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  // Public Tracker View (always accessible)
  if (isParentTracker) {
    return (
      <ParentTrackerView
        waitingRooms={appData.waitingRooms}
        schoolName={appData.schoolName}
        onExit={handleBack}
        soundEnabled={appData.soundEnabled}
        onToggleSound={handleToggleSound}
        onCallTokenChime={triggerChime}
        initialTokenNumber={trackingToken}
        usePublicCloudLookup={isCloudMode && !staffProfile}
      />
    );
  }

  // Public Display Board View (always accessible, privacy-safe when anonymous)
  if (isPublicDisplay) {
    return (
      <ParentDisplayView
        waitingRooms={appData.waitingRooms}
        selectedWaitingRoomId={activeWaitingRoomId}
        selectedDepartmentId={activeDepartmentId}
        onExit={handleBack}
        soundEnabled={appData.soundEnabled}
        onToggleSound={handleToggleSound}
        onCallTokenChime={triggerChime}
        isPublicCloudMode={isCloudMode && !staffProfile}
      />
    );
  }

  return (
    <div className="min-h-screen bg-stone-50 flex flex-col font-sans">
      <Header
        soundEnabled={appData.soundEnabled}
        onToggleSound={handleToggleSound}
        onOpenGuide={() => setIsGuideOpen(true)}
        onExportData={handleExportData}
        onImportData={handleImportData}
        onNavigateHome={handleGoHome}
        onOpenParentTracker={() => {
          setTrackingToken('');
          setIsParentTracker(true);
        }}
        isHome={!activeWaitingRoomId && !activeDepartmentId}
        connectionStatus={connectionStatus}
        lastSyncedAt={lastSyncedAt}
        isCloudMode={isCloudMode}
        staffProfile={staffProfile}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onSignOut={handleSignOut}
        hasLocalMigrationData={localDataAvailable}
        onOpenMigration={() => setIsMigrationOpen(true)}
      />

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm">
          <div
            className={`px-4 py-3 rounded-xl shadow-xl border text-xs font-semibold flex items-center gap-2.5 ${
              toastMessage.type === 'error'
                ? 'bg-red-950 text-red-100 border-red-500/60'
                : 'bg-emerald-950 text-emerald-100 border-emerald-500/60'
            }`}
          >
            <span>{toastMessage.text}</span>
            <button
              onClick={() => setToastMessage(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Subtle status banners */}
      {isCloudMode && dbError && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
            <span>
              <strong>Database Error:</strong> {dbError}
            </span>
          </div>
          <button
            onClick={refreshFromCloud}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-100 hover:bg-red-200 text-red-900 font-bold cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {duplicateActiveTokens.size > 0 && (
        <div className="bg-amber-50 border-b border-amber-300 px-4 py-2 text-xs text-amber-950 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0" />
          <span>
            <strong>Duplicate Active Tokens Detected:</strong>{' '}
            {Array.from(duplicateActiveTokens.keys()).join(', ')}. Please edit these tokens in their respective departments so every active parent has a unique token number.
          </span>
        </div>
      )}

      {(!isCloudMode || staffProfile) && (
        <Breadcrumb
          waitingRoomName={activeWaitingRoom?.name}
          departmentName={activeDepartment?.name}
          onGoHome={handleGoHome}
          onGoToWaitingRoom={handleGoToWaitingRoom}
          onBack={handleBack}
        />
      )}

      <main className="flex-1 pb-12">
        {isInitialLoading ? (
          <div className="max-w-md mx-auto mt-20 bg-white rounded-2xl border border-stone-200 p-8 text-center shadow-sm space-y-3">
            <RefreshCw className="w-8 h-8 text-[#800020] animate-spin mx-auto" />
            <h2 className="text-base font-bold text-stone-900">Connecting to Cloud Database...</h2>
            <p className="text-xs text-stone-500">
              Hydrating waiting rooms and live queues from Supabase. Existing cloud data will never be overwritten.
            </p>
          </div>
        ) : isCloudMode && !staffProfile ? (
          /* Staff Sign-In Gate (Cloud Mode) */
          <div className="max-w-xl mx-auto px-4 mt-12">
            <div className="bg-white rounded-2xl border-2 border-[#D4AF37] shadow-lg overflow-hidden">
              <div className="bg-gradient-to-r from-[#800020] to-[#590016] text-white p-6 text-center border-b-2 border-[#D4AF37]">
                <div className="w-12 h-12 rounded-xl bg-white/10 border border-[#D4AF37] flex items-center justify-center mx-auto mb-3">
                  <ShieldCheck className="w-6 h-6 text-[#D4AF37]" />
                </div>
                <h2 className="text-xl font-bold">IVS Staff Control Portal</h2>
                <p className="text-xs text-white/80 mt-1">
                  Sign in with your authorized staff account to manage waiting rooms, desks, and parent queues in real time.
                </p>
              </div>
              <div className="p-6 space-y-4 text-center">
                <button
                  onClick={() => setIsAuthModalOpen(true)}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#800020] hover:bg-[#66001a] text-white font-bold text-sm shadow cursor-pointer"
                >
                  <LogIn className="w-4 h-4 text-[#D4AF37]" />
                  <span>Sign In as Authorized Staff</span>
                </button>

                <div className="pt-4 border-t border-stone-200 space-y-2">
                  <p className="text-xs text-stone-500">
                    Parents &amp; public viewers do not need to sign in:
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      onClick={() => {
                        setTrackingToken('');
                        setIsParentTracker(true);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-[#D4AF37] bg-amber-50 hover:bg-amber-100 text-[#800020] font-bold text-xs cursor-pointer"
                    >
                      <Radio className="w-4 h-4 text-emerald-600" />
                      <span>Open Parent Tracker</span>
                    </button>
                    <button
                      onClick={() => setIsPublicDisplay(true)}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-stone-300 bg-stone-50 hover:bg-stone-100 text-stone-800 font-bold text-xs cursor-pointer"
                    >
                      <Tv className="w-4 h-4 text-[#800020]" />
                      <span>Open Public Display Board</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : activeWaitingRoom && activeDepartment ? (
          <DepartmentRoomDetail
            department={activeDepartment}
            waitingRoomName={activeWaitingRoom.name}
            allWaitingRooms={appData.waitingRooms}
            schoolName={appData.schoolName}
            onBack={handleGoToWaitingRoom}
            onUpdateZoomLink={(link) =>
              handleUpdateZoomLink(activeWaitingRoom.id, activeDepartment.id, link)
            }
            onAddParent={handleAddParent}
            onUpdateParentStatus={handleUpdateParentStatus}
            onUpdateParentDetails={handleUpdateParentDetails}
            onRemoveParent={handleRemoveParent}
            onOpenPublicDisplay={() => setIsPublicDisplay(true)}
            onOpenParentTracker={(token) => {
              setTrackingToken(token || '');
              setIsParentTracker(true);
            }}
            onCallTokenChime={triggerChime}
            soundEnabled={appData.soundEnabled}
          />
        ) : activeWaitingRoom ? (
          <WaitingRoomDetail
            waitingRoom={activeWaitingRoom}
            schoolName={appData.schoolName}
            allWaitingRooms={appData.waitingRooms}
            onBack={handleGoHome}
            onCreateDepartment={handleCreateDepartment}
            onRenameDepartment={handleRenameDepartment}
            onUpdateZoomLink={handleUpdateZoomLink}
            onDeleteDepartment={handleDeleteDepartment}
            onOpenDepartment={(deptId) => setActiveDepartmentId(deptId)}
            onOpenPublicDisplay={(roomId) => handleOpenPublicDisplay(roomId)}
            onRenameWaitingRoom={handleRenameWaitingRoom}
            onAddParentToDepartment={(deptId, parentData) =>
              handleAddParentToDepartment(activeWaitingRoom.id, deptId, parentData)
            }
            onMoveParentToDepartment={(deptId, parentId) =>
              handleMoveParentToDepartment(activeWaitingRoom.id, deptId, parentId)
            }
            onMoveCrossDepartment={(fromDeptId, parentId, toDeptId) =>
              handleMoveCrossDepartment(activeWaitingRoom.id, fromDeptId, parentId, toDeptId)
            }
            onMoveParentGlobal={(fromDeptId, parentId, toWaitingRoomId, toDeptId) =>
              handleMoveParentGlobal(
                activeWaitingRoom.id,
                fromDeptId,
                parentId,
                toWaitingRoomId,
                toDeptId
              )
            }
            onUpdateParentStatus={(deptId, parentId, status) =>
              handleUpdateParentStatusInRoom(activeWaitingRoom.id, deptId, parentId, status)
            }
            onRemoveParent={(deptId, parentId) =>
              handleRemoveParentFromRoom(activeWaitingRoom.id, deptId, parentId)
            }
            onOpenParentTracker={(token) => {
              setTrackingToken(token || '');
              setIsParentTracker(true);
            }}
            onCallTokenChime={triggerChime}
            soundEnabled={appData.soundEnabled}
          />
        ) : (
          <WaitingRoomsDashboard
            waitingRooms={appData.waitingRooms}
            onCreateWaitingRoom={handleCreateWaitingRoom}
            onRenameWaitingRoom={handleRenameWaitingRoom}
            onDeleteWaitingRoom={handleDeleteWaitingRoom}
            onOpenWaitingRoom={(roomId) => {
              setActiveWaitingRoomId(roomId);
              setActiveDepartmentId(null);
            }}
            onOpenPublicDisplay={handleOpenPublicDisplay}
            onOpenParentTracker={() => {
              setTrackingToken('');
              setIsParentTracker(true);
            }}
            onLoadStarterRooms={handleLoadStarterRooms}
          />
        )}
      </main>

      <footer className="bg-white border-t border-stone-200 py-4 px-4 sm:px-6 lg:px-8 text-center text-xs text-stone-600 no-print">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <span className="font-bold text-[#800020]">Iqra Virtual School</span>
            <span>•</span>
            <span>Parents Meeting – Waiting Room &amp; Token Management System</span>
          </div>
          <div className="text-stone-600">
            {isCloudMode
              ? 'Supabase Realtime Cloud Sync Enabled'
              : 'Local Storage Mode (Configure VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY for Cloud Sync)'}
          </div>
        </div>
      </footer>

      <InstructionsModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} />

      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        onAuthenticated={async (profile) => {
          setStaffProfile(profile);
          setLocalDataAvailable(hasLocalStorageData());
          await refreshFromCloud();
        }}
      />

      <MigrationModal
        isOpen={isMigrationOpen}
        onClose={() => {
          setIsMigrationOpen(false);
          setLocalDataAvailable(hasLocalStorageData());
        }}
        onMigrationComplete={async () => {
          await refreshFromCloud();
        }}
      />
    </div>
  );
}
