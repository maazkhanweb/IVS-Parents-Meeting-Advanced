import React, { useState } from 'react';
import { Database, UploadCloud, CheckCircle2, AlertTriangle, X, Trash2 } from 'lucide-react';
import {
  clearLocalStorageData,
  getLocalDataSummary,
  loadAppData,
} from '../utils/storage';
import { importDataToSupabase, MigrationReport } from '../services/database';

interface MigrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onMigrationComplete: () => Promise<void>;
}

export const MigrationModal: React.FC<MigrationModalProps> = ({
  isOpen,
  onClose,
  onMigrationComplete,
}) => {
  const [isMigrating, setIsMigrating] = useState(false);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const summary = getLocalDataSummary();

  const handleMigrate = async () => {
    setIsMigrating(true);
    setError(null);
    setReport(null);
    try {
      const localData = loadAppData();
      const result = await importDataToSupabase(localData);
      setReport(result);
      await onMigrationComplete();
    } catch (err) {
      setError((err as Error).message || 'Migration failed.');
    } finally {
      setIsMigrating(false);
    }
  };

  const handleClearLocal = () => {
    if (window.confirm('Clear the old browser localStorage backup? Only do this after confirming all records are in Supabase.')) {
      clearLocalStorageData();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl border-2 border-[#D4AF37] w-full max-w-lg overflow-hidden">
        <div className="bg-[#800020] text-white px-5 py-4 flex items-center justify-between border-b-2 border-[#D4AF37]">
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-[#D4AF37]" />
            <div>
              <h3 className="font-bold text-sm">Migrate Local Browser Data to Cloud</h3>
              <p className="text-[11px] text-white/75">Safe merge — existing cloud data is never overwritten</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/70 hover:text-white p-1 rounded cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-amber-950 space-y-1">
            <div className="font-bold">Existing browser localStorage data detected:</div>
            <div className="grid grid-cols-3 gap-2 pt-2 text-center">
              <div className="bg-white rounded-lg p-2 border border-amber-200">
                <div className="text-lg font-black text-[#800020]">{summary.rooms}</div>
                <div className="text-[10px] text-stone-600">Waiting Rooms</div>
              </div>
              <div className="bg-white rounded-lg p-2 border border-amber-200">
                <div className="text-lg font-black text-[#800020]">{summary.departments}</div>
                <div className="text-[10px] text-stone-600">Departments</div>
              </div>
              <div className="bg-white rounded-lg p-2 border border-amber-200">
                <div className="text-lg font-black text-[#800020]">{summary.parents}</div>
                <div className="text-[10px] text-stone-600">Queue Records</div>
              </div>
            </div>
          </div>

          <p className="text-stone-600">
            This tool safely merges your local waiting rooms, departments (with Zoom links and unique token prefixes), and parent queues into Supabase. Duplicate records and conflicting active tokens are automatically skipped.
          </p>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {report && (
            <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-950 space-y-2">
              <div className="flex items-center gap-1.5 font-bold text-emerald-800">
                <CheckCircle2 className="w-4 h-4" />
                <span>Migration Completed</span>
              </div>
              <ul className="space-y-0.5 text-[11px]">
                <li>Waiting Rooms: <strong>{report.roomsCreated}</strong> created, {report.roomsSkipped} skipped (already existed)</li>
                <li>Departments: <strong>{report.departmentsCreated}</strong> created, {report.departmentsSkipped} skipped</li>
                <li>Parent Records: <strong>{report.parentsCreated}</strong> imported, {report.parentsSkipped} skipped</li>
              </ul>
              {report.errors.length > 0 && (
                <div className="mt-2 pt-2 border-t border-emerald-200 text-amber-900">
                  <div className="font-bold mb-1">Warnings / Skipped ({report.errors.length}):</div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-24 overflow-y-auto text-[10px]">
                    {report.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-stone-100">
            {report ? (
              <button
                type="button"
                onClick={handleClearLocal}
                className="inline-flex items-center gap-1 px-3 py-2 text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg font-semibold cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Old Local Backup</span>
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer font-medium"
              >
                {report ? 'Done' : 'Cancel'}
              </button>
              {!report && (
                <button
                  type="button"
                  onClick={handleMigrate}
                  disabled={isMigrating}
                  className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#800020] hover:bg-[#66001a] disabled:opacity-50 text-white font-bold rounded-lg shadow cursor-pointer"
                >
                  <UploadCloud className="w-4 h-4 text-[#D4AF37]" />
                  <span>{isMigrating ? 'Migrating...' : 'Migrate to Supabase'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
