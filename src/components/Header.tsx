import React from 'react';
import {
  Volume2,
  VolumeX,
  HelpCircle,
  Download,
  Upload,
  ShieldCheck,
  Home,
  Radio,
  Wifi,
  WifiOff,
  RefreshCw,
  AlertTriangle,
  LogIn,
  LogOut,
  Database,
} from 'lucide-react';
import { ConnectionStatus } from '../types';
import { StaffProfile } from '../services/database';

interface HeaderProps {
  soundEnabled: boolean;
  onToggleSound: () => void;
  onOpenGuide: () => void;
  onExportData: () => void;
  onImportData: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onNavigateHome: () => void;
  onOpenParentTracker: () => void;
  isHome: boolean;
  connectionStatus?: ConnectionStatus;
  lastSyncedAt?: string | null;
  isCloudMode?: boolean;
  staffProfile?: StaffProfile | null;
  onOpenAuth?: () => void;
  onSignOut?: () => void;
  hasLocalMigrationData?: boolean;
  onOpenMigration?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  soundEnabled,
  onToggleSound,
  onOpenGuide,
  onExportData,
  onImportData,
  onNavigateHome,
  onOpenParentTracker,
  isHome,
  connectionStatus = 'local',
  lastSyncedAt,
  isCloudMode = false,
  staffProfile,
  onOpenAuth,
  onSignOut,
  hasLocalMigrationData = false,
  onOpenMigration,
}) => {
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const renderConnectionBadge = () => {
    const timeLabel = lastSyncedAt
      ? `Last sync: ${new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : '';

    switch (connectionStatus) {
      case 'connected':
        return (
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-950/60 text-emerald-200 border border-emerald-400/40"
            title={timeLabel || 'Connected to Supabase Realtime'}
          >
            <Wifi className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-semibold">Connected</span>
            {lastSyncedAt && (
              <span className="hidden xl:inline text-[10px] text-emerald-300/80 font-mono">
                {new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
        );
      case 'syncing':
        return (
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-amber-950/60 text-amber-200 border border-amber-400/40"
            title="Synchronizing with cloud database..."
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#D4AF37] animate-spin" />
            <span className="font-semibold">Synchronizing</span>
          </div>
        );
      case 'offline':
        return (
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-stone-900/70 text-stone-300 border border-stone-500/40"
            title={timeLabel || 'Network offline'}
          >
            <WifiOff className="w-3.5 h-3.5 text-stone-400" />
            <span className="font-semibold">Offline</span>
          </div>
        );
      case 'error':
        return (
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-red-950/70 text-red-200 border border-red-400/50"
            title="Database connection error"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
            <span className="font-semibold">Connection Error</span>
          </div>
        );
      default:
        return (
          <div
            className="flex items-center gap-1 px-2 py-1 rounded bg-black/20 text-stone-200 border border-white/10"
            title="Supabase environment variables not configured — using browser localStorage"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-amber-300" />
            <span>Local Mode</span>
          </div>
        );
    }
  };

  return (
    <header className="bg-[#800020] text-white shadow-md border-b-2 border-[#D4AF37]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between py-3.5 gap-3">
          {/* Logo & School Branding */}
          <div className="flex items-center space-x-3.5 cursor-pointer" onClick={onNavigateHome}>
            {/* Custom IVS Emblem */}
            <div className="relative flex-shrink-0 w-11 h-11 rounded-lg bg-white/10 border border-[#D4AF37]/60 flex items-center justify-center p-1.5 shadow-inner backdrop-blur-sm">
              <svg viewBox="0 0 64 64" fill="none" className="w-full h-full">
                {/* Shield background */}
                <path
                  d="M32 4L10 13V30C10 44.5 19.5 57 32 60C44.5 57 54 44.5 54 30V13L32 4Z"
                  fill="#800020"
                  stroke="#D4AF37"
                  strokeWidth="2.5"
                />
                {/* Book pages */}
                <path
                  d="M20 38C24 35 28 35 32 37C36 35 40 35 44 38V22C40 19 36 19 32 21C28 19 24 19 20 22V38Z"
                  fill="#FFFFFF"
                />
                <path
                  d="M32 21V37"
                  stroke="#800020"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                {/* Star / Torch */}
                <circle cx="32" cy="14" r="2.5" fill="#D4AF37" />
              </svg>
              <div className="absolute -bottom-1 -right-1 bg-[#D4AF37] text-[#800020] text-[9px] font-extrabold px-1 rounded-sm shadow">
                IVS
              </div>
            </div>

            <div>
              <div className="flex items-center space-x-2">
                <span className="text-xs uppercase tracking-wider font-semibold text-[#D4AF37] flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                  Iqra Virtual School
                </span>
                <span className="text-white/40 text-xs">•</span>
                <span className="text-xs text-white/80 font-medium">Session Portal</span>
              </div>
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white leading-tight">
                IVS Parents Meeting <span className="font-light text-white/90">Management</span>
              </h1>
            </div>
          </div>

          {/* Quick Actions & Utility controls */}
          <div className="flex items-center flex-wrap gap-2 text-xs">
            {/* Connection status indicator */}
            {renderConnectionBadge()}

            {/* Live Parent Token Tracker Button */}
            <button
              onClick={onOpenParentTracker}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#D4AF37] hover:bg-[#c49f2b] text-[#800020] font-bold transition-all shadow-xs active:scale-95 cursor-pointer"
              title="Parent Live Token Tracker (Check token status & join Zoom)"
            >
              <Radio className="w-3.5 h-3.5 text-[#800020] animate-pulse" />
              <span>Parent Tracker</span>
            </button>

            {!isHome && (
              <button
                onClick={onNavigateHome}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white font-medium border border-white/20 transition-colors cursor-pointer"
                title="Go to main dashboard"
              >
                <Home className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span className="hidden sm:inline">Dashboard</span>
              </button>
            )}

            {/* Migrate Local Data Button (only when cloud mode, admin/staff signed in, and local data exists) */}
            {isCloudMode && staffProfile && hasLocalMigrationData && onOpenMigration && (
              <button
                onClick={onOpenMigration}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold border border-amber-400/50 transition-colors cursor-pointer"
                title="Migrate existing browser localStorage data to Supabase"
              >
                <Database className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span className="hidden sm:inline">Migrate Local Data</span>
              </button>
            )}

            {/* Sound Chime Toggle */}
            <button
              onClick={onToggleSound}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border transition-colors cursor-pointer ${
                soundEnabled
                  ? 'bg-emerald-950/40 border-emerald-400/40 text-emerald-200 hover:bg-emerald-900/50'
                  : 'bg-white/5 border-white/20 text-white/60 hover:bg-white/10'
              }`}
              title={soundEnabled ? 'Calling chime enabled' : 'Calling chime muted'}
            >
              {soundEnabled ? (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span className="hidden sm:inline">Chime: ON</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Chime: OFF</span>
                </>
              )}
            </button>

            {/* Staff User Guide */}
            <button
              onClick={onOpenGuide}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white font-medium border border-[#D4AF37]/40 transition-colors cursor-pointer"
              title="Staff instructions for running parents meeting"
            >
              <HelpCircle className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span className="hidden lg:inline">Staff Guide</span>
            </button>

            {/* Export Backup */}
            <button
              onClick={onExportData}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white/90 transition-colors border border-white/15 cursor-pointer"
              title="Backup current meeting data to JSON"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Backup</span>
            </button>

            {/* Import Data */}
            <label
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white/90 transition-colors border border-white/15 cursor-pointer"
              title="Restore meeting data from JSON"
            >
              <Upload className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Restore</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={onImportData}
              />
            </label>

            {/* Staff Auth Controls (Cloud Mode) */}
            {isCloudMode && (
              staffProfile ? (
                <button
                  onClick={onSignOut}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white border border-white/20 transition-colors cursor-pointer"
                  title={`Signed in as ${staffProfile.email} (${staffProfile.role}). Click to sign out.`}
                >
                  <LogOut className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              ) : (
                <button
                  onClick={onOpenAuth}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white text-[#800020] hover:bg-stone-100 font-bold transition-colors cursor-pointer"
                  title="Sign in as authorized staff"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Staff Login</span>
                </button>
              )
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
