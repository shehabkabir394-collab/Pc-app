import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  Loader2,
  X,
} from 'lucide-react';
import type { AppUpdateInfo } from '../types/media';
import { useBackHandler } from '../data/backNavigation';
import {
  APP_VERSION,
  getDesktopBridge,
  sanitizeMediaUrl,
  type DesktopUpdateProgress,
} from '../data/contentRules';

interface AppUpdateModalProps {
  update: AppUpdateInfo;
  currentVersion?: string;
  onDismiss: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AppUpdateModal({
  update,
  currentVersion = APP_VERSION,
  onDismiss,
}: AppUpdateModalProps) {
  const bridge = getDesktopBridge();
  const isElectron = Boolean(bridge?.isDesktopApp);
  const platform =
    bridge?.platform ||
    (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent || '')
      ? 'win32'
      : typeof navigator !== 'undefined' && /linux/i.test(navigator.userAgent || '')
        ? 'linux'
        : 'unknown');
  const isLinux = platform === 'linux';
  const isWindows = platform === 'win32';

  const [linuxPkg, setLinuxPkg] = useState<'deb' | 'appimage'>('deb');
  const [progress, setProgress] = useState<DesktopUpdateProgress>({
    status: 'idle',
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });

  const safeDismiss = useCallback(() => {
    if (progress.status === 'downloading') {
      void bridge?.cancelUpdateDownload?.();
    }
    onDismiss();
  }, [bridge, onDismiss, progress.status]);

  useBackHandler(true, safeDismiss);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') safeDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [safeDismiss]);

  useEffect(() => {
    if (!bridge?.onUpdateProgress) return;
    return bridge.onUpdateProgress((payload) => {
      setProgress(payload);
    });
  }, [bridge]);

  const repoSlug = update.githubRepo || 'shehabkabir394-collab/Pc-app';
  const baseDl = `https://github.com/${repoSlug}/releases/download/pc-latest`;
  const winSetupUrl = update.windowsSetupUrl || update.apkUrl || `${baseDl}/MovieStreamBD-Setup.exe`;
  const winPortableUrl = update.windowsPortableUrl || `${baseDl}/MovieStreamBD-Portable.exe`;
  const linuxDebUrl = update.linuxDebUrl || `${baseDl}/MovieStreamBD-Linux.deb`;
  const linuxAppImageUrl = update.linuxAppImageUrl || `${baseDl}/MovieStreamBD-Linux.AppImage`;

  const selectedDownloadUrl = isLinux
    ? linuxPkg === 'deb'
      ? linuxDebUrl
      : linuxAppImageUrl
    : winSetupUrl;
  const selectedFilename = isLinux
    ? linuxPkg === 'deb'
      ? 'MovieStreamBD-Linux.deb'
      : 'MovieStreamBD-Linux.AppImage'
    : 'MovieStreamBD-Setup.exe';

  const safeUrl = sanitizeMediaUrl(selectedDownloadUrl);
  const safeReleasePage = sanitizeMediaUrl(
    `https://github.com/${repoSlug}/releases/tag/${encodeURIComponent(update.latestTag || 'pc-latest')}`
  );
  if (!safeUrl) return null;

  const cleanCurrent = currentVersion.replace(/^v/i, '');
  const cleanLatest = (update.version || update.latestTag || 'latest').replace(/^v/i, '');

