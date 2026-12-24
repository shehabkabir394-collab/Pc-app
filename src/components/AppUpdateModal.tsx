import React, { useCallback, useEffect } from 'react';
import { ArrowRight, Download, ExternalLink, Laptop, X } from 'lucide-react';
import type { AppUpdateInfo } from '../types/media';
import { useBackHandler } from '../data/backNavigation';
import { APP_VERSION, sanitizeMediaUrl } from '../data/contentRules';

interface AppUpdateModalProps {
  update: AppUpdateInfo;
  currentVersion?: string;
  onDismiss: () => void;
}

export function AppUpdateModal({
  update,
  currentVersion = APP_VERSION,
  onDismiss,
}: AppUpdateModalProps) {
  const safeDismiss = useCallback(() => {
    onDismiss();
  }, [onDismiss]);

  useBackHandler(true, safeDismiss);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') safeDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [safeDismiss]);

  const rawReleaseUrl =
    update.apkUrl ||
    (update.githubRepo
      ? `https://github.com/${update.githubRepo}/releases/tag/${encodeURIComponent(update.latestTag || 'pc-latest')}`
      : 'https://github.com/shehabkabir394-collab/Pc-app/releases/tag/pc-latest');
  const safeUrl = sanitizeMediaUrl(rawReleaseUrl);
  if (!safeUrl) return null;

  const cleanCurrent = currentVersion.replace(/^v/i, '');
  const cleanLatest = (update.latestTag || 'pc-latest').replace(/^v/i, '');

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      onClick={safeDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Desktop App Update Available"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-[#0C1222] border border-cv-glass-border-strong shadow-2xl shadow-black/80 p-6 space-y-5 relative"
      >
        <button
          type="button"
          onClick={safeDismiss}
          aria-label="Close update dialog"
          className="absolute top-4 right-4 w-8 h-8 rounded-lg bg-white/5 hover:bg-white/15 flex items-center justify-center text-cv-text-muted hover:text-white transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div className="w-11 h-11 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/35 flex items-center justify-center text-cv-accent-red-light shrink-0">
            <Laptop className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display font-bold text-lg text-white leading-tight">
              Desktop Update Available
            </h2>
            <p className="text-xs text-cv-text-muted mt-0.5">
              Windows (.exe) &amp; Linux (.AppImage / .deb)
            </p>
          </div>
        </div>

        <p className="text-sm text-cv-text-muted leading-relaxed">
          A newer release of MovieStream BD for Windows and Linux is ready on GitHub Releases.
        </p>

        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-black/30 border border-cv-glass-border">
          <div>
            <p className="text-xs text-cv-text-dim">Current</p>
            <p className="font-mono text-sm font-semibold text-cv-text-muted tabular-nums">
              v{cleanCurrent}
            </p>
          </div>
          <ArrowRight className="w-4 h-4 text-cv-accent-red-light shrink-0" />
          <div className="text-right">
            <p className="text-xs text-cv-emerald">Latest Release</p>
            <p className="font-mono text-sm font-semibold text-white tabular-nums">
              {cleanLatest}
            </p>
          </div>
        </div>

        {update.releaseNotes && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white/[0.03] border border-cv-glass-border max-h-28 overflow-y-auto">
            <p className="text-xs text-cv-text-muted whitespace-pre-line leading-relaxed">
              {update.releaseNotes}
            </p>
          </div>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={safeDismiss}
            className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-cv-glass-border text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            Later
          </button>
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors"
          >
            <Download className="w-4 h-4" />
            Download Release
            <ExternalLink className="w-3.5 h-3.5 opacity-80" />
          </a>
        </div>
      </div>
    </div>
  );
}
