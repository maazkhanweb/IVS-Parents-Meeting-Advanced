import React, { useState, useEffect, useCallback } from 'react';
import { WaitingRoom, TokenLookupResult } from '../types';
import { findTokenMatches, getQueuePosition, normalizeTokenNumber } from '../utils/token';
import { trackTokenPublic, subscribePublicSyncSignal } from '../services/database';
import {
  Search,
  Clock,
  Video,
  ExternalLink,
  CheckCircle2,
  Volume2,
  VolumeX,
  ArrowLeft,
  AlertCircle,
  AlertTriangle,
  Radio,
  Building2,
} from 'lucide-react';

interface ParentTrackerViewProps {
  waitingRooms: WaitingRoom[];
  schoolName: string;
  onExit: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onCallTokenChime: () => void;
  initialTokenNumber?: string;
  usePublicCloudLookup?: boolean;
}

export const ParentTrackerView: React.FC<ParentTrackerViewProps> = ({
  waitingRooms,
  schoolName,
  onExit,
  soundEnabled,
  onToggleSound,
  onCallTokenChime,
  initialTokenNumber = '',
  usePublicCloudLookup = false,
}) => {
  const [tokenInput, setTokenInput] = useState(initialTokenNumber);
  const [searchedToken, setSearchedToken] = useState(normalizeTokenNumber(initialTokenNumber));
  const [currentTime, setCurrentTime] = useState(new Date());
  const [hasPlayedServingAlert, setHasPlayedServingAlert] = useState(false);

  // Public cloud lookup state (anonymous users querying Supabase RPC)
  const [cloudResults, setCloudResults] = useState<TokenLookupResult[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);

  // Disambiguation selection if duplicate tokens exist
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  // Live clock
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Sync initialTokenNumber prop changes (e.g. URL hash changes)
  useEffect(() => {
    if (initialTokenNumber) {
      const norm = normalizeTokenNumber(initialTokenNumber);
      setTokenInput(norm);
      setSearchedToken(norm);
      setSelectedItemId(null);
    }
  }, [initialTokenNumber]);

  const runCloudLookup = useCallback(async (tok: string) => {
    if (!usePublicCloudLookup || !tok) {
      setCloudResults([]);
      return;
    }
    setCloudLoading(true);
    setCloudError(null);
    try {
      const results = await trackTokenPublic(tok);
      setCloudResults(results);
    } catch (err) {
      setCloudError((err as Error).message || 'Unable to reach database. Please check your connection.');
    } finally {
      setCloudLoading(false);
    }
  }, [usePublicCloudLookup]);

  useEffect(() => {
    if (usePublicCloudLookup && searchedToken) {
      runCloudLookup(searchedToken);
    }
  }, [usePublicCloudLookup, searchedToken, runCloudLookup]);

  // Realtime auto-refresh for public cloud Parent Tracker
  useEffect(() => {
    if (!usePublicCloudLookup || !searchedToken) return;
    const unsubscribe = subscribePublicSyncSignal(() => {
      runCloudLookup(searchedToken);
    });
    return unsubscribe;
  }, [usePublicCloudLookup, searchedToken, runCloudLookup]);

  // Build unified lookup results (never silently returning only the first match!)
  const matches: TokenLookupResult[] = usePublicCloudLookup
    ? cloudResults
    : findTokenMatches(waitingRooms, searchedToken).map(({ room, department, item }) => {
        const info = getQueuePosition(department, item.id);
        const isDeskBusy = department.queue.some(
          (q) => q.status === 'now_serving' && q.id !== item.id
        );
        return {
          itemId: item.id,
          tokenNumber: item.tokenNumber,
          status: item.status,
          waitingRoomId: room.id,
          waitingRoomName: room.name,
          departmentId: department.id,
          departmentName: department.name,
          zoomLink: department.zoomLink || '',
          parentsAhead: info.parentsAhead,
          estimatedWaitMinutes: info.estimatedWaitMinutes,
          position: info.position,
          isDeskBusy,
          createdAt: item.createdAt,
          servedAt: item.servedAt,
          completedAt: item.completedAt,
          parentName: item.parentName,
          studentName: item.studentName,
          issue: item.issue,
        };
      });

  const hasMultipleMatches = matches.length > 1;
  const activeResult: TokenLookupResult | null =
    matches.length === 1
      ? matches[0]
      : hasMultipleMatches && selectedItemId
      ? matches.find((m) => m.itemId === selectedItemId) || null
      : null;

  // Auto trigger audio alert when parent is called to Now Serving
  useEffect(() => {
    if (activeResult?.status === 'now_serving' && !hasPlayedServingAlert) {
      if (soundEnabled) {
        onCallTokenChime();
      }
      setHasPlayedServingAlert(true);
    } else if (activeResult?.status !== 'now_serving') {
      setHasPlayedServingAlert(false);
    }
  }, [activeResult?.status, hasPlayedServingAlert, soundEnabled, onCallTokenChime]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeTokenNumber(tokenInput);
    setSelectedItemId(null);
    setSearchedToken(norm);
    if (usePublicCloudLookup && norm) {
      runCloudLookup(norm);
    }
  };

  return (
    <div className="min-h-screen bg-stone-900 text-stone-100 flex flex-col justify-between selection:bg-[#800020] selection:text-white">
      {/* Top Header */}
      <header className="bg-stone-950 border-b border-stone-800 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <button
            onClick={onExit}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Admin Dashboard</span>
          </button>
          <div className="hidden sm:block text-xs font-bold text-[#D4AF37] uppercase tracking-wider">
            {schoolName} &bull; Live Token Tracker
          </div>
        </div>

        <div className="flex items-center space-x-2">
          {/* Sound toggle */}
          <button
            onClick={onToggleSound}
            className="p-2 bg-stone-800 hover:bg-stone-700 rounded-lg text-stone-300 border border-stone-700 transition-colors cursor-pointer"
            title={soundEnabled ? 'Chime sound is active' : 'Chime is muted'}
          >
            {soundEnabled ? (
              <Volume2 className="w-4 h-4 text-[#D4AF37]" />
            ) : (
              <VolumeX className="w-4 h-4 text-stone-500" />
            )}
          </button>

          <div className="bg-stone-900 border border-stone-700 px-3 py-1.5 rounded-lg font-mono text-xs text-[#D4AF37] font-bold">
            {currentTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 py-8 space-y-6">
        {/* Token Search Box */}
        <div className="bg-stone-800/90 rounded-2xl border-2 border-stone-700 p-6 shadow-xl backdrop-blur-sm">
          <div className="text-center space-y-2 mb-6">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-stone-900 text-xs font-bold text-[#D4AF37] border border-stone-700">
              <Radio className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
              <span>Real-Time Token Tracking Portal</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Parents Meeting Live Queue
            </h1>
            <p className="text-stone-300 text-xs sm:text-sm max-w-md mx-auto">
              Apna token number darj karein aur live check karein ke aap ki baari kab aane wali hai.
            </p>
          </div>

          <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2 max-w-md mx-auto">
            <input
              type="text"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="e.g. ACC-01, ACC1-01, IT-02"
              className="flex-1 px-4 py-3 bg-stone-900 border-2 border-stone-600 rounded-xl text-center sm:text-left text-lg font-black tracking-wider text-white uppercase focus:outline-none focus:border-[#D4AF37]"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-[#800020] hover:bg-[#66001a] text-white font-bold rounded-xl shadow-lg transition-colors cursor-pointer"
            >
              <Search className="w-5 h-5" />
              <span>Token Check Karein</span>
            </button>
          </form>

          {/* Quick active token pills (only shown when full data is available to staff/local mode) */}
          {!usePublicCloudLookup &&
            waitingRooms.some((r) => r.departments.some((d) => d.queue.length > 0)) && (
              <div className="mt-4 pt-4 border-t border-stone-700/60 text-center">
                <span className="text-[11px] text-stone-400 block mb-2 font-medium">
                  Active Tokens in Meeting (Staff Preview):
                </span>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {waitingRooms.flatMap((r) =>
                    r.departments.flatMap((d) =>
                      d.queue.map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => {
                            const norm = normalizeTokenNumber(q.tokenNumber);
                            setTokenInput(norm);
                            setSearchedToken(norm);
                            setSelectedItemId(q.id);
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold transition-all cursor-pointer ${
                            searchedToken === normalizeTokenNumber(q.tokenNumber) &&
                            (!selectedItemId || selectedItemId === q.id)
                              ? 'bg-[#D4AF37] text-[#800020]'
                              : q.status === 'now_serving'
                              ? 'bg-emerald-900/60 text-emerald-300 border border-emerald-500/50'
                              : q.status === 'completed'
                              ? 'bg-stone-700/50 text-stone-400'
                              : 'bg-stone-900 text-stone-300 hover:bg-stone-700'
                          }`}
                          title={`${r.name} • ${d.name}`}
                        >
                          {q.tokenNumber} ({d.name}) {q.status === 'now_serving' && '• Serving'}
                        </button>
                      ))
                    )
                  )}
                </div>
              </div>
            )}
        </div>

        {/* Cloud error / loading feedback */}
        {usePublicCloudLookup && cloudLoading && (
          <div className="bg-stone-800/70 border border-stone-700 rounded-2xl p-5 text-center text-xs text-stone-300">
            Checking live token status...
          </div>
        )}
        {usePublicCloudLookup && cloudError && (
          <div className="bg-red-950/60 border border-red-500/50 rounded-2xl p-5 text-center space-y-1 text-xs text-red-200">
            <AlertTriangle className="w-6 h-6 text-red-400 mx-auto" />
            <div className="font-bold">Connection Error</div>
            <p>{cloudError}</p>
          </div>
        )}

        {/* Disambiguation card if duplicate tokens exist in legacy data */}
        {searchedToken && hasMultipleMatches && !activeResult && (
          <div className="bg-amber-950/70 border-2 border-amber-500/70 rounded-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-6 h-6 text-amber-400 flex-shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-amber-200">
                  Multiple Records Found for Token "{searchedToken}"
                </h3>
                <p className="text-xs text-amber-100/80 mt-1">
                  To make sure you view the correct department and queue status, please select your department desk below (or confirm with reception staff).
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {matches.map((m) => (
                <button
                  key={m.itemId}
                  type="button"
                  onClick={() => setSelectedItemId(m.itemId)}
                  className="text-left p-4 rounded-xl bg-stone-900 hover:bg-stone-800 border border-amber-500/40 hover:border-[#D4AF37] transition-all cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-black text-[#D4AF37] text-sm">{m.tokenNumber}</span>
                    <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-stone-800 text-stone-300">
                      {m.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="text-xs text-white font-semibold flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-[#D4AF37]" />
                    <span>{m.departmentName}</span>
                  </div>
                  <div className="text-[11px] text-stone-400">
                    Waiting Room: {m.waitingRoomName}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Live Token Status Card */}
        {searchedToken && activeResult && (
          <div className="space-y-4 animate-in fade-in duration-300">
            {hasMultipleMatches && (
              <div className="flex items-center justify-between bg-amber-950/60 border border-amber-500/40 rounded-xl px-4 py-2 text-xs text-amber-200">
                <span>
                  Viewing <strong>{activeResult.departmentName}</strong> ({activeResult.waitingRoomName}). Duplicate token detected.
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedItemId(null)}
                  className="underline font-bold cursor-pointer"
                >
                  Switch
                </button>
              </div>
            )}

            {/* Status Case 1: NOW SERVING */}
            {activeResult.status === 'now_serving' && (
              <div className="bg-gradient-to-b from-emerald-950/80 to-stone-900 border-2 border-emerald-400 rounded-3xl p-6 sm:p-8 text-center shadow-2xl relative overflow-hidden">
                <div className="inline-flex items-center gap-2 px-4 py-1 rounded-full bg-emerald-500/20 border border-emerald-400 text-emerald-300 font-extrabold text-sm uppercase tracking-widest mb-4">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400"></span>
                  AAP KI BAARI HAI &bull; NOW SERVING!
                </div>

                <div className="text-6xl sm:text-7xl font-black text-[#D4AF37] tracking-wider my-2 drop-shadow-[0_2px_15px_rgba(212,175,55,0.5)]">
                  {activeResult.tokenNumber}
                </div>

                {activeResult.parentName && (
                  <div className="text-2xl font-bold text-white mt-2">
                    {activeResult.parentName}
                  </div>
                )}
                {activeResult.studentName && (
                  <div className="text-stone-300 text-sm mt-1">
                    Student: <strong className="text-white">{activeResult.studentName}</strong>
                  </div>
                )}

                <div className="mt-4 p-3 bg-stone-900/80 rounded-xl border border-stone-700 inline-block text-xs text-stone-300">
                  Waiting Room: <strong className="text-white">{activeResult.waitingRoomName}</strong> &bull; Department:{' '}
                  <strong className="text-[#D4AF37]">{activeResult.departmentName}</strong>
                </div>

                {/* Direct Zoom Join Action */}
                <div className="mt-6 pt-6 border-t border-emerald-800/40 space-y-3">
                  <p className="text-sm font-semibold text-emerald-200">
                    Desk par aap ko call kar liya gaya hai. Barahe karam neeche button par click kar ke foran Zoom meeting mein shamil hon:
                  </p>
                  {activeResult.zoomLink ? (
                    <a
                      href={activeResult.zoomLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 px-8 py-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-base sm:text-lg shadow-xl hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    >
                      <Video className="w-6 h-6" />
                      <span>Join Zoom Meeting Now</span>
                      <ExternalLink className="w-5 h-5 ml-1" />
                    </a>
                  ) : (
                    <div className="bg-amber-900/40 border border-amber-600/50 p-3 rounded-lg text-xs text-amber-200 max-w-md mx-auto">
                      Desk staff Zoom meeting link ready kar raha hai. 1 minute intezar karein.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Status Case 2: WAITING */}
            {activeResult.status === 'waiting' && (
              <div className="bg-stone-800/90 border-2 border-[#D4AF37]/60 rounded-3xl p-6 sm:p-8 text-center shadow-xl space-y-6">
                <div className="inline-flex items-center gap-2 px-4 py-1 rounded-full bg-amber-500/20 border border-[#D4AF37] text-amber-300 font-extrabold text-xs uppercase tracking-widest">
                  <Clock className="w-4 h-4 text-[#D4AF37]" />
                  <span>Waiting in Queue &bull; Baari ka Intezar</span>
                </div>

                <div>
                  <div className="text-5xl sm:text-6xl font-black text-white tracking-wider my-2">
                    {activeResult.tokenNumber}
                  </div>
                  {activeResult.parentName && (
                    <div className="text-xl font-bold text-stone-200">
                      {activeResult.parentName}
                    </div>
                  )}
                  {activeResult.studentName && (
                    <div className="text-xs text-stone-400 mt-1">
                      Student: <span className="text-stone-200 font-semibold">{activeResult.studentName}</span>
                    </div>
                  )}
                </div>

                {/* Queue Stats Cards */}
                <div className="grid grid-cols-2 gap-4 max-w-md mx-auto">
                  <div className="bg-stone-900/80 border border-stone-700 rounded-2xl p-4 text-center">
                    <span className="text-xs text-stone-400 block mb-1">Aap ke aage:</span>
                    <div className="text-3xl font-black text-[#D4AF37]">
                      {activeResult.parentsAhead}
                    </div>
                    <span className="text-[11px] text-stone-400">
                      Position #{activeResult.position} in queue
                    </span>
                  </div>

                  <div className="bg-stone-900/80 border border-stone-700 rounded-2xl p-4 text-center">
                    <span className="text-xs text-stone-400 block mb-1">Takhmeenan Waqt:</span>
                    <div className="text-3xl font-black text-white">
                      ~{activeResult.estimatedWaitMinutes}
                    </div>
                    <span className="text-[11px] text-stone-400">Minutes</span>
                  </div>
                </div>

                <div className="bg-stone-900/50 border border-stone-700 rounded-xl p-4 text-xs text-stone-300 space-y-2">
                  <div>
                    Waiting Room: <strong className="text-white">{activeResult.waitingRoomName}</strong> &bull; Department:{' '}
                    <strong className="text-[#D4AF37]">{activeResult.departmentName}</strong>
                  </div>

                  {activeResult.zoomLink && (
                    <div className="pt-1">
                      <a
                        href={activeResult.zoomLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-blue-300 hover:text-blue-200 underline font-semibold"
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>Department Zoom Link Ready</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}

                  {activeResult.isDeskBusy ? (
                    <div className="p-2.5 rounded-lg bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs">
                      ⏳ <strong>{activeResult.departmentName}</strong> desk par abhi pehle se doosre parent ki meeting chal rahi hai.
                      <span className="block mt-0.5 text-stone-300">
                        Barahe karam Waiting Room mein wait karein. Jaise hi desk khali hogi, Sir aap ko <strong>{activeResult.departmentName}</strong> desk par move karenge.
                      </span>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-emerald-950/50 border border-emerald-500/40 text-emerald-200 text-xs">
                      🟢 <strong>{activeResult.departmentName}</strong> desk bilkul FREE hai! Sir jald aap ko desk par move kar rahe hain.
                    </div>
                  )}

                  <p className="text-stone-400 text-[11px]">
                    Is screen ko open rakhein. Jaise hi Sir aap ko desk par move karenge, sound notification bajega aur Zoom Join button samne aa jayega!
                  </p>
                </div>
              </div>
            )}

            {/* Status Case 3: COMPLETED */}
            {activeResult.status === 'completed' && (
              <div className="bg-stone-800/90 border border-stone-700 rounded-3xl p-8 text-center shadow-xl space-y-4">
                <div className="w-16 h-16 rounded-full bg-emerald-900/60 border border-emerald-400 flex items-center justify-center mx-auto text-emerald-300">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <h3 className="text-xl font-bold text-white">Meeting Mukammal Ho Chuki Hai</h3>
                <p className="text-xs text-stone-300 max-w-sm mx-auto">
                  Token <strong className="text-[#D4AF37]">{activeResult.tokenNumber}</strong>
                  {activeResult.parentName ? ` (${activeResult.parentName})` : ''} ki meeting{' '}
                  <strong>{activeResult.departmentName}</strong> ({activeResult.waitingRoomName}) mein mukammal ho chuki hai. Iqra Virtual School meeting mein shamil hone ka shukriya.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Not Found Notice */}
        {searchedToken && !cloudLoading && !cloudError && matches.length === 0 && (
          <div className="bg-stone-800/80 border border-stone-700 rounded-2xl p-6 text-center space-y-2">
            <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
            <h4 className="text-base font-bold text-white">Token "{searchedToken}" Nahi Mila</h4>
            <p className="text-xs text-stone-400 max-w-sm mx-auto">
              Barahe karam token number dobara check karein ya school reception staff se rabta karein.
            </p>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-stone-950 border-t border-stone-800 py-3 px-6 text-center text-xs text-stone-500">
        {schoolName} &bull; Parents Meeting Token Management System
      </footer>
    </div>
  );
};
