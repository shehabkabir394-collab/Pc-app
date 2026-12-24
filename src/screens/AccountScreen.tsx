import React, { useEffect, useRef, useState } from 'react';
import {
  Baby,
  Bell,
  ChevronRight,
  ExternalLink,
  EyeOff,
  Flame,
  History,
  KeyRound,
  Loader2,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { AppUpdateInfo } from '../types/media';
import { MovieApiService } from '../data/apiService';
import {
  APP_VERSION,
  formatDurationMs,
  getDesktopBridge,
  resolveApiUrl,
  sanitizeMediaUrl,
  supportedLanguages,
} from '../data/contentRules';
import { useAppStore } from '../data/store';
import { PinActionModal } from '../components/AppLockOverlay';
import { PWAInstallButton } from '../components/PWAInstallButton';

interface AccountScreenProps {
  onOpenWatch: (path: string, title?: string) => void;
  onOpenSearchQuery: (query: string) => void;
  onOpenAdultMode: () => void;
  onOpenRequest: () => void;
  onShowToast: (msg: string) => void;
  onOpenUpdateModal?: (info: AppUpdateInfo) => void;
  onOpenOwnerConsole?: () => void;
  onLockAppNow?: () => void;
}

export function AccountScreen({
  onOpenWatch,
  onOpenSearchQuery,
  onOpenAdultMode,
  onOpenRequest,
  onShowToast,
  onOpenUpdateModal,
  onOpenOwnerConsole,
  onLockAppNow,
}: AccountScreenProps) {
  const {
    prefs,
    effectiveFamilySafe,
    hasAppPin,
    watchlist,
    offlineDownloads,
    watchHistory,
    sportsReminders,
    searchHistory,
    movieRequests,
    setApiLanguage,
    setFamilySafe,
    setHidePrivateZoneForever,
    setKidsMode,
    setAppLock,
    verifyAppPin,
    setPlaybackMode,
    setNewMovieAlerts,
    clearWatchHistory,
    removeSportsReminder,
    removeSearchHistory,
    clearSearchHistory,
  } = useAppStore();

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [displayVersion, setDisplayVersion] = useState(APP_VERSION);
  const [pinModal, setPinModal] = useState<
    | null
    | {
        mode: 'setup' | 'verify';
        action:
          | 'enableLock'
          | 'disableLock'
          | 'changePinVerify'
          | 'changePinSetup'
          | 'disableKids'
          | 'openPrivate'
          | 'hidePrivateForever';
        title: string;
        subtitle: string;
      }
  >(null);
  const [showHidePrivateConfirm, setShowHidePrivateConfirm] = useState(false);
  const versionTapCountRef = useRef(0);
  const versionTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleVersionTap = () => {
    if (!onOpenOwnerConsole) return;
    versionTapCountRef.current += 1;
    if (versionTapTimerRef.current) clearTimeout(versionTapTimerRef.current);
    if (versionTapCountRef.current >= 5) {
      versionTapCountRef.current = 0;
      onOpenOwnerConsole();
      return;
    }
    versionTapTimerRef.current = setTimeout(() => {
      versionTapCountRef.current = 0;
    }, 2400);
  };

  useEffect(() => {
    let active = true;
    const bridge = getDesktopBridge();
    if (bridge?.getAppInfo) {
      void bridge.getAppInfo().then((info) => {
        if (active && info?.version) {
          setDisplayVersion(info.version.replace(/^v/i, ''));
        }
      });
    }
    return () => {
      active = false;
      if (versionTapTimerRef.current) clearTimeout(versionTapTimerRef.current);
    };
  }, []);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const info = await MovieApiService.checkForAppUpdate();
      setUpdateInfo(info);
      if (!info) {
        onShowToast('Could not check releases right now.');
      } else if (info.hasUpdate) {
        onOpenUpdateModal?.(info);
        onShowToast(`New release ${info.latestTag} is available.`);
      } else {
        onShowToast(`You are on the latest version (v${displayVersion}).`);
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  const stats = [
    { label: 'Watchlist', value: watchlist.length },
    { label: 'Offline', value: offlineDownloads.length },
    { label: 'History', value: watchHistory.length },
    { label: 'Reminders', value: sportsReminders.length },
  ];

  const safeUpdateUrl = updateInfo?.apkUrl ? sanitizeMediaUrl(updateInfo.apkUrl) : '';

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-6 py-6 pb-12 space-y-5">
      {/* Header + 4-stat grid */}
      <section className="p-5 rounded-2xl bg-gradient-to-br from-[#190F1A] via-cv-surface to-[#0D1326] border border-cv-glass-border-strong flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="font-display font-extrabold text-xl md:text-2xl text-white">
            Library &amp; Desktop Settings
          </h1>
          <p className="text-xs text-cv-text-muted mt-0.5">
            Stored locally on this PC (Windows / Linux)
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 lg:min-w-[420px]">
          {stats.map((s) => (
            <div
              key={s.label}
              className="p-3 rounded-xl bg-black/30 border border-cv-glass-border text-center"
            >
              <p className="font-display font-extrabold text-xl text-white tabular-nums">
                {s.value}
              </p>
              <p className="text-[11px] text-cv-text-muted mt-0.5">{s.label}</p>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 space-y-5">

      {/* Streaming Preferences */}
      <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-4">
        <div className="flex items-center gap-2">
          <Settings className="w-4 h-4 text-cv-accent-red-light" />
          <h2 className="font-display font-bold text-base text-white">Streaming Preferences</h2>
        </div>

        {/* Catalog Language */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-cv-glass-border/70">
          <div>
            <p className="text-sm font-semibold text-white">Catalog Language</p>
            <p className="text-xs text-cv-text-muted">
              Preferred metadata &amp; API locale for shelves and reels.
            </p>
          </div>
          <select
            value={prefs.apiLanguage}
            onChange={(e) => {
              setApiLanguage(e.target.value);
              onShowToast(`Catalog language switched to ${e.target.value.toUpperCase()}`);
            }}
            aria-label="Catalog Language"
            className="h-10 px-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border-strong text-sm text-white focus:border-cv-accent-red focus:outline-none cursor-pointer"
          >
            {supportedLanguages.map(([code, label]) => (
              <option key={code} value={code} className="bg-[#0B1022] text-white">
                {label}
              </option>
            ))}
          </select>
        </div>

        {/* Family Safe Mode */}
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-cv-glass-border/70">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-cv-emerald mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-white">Family Safe Mode</p>
              <p className="text-xs text-cv-text-muted">
                {prefs.hidePrivateZoneForever
                  ? 'Locked ON — Private Zone (18+) is permanently hidden.'
                  : prefs.kidsMode
                    ? 'Locked ON while Only Kids Mode is active.'
                    : 'Hide 18+ and mature titles across Home, Catalog, Search, and Related shelves.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={effectiveFamilySafe}
            disabled={Boolean(prefs.hidePrivateZoneForever || prefs.kidsMode)}
            aria-label="Toggle Family Safe Mode"
            onClick={() => {
              const next = !prefs.familySafe;
              setFamilySafe(next);
              onShowToast(next ? 'Family Safe Mode enabled' : 'Family Safe Mode disabled');
            }}
            className={`relative w-12 h-7 rounded-full border transition-colors shrink-0 ${
              prefs.hidePrivateZoneForever || prefs.kidsMode ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
            } ${
              effectiveFamilySafe
                ? 'bg-cv-emerald border-cv-emerald'
                : 'bg-cv-surface-elevated border-cv-glass-border-strong'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5.5 h-5.5 rounded-full bg-white shadow transition-transform ${
                effectiveFamilySafe ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Only Kids Mode (Cartoons Only) */}
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-cv-glass-border/70">
          <div className="flex items-start gap-2.5">
            <Baby className="w-4 h-4 text-cv-emerald mt-0.5 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-white">Only Kids Mode</p>
                <span className="px-1.5 py-0.5 rounded bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[10px] font-bold text-cv-emerald">
                  CARTOONS
                </span>
              </div>
              <p className="text-xs text-cv-text-muted">
                Restrict the entire app to cartoons, animation, and kids-safe videos only.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(prefs.kidsMode)}
            aria-label="Toggle Only Kids Mode"
            onClick={() => {
              if (prefs.kidsMode) {
                if (prefs.appLockEnabled && hasAppPin) {
                  setPinModal({
                    mode: 'verify',
                    action: 'disableKids',
                    title: 'Exit Only Kids Mode',
                    subtitle: 'Enter your 4-digit PIN to switch back to the full catalog.',
                  });
                  return;
                }
                setKidsMode(false);
                onShowToast('Only Kids Mode turned off');
              } else {
                setKidsMode(true);
                onShowToast('Only Kids Mode enabled — Cartoons & Animation only');
              }
            }}
            className={`relative w-12 h-7 rounded-full border transition-colors shrink-0 cursor-pointer ${
              prefs.kidsMode
                ? 'bg-cv-emerald border-cv-emerald'
                : 'bg-cv-surface-elevated border-cv-glass-border-strong'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5.5 h-5.5 rounded-full bg-white shadow transition-transform ${
                prefs.kidsMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* App Lock System (PIN Protection) */}
        <div className="space-y-2.5 pb-3 border-b border-cv-glass-border/70">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-cv-accent-red-light mt-0.5 shrink-0" />
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-white">App Lock (PIN System)</p>
                  {prefs.appLockEnabled && hasAppPin && (
                    <span className="px-1.5 py-0.5 rounded bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[10px] font-bold text-cv-emerald">
                      LOCKED
                    </span>
                  )}
                </div>
                <p className="text-xs text-cv-text-muted">
                  Protect MovieStream BD with a 4-digit PIN so nobody else can browse without permission.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(prefs.appLockEnabled && hasAppPin)}
              aria-label="Toggle App Lock"
              onClick={() => {
                if (prefs.appLockEnabled && hasAppPin) {
                  setPinModal({
                    mode: 'verify',
                    action: 'disableLock',
                    title: 'Disable App Lock',
                    subtitle: 'Enter your current 4-digit PIN to turn off App Lock.',
                  });
                } else {
                  setPinModal({
                    mode: 'setup',
                    action: 'enableLock',
                    title: 'Set App Lock PIN',
                    subtitle: 'Create a 4-digit PIN to lock the app.',
                  });
                }
              }}
              className={`relative w-12 h-7 rounded-full border transition-colors shrink-0 cursor-pointer ${
                prefs.appLockEnabled && hasAppPin
                  ? 'bg-cv-emerald border-cv-emerald'
                  : 'bg-cv-surface-elevated border-cv-glass-border-strong'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5.5 h-5.5 rounded-full bg-white shadow transition-transform ${
                  prefs.appLockEnabled && hasAppPin ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {prefs.appLockEnabled && hasAppPin && (
            <div className="flex flex-wrap items-center gap-2 pl-6">
              <button
                type="button"
                onClick={() =>
                  setPinModal({
                    mode: 'verify',
                    action: 'changePinVerify',
                    title: 'Verify Current PIN',
                    subtitle: 'Enter your current PIN before setting a new one.',
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-semibold text-white cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-cv-accent-red-light" />
                Change PIN
              </button>
              {onLockAppNow && (
                <button
                  type="button"
                  onClick={onLockAppNow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 hover:bg-cv-accent-red/30 text-xs font-bold text-cv-accent-red-light cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Now
                </button>
              )}
            </div>
          )}
        </div>

        {/* New Movie Notifications */}
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-cv-glass-border/70">
          <div className="flex items-start gap-2.5">
            <Bell className="w-4 h-4 text-cv-accent-red-light mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-white">New Movie Notifications</p>
              <p className="text-xs text-cv-text-muted">
                Receive instant alerts when new movies or episodes are added.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.newMovieAlerts !== false}
            aria-label="Toggle New Movie Notifications"
            onClick={async () => {
              const next = prefs.newMovieAlerts === false;
              setNewMovieAlerts(next);
              if (next && typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'default') {
                try {
                  await window.Notification.requestPermission();
                } catch {
                  // ignore permission errors
                }
              }
              onShowToast(next ? 'New movie notifications enabled' : 'New movie notifications paused');
            }}
            className={`relative w-12 h-7 rounded-full border transition-colors shrink-0 cursor-pointer ${
              prefs.newMovieAlerts !== false
                ? 'bg-cv-emerald border-cv-emerald'
                : 'bg-cv-surface-elevated border-cv-glass-border-strong'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5.5 h-5.5 rounded-full bg-white shadow transition-transform ${
                prefs.newMovieAlerts !== false ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Private Zone (18+) — Hidden forever once user hides permanently or while in Kids Mode */}
        {!prefs.hidePrivateZoneForever && !prefs.kidsMode && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-cv-glass-border/70">
            <div className="flex items-start gap-2.5 min-w-0">
              <Flame className="w-4 h-4 text-cv-accent-red-light mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-white">Private Zone (18+)</p>
                  <span className="px-1.5 py-0.5 rounded bg-cv-accent-red/20 border border-cv-accent-red/45 font-mono text-[10px] font-bold text-cv-accent-red-light">
                    18+
                  </span>
                </div>
                <p className="text-xs text-cv-text-muted">
                  Private adult library. You can open it or hide Private Zone forever from Settings.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowHidePrivateConfirm(true)}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-accent-red/45 text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>Hide Forever</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (prefs.appLockEnabled && hasAppPin) {
                    setPinModal({
                      mode: 'verify',
                      action: 'openPrivate',
                      title: 'Unlock Private Zone (18+)',
                      subtitle: 'Enter your 4-digit PIN to open Private Zone.',
                    });
                    return;
                  }
                  if (prefs.familySafe) setFamilySafe(false);
                  onOpenAdultMode();
                  onShowToast('Private Zone (18+) opened');
                }}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold shrink-0 transition-colors cursor-pointer"
              >
                <span>Open</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Default Stream Quality */}
        <div className="space-y-2">
          <div>
            <p className="text-sm font-semibold text-white">Default Stream Quality</p>
            <p className="text-xs text-cv-text-muted">
              Automatically picks the matching stream server when opening Watch pages.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(
              [
                ['high-quality', 'High Quality (1080p/4K)'],
                ['data-saver', 'Data Saver (480p)'],
              ] as const
            ).map(([mode, label]) => {
              const active = prefs.playbackMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setPlaybackMode(mode);
                    onShowToast(`Default stream quality: ${label}`);
                  }}
                  className={`py-2.5 px-3.5 rounded-xl text-xs font-display font-bold border transition-colors cursor-pointer ${
                    active
                      ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                      : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Install on Windows / Linux / macOS / Mobile */}
      <PWAInstallButton variant="card" onShowToast={onShowToast} />

      {/* App Version & Update Check */}
      <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border flex flex-wrap items-center justify-between gap-3">
        <div onClick={handleVersionTap} className="select-none">
          <p className="font-display font-bold text-sm text-white">
            App Version <span className="font-mono text-cv-accent-red-light">v{displayVersion}</span>
          </p>
          <p className="text-xs text-cv-text-muted mt-0.5">
            {updateInfo
              ? updateInfo.hasUpdate
                ? `Update available: ${updateInfo.latestTag}`
                : `Up to date (${updateInfo.latestTag || `v${displayVersion}`})`
              : 'MovieStream BD'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {updateInfo?.hasUpdate && safeUpdateUrl && (
            <a
              href={safeUpdateUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                void import('../data/analyticsTelemetry').then((m) => m.trackApkDownloadClick('account_update'));
              }}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-cv-emerald text-xs font-bold"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Release
            </a>
          )}
          <button
            type="button"
            disabled={checkingUpdate}
            onClick={handleCheckUpdate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white cursor-pointer"
          >
            {checkingUpdate ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Check Update
          </button>
        </div>
      </section>
      </div>

      <div className="lg:col-span-5 space-y-5">
      {/* Watch History */}
      <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-cv-accent-red-light" />
            <h2 className="font-display font-bold text-base text-white">Watch History</h2>
          </div>
          {watchHistory.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clearWatchHistory();
                onShowToast('Cleared watch history');
              }}
              className="text-xs font-semibold text-cv-accent-red-light hover:text-white cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {watchHistory.length === 0 ? (
          <p className="text-xs text-cv-text-muted py-3">No recently watched titles yet.</p>
        ) : (
          <div className="space-y-2.5">
            {watchHistory.slice(0, 12).map((entry) => {
              const pct =
                entry.durationMs > 0
                  ? Math.min(100, Math.round((entry.positionMs / entry.durationMs) * 100))
                  : 0;
              const poster = resolveApiUrl(entry.poster);
              return (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => onOpenWatch(entry.path, entry.title)}
                  className="w-full p-2.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-glass-border-strong flex items-center gap-3 text-left transition-colors cursor-pointer"
                >
                  {poster ? (
                    <img
                      src={poster}
                      alt={entry.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                      className="w-11 h-16 rounded-lg object-cover bg-cv-surface shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-16 rounded-lg bg-cv-surface flex items-center justify-center shrink-0">
                      <Play className="w-4 h-4 text-cv-text-muted" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="text-sm font-bold text-white truncate">{entry.title}</p>
                    <p className="font-mono text-[10px] text-cv-text-muted tabular-nums">
                      {entry.isSeries ? `S${entry.season || 1} · Ep ${entry.episode || 1} · ` : ''}
                      {formatDurationMs(entry.positionMs)}
                      {entry.durationMs > 0 ? ` / ${formatDurationMs(entry.durationMs)}` : ''}
                    </p>
                    <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                      <div className="h-full bg-cv-accent-red" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-cv-accent-red/18 font-mono text-[10px] font-bold text-cv-accent-red-light shrink-0">
                    Resume
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Sports Reminders */}
      <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-cv-emerald" />
          <h2 className="font-display font-bold text-base text-white">Sports Reminders</h2>
        </div>
        {sportsReminders.length === 0 ? (
          <p className="text-xs text-cv-text-muted py-2">No active match reminders.</p>
        ) : (
          <div className="space-y-2">
            {sportsReminders.map((rem) => (
              <div
                key={rem.matchId}
                className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{rem.matchTitle}</p>
                  <p className="text-xs text-cv-text-muted truncate">
                    {[rem.league, rem.timeDesc].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    removeSportsReminder(rem.matchId);
                    onShowToast('Removed sports reminder');
                  }}
                  aria-label={`Remove reminder for ${rem.matchTitle}`}
                  className="p-1.5 rounded-lg text-cv-text-muted hover:text-cv-accent-red-light cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Recent Searches */}
      <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-cv-accent-red-light" />
            <h2 className="font-display font-bold text-base text-white">Recent Searches</h2>
          </div>
          {searchHistory.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clearSearchHistory();
                onShowToast('Cleared search history');
              }}
              className="text-xs font-semibold text-cv-accent-red-light hover:text-white cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
        {searchHistory.length === 0 ? (
          <p className="text-xs text-cv-text-muted py-2">No recent searches yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {searchHistory.map((item) => (
              <div
                key={item.query}
                className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-full bg-cv-surface-elevated border border-cv-glass-border text-xs text-white"
              >
                <button
                  type="button"
                  onClick={() => onOpenSearchQuery(item.query)}
                  className="hover:text-cv-accent-red-light cursor-pointer"
                >
                  {item.query}
                </button>
                <button
                  type="button"
                  onClick={() => removeSearchHistory(item.query)}
                  aria-label={`Delete search ${item.query}`}
                  className="p-0.5 text-cv-text-muted hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Movie Requests Log */}
      <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Send className="w-4 h-4 text-cv-accent-red-light" />
            <h2 className="font-display font-bold text-base text-white">Movie Requests</h2>
          </div>
          <button
            type="button"
            onClick={onOpenRequest}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 text-cv-accent-red-light text-xs font-bold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Request
          </button>
        </div>

        {movieRequests.length === 0 ? (
          <p className="text-xs text-cv-text-muted py-2">
            Submit a request for any missing movie, drama, or anime.
          </p>
        ) : (
          <div className="space-y-2">
            {movieRequests.map((req) => (
              <div
                key={req.id}
                className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{req.title}</p>
                  <p className="text-xs text-cv-text-muted truncate">
                    {[req.type, req.language, req.notes].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold shrink-0 ${
                    req.status === 'SENT'
                      ? 'bg-cv-emerald/15 text-cv-emerald border border-cv-emerald/35'
                      : 'bg-cv-accent-red/18 text-cv-accent-red-light border border-cv-accent-red/35'
                  }`}
                >
                  {req.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
      </div>

      {/* PIN Setup / Verify Modal */}
      {pinModal && (
        <PinActionModal
          mode={pinModal.mode}
          title={pinModal.title}
          subtitle={pinModal.subtitle}
          onVerifyPin={verifyAppPin}
          onDismiss={() => setPinModal(null)}
          onConfirmPin={(enteredPin) => {
            const action = pinModal.action;
            setPinModal(null);
            if (action === 'enableLock') {
              setAppLock(true, enteredPin);
              onShowToast('App Lock PIN enabled');
            } else if (action === 'disableLock') {
              setAppLock(false);
              onShowToast('App Lock turned off');
            } else if (action === 'changePinVerify') {
              setPinModal({
                mode: 'setup',
                action: 'changePinSetup',
                title: 'Set New App Lock PIN',
                subtitle: 'Choose a new 4-digit PIN.',
              });
            } else if (action === 'changePinSetup') {
              setAppLock(true, enteredPin);
              onShowToast('App Lock PIN updated');
            } else if (action === 'disableKids') {
              setKidsMode(false);
              onShowToast('Only Kids Mode turned off');
            } else if (action === 'openPrivate') {
              if (prefs.familySafe) setFamilySafe(false);
              onOpenAdultMode();
              onShowToast('Private Zone (18+) opened');
            } else if (action === 'hidePrivateForever') {
              setHidePrivateZoneForever(true);
              onShowToast('Private Zone (18+) permanently hidden from app');
            }
          }}
        />
      )}

      {/* Permanent Hide Private Zone Confirmation Modal */}
      {showHidePrivateConfirm && (
        <div
          className="fixed inset-0 z-[1050] bg-black/82 flex items-center justify-center p-4"
          onClick={() => setShowHidePrivateConfirm(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Hide Private Zone Forever"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-cv-surface border border-cv-glass-border-strong p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center shrink-0">
                <EyeOff className="w-4.5 h-4.5 text-cv-accent-red-light" />
              </span>
              <div className="space-y-1">
                <h2 className="font-display font-bold text-base text-white">
                  Hide Private Zone (18+) Forever?
                </h2>
                <p className="text-xs text-cv-text-muted leading-relaxed">
                  Once hidden, all 18+ options and the Private Zone section will disappear permanently from Settings and across Home, Catalog, and Search.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowHidePrivateConfirm(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-cv-text-muted hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowHidePrivateConfirm(false);
                  if (prefs.appLockEnabled && hasAppPin) {
                    setPinModal({
                      mode: 'verify',
                      action: 'hidePrivateForever',
                      title: 'Confirm Hide Forever',
                      subtitle: 'Enter your PIN to permanently remove Private Zone.',
                    });
                    return;
                  }
                  setHidePrivateZoneForever(true);
                  onShowToast('Private Zone (18+) permanently hidden');
                }}
                className="px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold cursor-pointer"
              >
                Hide Forever
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
