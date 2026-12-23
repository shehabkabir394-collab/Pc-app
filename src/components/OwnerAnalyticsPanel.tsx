import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Download,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Users,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  signInWithGooglePopup,
  signOutFirebase,
  subscribeAuthState,
} from '../data/firebaseClient';
import {
  checkIsVerifiedAdmin,
  fetchOwnerAnalyticsSummary,
  subscribeRecentDevicesLive,
  type ActiveDeviceRecord,
  type OwnerAnalyticsSummary,
} from '../data/analyticsService';
import { MovieApiService } from '../data/apiService';
import type { ApkReleaseDownloadStat } from '../types/media';

interface OwnerAnalyticsPanelProps {
  onShowToast: (msg: string) => void;
}

function formatRelativeTime(tsMs: number): string {
  if (!tsMs) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

class AnalyticsErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { errorMessage: string | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { errorMessage: null };
  }

  static getDerivedStateFromError(error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    return { errorMessage: raw };
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <section className="p-5 rounded-2xl bg-cv-surface border border-cv-accent-red/35 text-xs text-red-200">
          Analytics temporarily unavailable. Please refresh or sign in again.
        </section>
      );
    }
    return this.props.children;
  }
}

export function OwnerAnalyticsPanel(props: OwnerAnalyticsPanelProps) {
  return (
    <AnalyticsErrorBoundary>
      <OwnerAnalyticsPanelInner {...props} />
    </AnalyticsErrorBoundary>
  );
}

