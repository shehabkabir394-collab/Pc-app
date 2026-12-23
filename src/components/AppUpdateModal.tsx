import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { AppUpdateInfo } from '../types/media';
import { useBackHandler } from '../data/backNavigation';
import {
  APP_VERSION,
  formatFileSize,
  getNativeInAppUpdater,
  sanitizeMediaUrl,
} from '../data/contentRules';

interface AppUpdateModalProps {
  update: AppUpdateInfo;
  currentVersion?: string;
  onDismiss: () => void;
}

type InAppUpdateStage =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'needs_permission'
  | 'installing'
  | 'started_browser'
  | 'error';

interface NativeUpdateEventDetail {
  state?: string;
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  message?: string;
}

export function AppUpdateModal({
  update,
  currentVersion = APP_VERSION,
  onDismiss,
}: AppUpdateModalProps) {
  const [stage, setStage] = useState<InAppUpdateStage>('idle');
  const [progress, setProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');

  const nativeUpdater = getNativeInAppUpdater();
  const isBusy = stage === 'downloading' || stage === 'verifying';

  const safeDismiss = useCallback(() => {
    if (isBusy) return;
    onDismiss();
  }, [isBusy, onDismiss]);

  useBackHandler(true, safeDismiss);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') safeDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [safeDismiss]);

  useEffect(() => {
    const onNativeProgress = (ev: Event) => {
      const detail = ((ev as CustomEvent<NativeUpdateEventDetail>).detail || {}) as NativeUpdateEventDetail;
      const st = String(detail.state || '');
      if (st === 'downloading') {
        setStage('downloading');
        if (typeof detail.progress === 'number' && Number.isFinite(detail.progress)) {
          setProgress(Math.max(0, Math.min(100, Math.round(detail.progress))));
        }
        if (typeof detail.downloadedBytes === 'number') setDownloadedBytes(detail.downloadedBytes);
        if (typeof detail.totalBytes === 'number') setTotalBytes(detail.totalBytes);
        setErrorMsg('');
      } else if (st === 'verifying') {
        setStage('verifying');
        setProgress(100);
      } else if (st === 'needs_permission') {
        setStage('needs_permission');
        setProgress(100);
      } else if (st === 'installing') {
        setStage('installing');
        setProgress(100);
      } else if (st === 'error') {
        setStage('error');
        setErrorMsg(detail.message || 'Could not download update.');
      }
    };

    window.addEventListener('msbd-apk-update', onNativeProgress);
    return () => {
      window.removeEventListener('msbd-apk-update', onNativeProgress);
    };
  }, []);

  const safeUrl = sanitizeMediaUrl(update.apkUrl);
  if (!safeUrl) return null;

  const cleanCurrent = currentVersion.replace(/^v/i, '');
  const cleanLatest = (update.latestTag || '').replace(/^v/i, '');

  const handleStartInAppUpdate = () => {
    void import('../data/analyticsTelemetry').then((m) => m.trackApkDownloadClick('update_modal'));
    const activeUpdater = getNativeInAppUpdater();
    if (activeUpdater && typeof activeUpdater.startInAppUpdate === 'function') {
      try {
        setErrorMsg('');
        setProgress(0);
        setDownloadedBytes(0);
        setTotalBytes(0);
        setStage('downloading');
        const ok = activeUpdater.startInAppUpdate(safeUrl, update.latestTag);
        if (ok !== false) return;
        setStage('error');
        setErrorMsg('ইন-অ্যাপ আপডেট শুরু করা যায়নি। নিচের লিংক থেকে সরাসরি APK ডাউনলোড করুন।');
        return;
      } catch (err) {
        setStage('error');
        setErrorMsg(
          err instanceof Error && err.message
            ? err.message
            : 'ইন-অ্যাপ আপডেট শুরু করা যায়নি। নিচের লিংক থেকে সরাসরি APK ডাউনলোড করুন।'
        );
        return;
      }
    }

    setStage('started_browser');
    const a = document.createElement('a');
    a.href = safeUrl;
    a.download = `MovieStreamBD-${update.latestTag || 'latest'}.apk`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleOpenPermissionSettings = () => {
    if (nativeUpdater?.openInstallPermissionSettings) {
      nativeUpdater.openInstallPermissionSettings();
    }
  };

  const handleRetryInstall = () => {
    if (nativeUpdater?.retryInstallDownloadedApk) {
      const ok = nativeUpdater.retryInstallDownloadedApk();
      if (ok) setStage('installing');
    } else {
      handleStartInAppUpdate();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      onClick={safeDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New App Update Available"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-3xl bg-gradient-to-b from-[#1A1020] via-[#0F1324] to-[#0A0E1B] border border-cv-accent-red/40 shadow-2xl shadow-black/80 p-5 sm:p-6 space-y-4 relative overflow-hidden"
      >
        {!isBusy && (
          <button
            type="button"
            onClick={safeDismiss}
            aria-label="Close update popup"
            className="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/5 hover:bg-white/15 flex items-center justify-center text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}

        <div className="flex items-center gap-3 pr-8">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cv-accent-red to-cv-accent-red-deep flex items-center justify-center text-white shadow-lg shadow-red-900/50 shrink-0">
            <Sparkles className="w-6 h-6" />
          </div>
          <div>
            <p className="font-mono text-[11px] uppercase tracking-wider text-cv-accent-red-light font-bold">
              New Update Available
            </p>
            <h2 className="font-display font-extrabold text-lg text-white leading-tight mt-0.5">
              নতুন আপডেট এসেছে!
            </h2>
          </div>
        </div>

        <p className="text-xs sm:text-sm text-cv-text-secondary leading-relaxed">
          MovieStream BD-এর নতুন ভার্সন{' '}
          <span className="font-mono font-bold text-white">v{cleanLatest}</span> পাওয়া যাচ্ছে।
          নতুন আপডেটে সব ফিচার ঠিকভাবে চলবে — আপডেট না করা পর্যন্ত এই রিমাইন্ডার বারবার দেখাবে।
        </p>

        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-black/35 border border-cv-glass-border">
          <div>
            <p className="text-[10px] uppercase tracking-wide text-cv-text-dim">Current</p>
            <p className="font-mono text-xs font-bold text-cv-text-muted">v{cleanCurrent}</p>
          </div>
          <ArrowRight className="w-4 h-4 text-cv-accent-red-light shrink-0" />
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-wide text-cv-emerald">Latest</p>
            <p className="font-mono text-xs font-bold text-white">v{cleanLatest}</p>
          </div>
        </div>

        {update.releaseNotes && stage === 'idle' && (
          <div className="px-3.5 py-2.5 rounded-2xl bg-white/[0.03] border border-cv-glass-border/70 max-h-24 overflow-y-auto">
            <p className="text-[11px] text-cv-text-muted whitespace-pre-line leading-relaxed">
              {update.releaseNotes}
            </p>
          </div>
        )}

        {(stage === 'downloading' || stage === 'verifying') && (
          <div className="p-3.5 rounded-2xl bg-black/40 border border-cv-accent-red/30 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-display font-bold text-white">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cv-accent-red-light" />
                {stage === 'verifying' ? 'APK যাচাই হচ্ছে...' : 'অ্যাপের ভেতর ডাউনলোড হচ্ছে...'}
              </span>
              <span className="font-mono font-bold text-cv-accent-red-light tabular-nums">
                {totalBytes > 0 || stage === 'verifying' ? `${progress}%` : '...'}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full bg-gradient-to-r from-cv-accent-red-deep via-cv-accent-red to-cv-accent-red-light transition-all duration-150 ${
                  totalBytes <= 0 && stage === 'downloading' ? 'animate-pulse w-2/3' : ''
                }`}
                style={
                  totalBytes > 0 || stage === 'verifying'
                    ? { width: `${Math.max(4, progress)}%` }
                    : undefined
                }
              />
            </div>
            {downloadedBytes > 0 && (
              <p className="font-mono text-[10px] text-cv-text-muted tabular-nums">
                {formatFileSize(downloadedBytes)}
                {totalBytes > 0 ? ` / ${formatFileSize(totalBytes)}` : ''}
              </p>
            )}
          </div>
        )}

        {stage === 'needs_permission' && (
          <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-400/35 space-y-2.5">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-100 leading-relaxed">
                ডাউনলোড শেষ! অ্যাপের ভেতর থেকে ইনস্টল করতে <b>Install unknown apps</b> পারমিশন অন করে দিন, তারপর অটো ইনস্টল শুরু হবে।
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleOpenPermissionSettings}
                className="flex-1 py-2 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-black font-display text-xs font-extrabold cursor-pointer transition-colors"
              >
                Allow Permission
              </button>
              <button
                type="button"
                onClick={handleRetryInstall}
                className="py-2 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-white font-display text-xs font-bold cursor-pointer transition-colors"
              >
                Install Now
              </button>
            </div>
          </div>
        )}

        {stage === 'installing' && (
          <div className="p-3.5 rounded-2xl bg-cv-emerald/10 border border-cv-emerald/35 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-display font-bold text-cv-emerald-light">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>ডাউনলোড সম্পূর্ণ! ইনস্টলার চালু হচ্ছে...</span>
            </div>
            <button
              type="button"
              onClick={handleRetryInstall}
              className="w-full py-2 px-3 rounded-xl bg-cv-emerald/20 hover:bg-cv-emerald/30 border border-cv-emerald/40 text-cv-emerald-light font-display text-xs font-bold cursor-pointer transition-colors"
            >
              আবার Install চাপুন (Re-open Installer)
            </button>
          </div>
        )}

        {stage === 'error' && (
          <div className="p-3 rounded-2xl bg-red-500/10 border border-red-400/35 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-bold text-red-200">
              <AlertTriangle className="w-4 h-4 text-cv-accent-red shrink-0" />
              <span>ইন-অ্যাপ ডাউনলোড ব্যর্থ হয়েছে</span>
            </div>
            {errorMsg && <p className="text-[11px] text-red-200/80 break-words">{errorMsg}</p>}
          </div>
        )}

        {stage === 'started_browser' && (
          <div className="p-3 rounded-2xl bg-cv-emerald/10 border border-cv-emerald/30 text-xs text-cv-emerald-light leading-relaxed">
            APK ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলে নোটিফিকেশন বার বা Downloads ফোল্ডার থেকে ফাইলটি ট্যাপ করে Install দিন।
          </div>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          {!isBusy && (
            <button
              type="button"
              onClick={safeDismiss}
              className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-cv-glass-border text-xs font-display font-bold text-cv-text-secondary hover:text-white transition-colors cursor-pointer"
            >
              পরে (Later)
            </button>
          )}

          {stage === 'idle' || stage === 'error' ? (
            <button
              type="button"
              onClick={handleStartInAppUpdate}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cv-accent-red-deep to-cv-accent-red hover:brightness-110 text-white font-display text-xs sm:text-sm font-extrabold shadow-lg shadow-red-900/40 transition-all cursor-pointer"
            >
              {stage === 'error' ? <RefreshCw className="w-4 h-4" /> : <Download className="w-4 h-4" />}
              {stage === 'error'
                ? 'আবার চেষ্টা করুন (Retry)'
                : nativeUpdater
                  ? 'ইন-অ্যাপ আপডেট করুন'
                  : 'আপডেট করুন (Update)'}
            </button>
          ) : stage === 'started_browser' ? (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cv-emerald/20 border border-cv-emerald/40 text-cv-emerald-light font-display text-xs font-extrabold transition-all"
            >
              <Download className="w-4 h-4" />
              আবার ডাউনলোড করুন
            </a>
          ) : null}
        </div>

        {(stage === 'error' || stage === 'idle') && (
          <div className="text-center">
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[10px] text-cv-text-dim hover:text-cv-text-muted underline underline-offset-2"
            >
              সরাসরি ব্রাউজার থেকে APK ডাউনলোড করুন
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