  const handleInAppUpdate = async () => {
    if (!bridge?.downloadAndInstallUpdate) return;
    setProgress({ status: 'downloading', receivedBytes: 0, totalBytes: 0, percent: 0 });
    const res = await bridge.downloadAndInstallUpdate(safeUrl, selectedFilename);
    if (!res?.ok) {
      setProgress({
        status: 'error',
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        error: res?.error || 'Download failed. Try downloading from GitHub.',
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4"
      onClick={safeDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Desktop App Update Available"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-[#0B1020] border border-cv-glass-border-strong shadow-2xl shadow-black/80 p-6 space-y-5 relative"
      >
        <button
          type="button"
          onClick={safeDismiss}
          aria-label="Close update dialog"
          className="absolute top-4 right-4 w-8 h-8 rounded-lg bg-white/5 hover:bg-white/12 flex items-center justify-center text-cv-text-muted hover:text-white transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div className="w-11 h-11 rounded-xl bg-cv-accent-red/16 border border-cv-accent-red/35 flex items-center justify-center text-cv-accent-red-light shrink-0">
            <Laptop className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display font-bold text-lg text-white leading-tight">
              Update Available
            </h2>
            <p className="text-xs text-cv-text-muted mt-0.5">
              {isLinux
                ? 'Linux (.deb & .AppImage)'
                : isWindows
                  ? 'Windows (.exe Installer)'
                  : 'Windows (.exe) & Linux (.deb / .AppImage)'}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#060914] border border-cv-glass-border">
          <div>
            <p className="text-[11px] text-cv-text-dim">Installed</p>
            <p className="font-mono text-sm font-semibold text-cv-text-muted tabular-nums">
              v{cleanCurrent}
            </p>
          </div>
          <ArrowRight className="w-4 h-4 text-cv-accent-red-light shrink-0" />
          <div className="text-right">
            <p className="text-[11px] text-cv-emerald">New Version</p>
            <p className="font-mono text-sm font-semibold text-white tabular-nums">
              v{cleanLatest}
            </p>
          </div>
        </div>

        {isLinux && progress.status === 'idle' && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setLinuxPkg('deb')}
              className={`h-9 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                linuxPkg === 'deb'
                  ? 'bg-cv-accent-red/18 border-cv-accent-red/50 text-white'
                  : 'bg-white/[0.03] border-cv-glass-border text-cv-text-muted hover:text-white'
              }`}
            >
              Ubuntu / Debian (.deb)
            </button>
            <button
              type="button"
              onClick={() => setLinuxPkg('appimage')}
              className={`h-9 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                linuxPkg === 'appimage'
                  ? 'bg-cv-accent-red/18 border-cv-accent-red/50 text-white'
                  : 'bg-white/[0.03] border-cv-glass-border text-cv-text-muted hover:text-white'
              }`}
            >
              Portable (.AppImage)
            </button>
          </div>
        )}

        {update.releaseNotes && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white/[0.03] border border-cv-glass-border max-h-24 overflow-y-auto">
            <p className="text-xs text-cv-text-muted whitespace-pre-line leading-relaxed">
              {update.releaseNotes}
            </p>
          </div>
        )}

        {progress.status === 'downloading' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-white font-medium inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cv-accent-red-light" />
                Downloading {selectedFilename}
              </span>
              <span className="font-mono text-cv-text-muted tabular-nums">
                {progress.percent >= 0 ? `${progress.percent}%` : formatBytes(progress.receivedBytes)}
              </span>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-cv-accent-red-deep transition-[width] duration-150"
                style={{ width: `${Math.max(4, progress.percent)}%` }}
              />
            </div>
            {progress.totalBytes > 0 && (
              <p className="text-[11px] font-mono text-cv-text-dim tabular-nums text-right">
                {formatBytes(progress.receivedBytes)} / {formatBytes(progress.totalBytes)}
              </p>
            )}
          </div>
        )}

        {progress.status === 'installing' && (
          <div className="px-3.5 py-2.5 rounded-xl bg-cv-emerald/12 border border-cv-emerald/35 flex items-center gap-2 text-xs text-cv-emerald font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Download complete! Opening installer…
          </div>
        )}

        {progress.status === 'error' && (
          <div className="px-3.5 py-2.5 rounded-xl bg-cv-accent-red/12 border border-cv-accent-red/35 text-xs text-cv-accent-red-light">
            {progress.error}
          </div>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={safeDismiss}
            className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-cv-glass-border text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            {progress.status === 'downloading' ? 'Cancel' : 'Later'}
          </button>

          {isElectron && bridge?.downloadAndInstallUpdate ? (
            <button
              type="button"
              disabled={progress.status === 'downloading' || progress.status === 'installing'}
              onClick={handleInAppUpdate}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red disabled:opacity-60 text-white font-display text-xs font-bold transition-colors cursor-pointer"
            >
              {progress.status === 'downloading' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Updating…
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  Update Now
                </>
              )}
            </button>
          ) : (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors"
            >
              <Download className="w-4 h-4" />
              Download {isLinux ? (linuxPkg === 'deb' ? '.deb' : '.AppImage') : '.exe'}
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] text-cv-text-dim pt-1 border-t border-cv-glass-border/60">
          {isWindows && winPortableUrl ? (
            <a
              href={sanitizeMediaUrl(winPortableUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors"
            >
              Portable .exe
            </a>
          ) : (
            <span>Both Windows &amp; Linux updated together</span>
          )}
          {safeReleasePage && (
            <a
              href={safeReleasePage}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors inline-flex items-center gap-1"
            >
              Release Notes
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