function OwnerAnalyticsPanelInner({ onShowToast }: OwnerAnalyticsPanelProps) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [checkingRole, setCheckingRole] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  const [loadingStats, setLoadingStats] = useState(false);
  const [stats, setStats] = useState<OwnerAnalyticsSummary | null>(null);
  const [liveDevices, setLiveDevices] = useState<ActiveDeviceRecord[]>([]);
  const [githubStats, setGithubStats] = useState<{
    githubRepo: string;
    totalApkDownloads: number;
    latestApkDownloads: number;
    latestTag: string;
    releaseBreakdown: ApkReleaseDownloadStat[];
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    let active = true;
    const unsub = subscribeAuthState((nextUser) => {
      if (!active) return;
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setIsAdmin(false);
        setStats(null);
        setLiveDevices([]);
        setErrorMsg('');
        return;
      }
      setCheckingRole(true);
      void checkIsVerifiedAdmin(nextUser)
        .then((ok) => {
          if (active) setIsAdmin(ok);
        })
        .finally(() => {
          if (active) setCheckingRole(false);
        });
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const loadAnalytics = useCallback(async () => {
    if (!authReady || !isAdmin) return;
    setLoadingStats(true);
    setErrorMsg('');
    try {
      const [fbSummary, ghSummary] = await Promise.all([
        fetchOwnerAnalyticsSummary(5),
        MovieApiService.getAppReleaseStats().catch(() => null),
      ]);
      setStats(fbSummary);
      setLiveDevices(fbSummary.recentDevices);
      if (ghSummary) {
        setGithubStats(ghSummary);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.toLowerCase().includes('quota')) {
        setErrorMsg('Firestore daily free quota exceeded. Stats will reset tomorrow.');
      } else {
        setErrorMsg('Could not load Firestore analytics. Check permissions or network.');
      }
    } finally {
      setLoadingStats(false);
    }
  }, [authReady, isAdmin]);

  useEffect(() => {
    if (!authReady || !isAdmin) return;
    void loadAnalytics();

    const unsubLive = subscribeRecentDevicesLive(
      (devices) => {
        setLiveDevices(devices);
      },
      (err) => {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('quota')) {
          setErrorMsg('Firestore daily quota limit reached.');
        }
      }
    );

    return () => {
      unsubLive();
    };
  }, [authReady, isAdmin, loadAnalytics]);

  const liveCountDisplay = useMemo(() => {
    const cutoff = Date.now() - 5 * 60_000;
    const recentLive = liveDevices.filter((d) => d.lastSeenMs >= cutoff).length;
    return Math.max(stats?.liveOnlineCount ?? 0, recentLive);
  }, [liveDevices, stats?.liveOnlineCount]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setErrorMsg('');
    try {
      await signInWithGooglePopup();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in cancelled';
      if (!msg.toLowerCase().includes('popup-closed')) {
        onShowToast('Google sign-in failed. Please allow popup.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase();
    onShowToast('Signed out of Owner Analytics');
  };

  return (
    <section className="p-5 rounded-2xl bg-gradient-to-br from-[#0F172A] via-cv-surface to-[#160F1D] border border-cv-glass-border-strong space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center text-cv-accent-red-light shrink-0">
            <BarChart3 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="font-display font-bold text-base text-white">
              Owner Analytics &amp; App Stats
            </h2>
            <p className="text-[11px] text-cv-text-muted">
              Live online users, unique Android/Web devices &amp; APK downloads
            </p>
          </div>
        </div>

        {user && (
          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                disabled={loadingStats}
                onClick={() => void loadAnalytics()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-cv-glass-border text-xs font-semibold text-cv-text-muted hover:text-white cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        )}
      </div>

      {!authReady || checkingRole ? (
        <div className="py-4 flex items-center gap-2 text-xs text-cv-text-muted">
          <Loader2 className="w-4 h-4 animate-spin text-cv-accent-red-light" />
          <span>Checking owner session...</span>
        </div>
      ) : !user ? (
        <div className="p-4 rounded-xl bg-black/30 border border-cv-glass-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs sm:text-sm font-semibold text-white">
              Sign in with the owner Google account to view live stats
            </p>
            <p className="text-[11px] text-cv-text-muted">
              Restricted to authorized app owner/admin accounts.
            </p>
          </div>
          <button
            type="button"
            disabled={signingIn}
            onClick={() => void handleSignIn()}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold shrink-0 cursor-pointer"
          >
            {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
            Owner Sign In
          </button>
        </div>
      ) : !isAdmin ? (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-semibold text-white">
              Signed in as {user.email || 'Unknown account'}
            </p>
            <p className="text-cv-text-muted">
              This account does not have Owner Analytics permission. Switch to an authorized admin account to view live usage and download statistics.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/35 text-xs text-red-200">
              {errorMsg}
            </div>
          )}

          {/* 4 Main Live KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3.5 rounded-xl bg-black/35 border border-cv-emerald/35 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-cv-text-muted">Live Now (5m)</span>
                <span className="w-2 h-2 rounded-full bg-cv-emerald animate-pulse" />
              </div>
              <p className="font-display font-extrabold text-2xl text-white tabular-nums">
                {loadingStats && !stats ? '—' : liveCountDisplay}
              </p>
              <p className="text-[10px] text-cv-emerald">Active right now</p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/35 border border-cv-glass-border space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-cv-text-muted">Active Today</span>
                <Activity className="w-3.5 h-3.5 text-cv-accent-red-light" />
              </div>
              <p className="font-display font-extrabold text-2xl text-white tabular-nums">
                {loadingStats && !stats ? '—' : stats?.activeTodayCount ?? 0}
              </p>
              <p className="text-[10px] text-cv-text-muted">Unique devices today</p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/35 border border-cv-glass-border space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-cv-text-muted">Total Installs</span>
                <Users className="w-3.5 h-3.5 text-sky-400" />
              </div>
              <p className="font-display font-extrabold text-2xl text-white tabular-nums">
                {loadingStats && !stats ? '—' : stats?.totalDevicesCount ?? 0}
              </p>
              <p className="text-[10px] text-cv-text-muted tabular-nums">
                APK {stats?.androidDevicesCount ?? 0} · Web {stats?.webDevicesCount ?? 0}
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/35 border border-amber-500/30 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-cv-text-muted">APK Downloads</span>
                <Download className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <p className="font-display font-extrabold text-2xl text-white tabular-nums">
                {loadingStats && !stats
                  ? '—'
                  : (githubStats?.totalApkDownloads ?? 0) + (stats?.inAppDownloadClicksCount ?? 0)}
              </p>
              <p className="text-[10px] text-amber-300/90 tabular-nums">
                GitHub {githubStats?.totalApkDownloads ?? 0} · In-app {stats?.inAppDownloadClicksCount ?? 0}
              </p>
            </div>
          </div>

          {/* GitHub APK Release Breakdown */}
          {githubStats && githubStats.releaseBreakdown.length > 0 && (
            <div className="p-3.5 rounded-xl bg-black/25 border border-cv-glass-border space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-white">
                  GitHub Releases ({githubStats.githubRepo})
                </p>
                <span className="font-mono text-[10px] text-cv-text-muted">
                  Latest: {githubStats.latestTag} ({githubStats.latestApkDownloads} DL)
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {githubStats.releaseBreakdown.slice(0, 4).map((rel) => (
                  <div
                    key={rel.tag}
                    className="px-2.5 py-2 rounded-lg bg-cv-surface-elevated border border-cv-glass-border/70 flex items-center justify-between gap-2"
                  >
                    <span className="font-mono text-[11px] font-bold text-white truncate">
                      {rel.tag}
                    </span>
                    <span className="font-mono text-[11px] font-bold text-amber-400 tabular-nums">
                      {rel.downloads}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live Recent Active Devices */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-black/25 border border-cv-glass-border space-y-2">
              <p className="text-xs font-bold text-white">Recent Active Users</p>
              {liveDevices.length === 0 ? (
                <p className="text-[11px] text-cv-text-muted py-2">No device activity recorded yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                  {liveDevices.slice(0, 10).map((dev) => {
                    const isOnline = Date.now() - dev.lastSeenMs < 5 * 60_000;
                    return (
                      <div
                        key={dev.deviceId}
                        className="px-2.5 py-2 rounded-lg bg-cv-surface-elevated/80 border border-cv-glass-border/60 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {dev.platform === 'android' ? (
                            <Smartphone className="w-3.5 h-3.5 text-cv-emerald shrink-0" />
                          ) : (
                            <Globe className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="font-mono text-[11px] font-semibold text-white truncate">
                              {dev.platform === 'android' ? 'Android APK' : 'Web'} · v{dev.appVersion}
                            </p>
                            <p className="font-mono text-[10px] text-cv-text-muted truncate">
                              {dev.sessionsCount} sessions · ID {dev.deviceId.slice(-6)}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`font-mono text-[10px] font-bold shrink-0 ${
                            isOnline ? 'text-cv-emerald' : 'text-cv-text-muted'
                          }`}
                        >
                          {isOnline ? '● LIVE' : formatRelativeTime(dev.lastSeenMs)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-black/25 border border-cv-glass-border space-y-2">
              <p className="text-xs font-bold text-white">Recent In-App APK Download Clicks</p>
              {!stats || stats.recentDownloads.length === 0 ? (
                <p className="text-[11px] text-cv-text-muted py-2">
                  No in-app APK download clicks logged yet.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                  {stats.recentDownloads.slice(0, 10).map((ev) => (
                    <div
                      key={ev.id}
                      className="px-2.5 py-2 rounded-lg bg-cv-surface-elevated/80 border border-cv-glass-border/60 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-[11px] font-semibold text-white truncate">
                          {ev.source} · {ev.platform}
                        </p>
                        <p className="font-mono text-[10px] text-cv-text-muted truncate">
                          v{ev.appVersion} · ID {ev.deviceId.slice(-6)}
                        </p>
                      </div>
                      <span className="font-mono text-[10px] text-amber-300 shrink-0">
                        {formatRelativeTime(ev.createdAtMs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
