import React, { useEffect, useState } from 'react';
import { Check, Download, Laptop, Monitor, WifiOff, X } from 'lucide-react';
import { useBackHandler } from '../data/backNavigation';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type DetectedOS = 'windows' | 'linux' | 'mac' | 'other';

declare global {
  interface Window {
    MovieStreamDesktop?: {
      isDesktopApp?: boolean;
      platform?: string;
    };
  }
}

export function isDesktopElectronApp(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.MovieStreamDesktop?.isDesktopApp);
}

function detectOS(): DetectedOS {
  if (typeof navigator === 'undefined') return 'other';
  const bridgePlatform = (
    typeof window !== 'undefined' ? window.MovieStreamDesktop?.platform : ''
  )?.toLowerCase();
  if (bridgePlatform === 'win32') return 'windows';
  if (bridgePlatform === 'linux') return 'linux';
  if (bridgePlatform === 'darwin') return 'mac';

  const ua = navigator.userAgent.toLowerCase();
  const platform = (navigator.platform || '').toLowerCase();
  if (/win/.test(platform) || /windows/.test(ua)) return 'windows';
  if (/mac/.test(platform) || /macintosh|mac os x/.test(ua)) return 'mac';
  if (/linux|cros|x11/.test(platform) || /linux|ubuntu|fedora|debian|arch/.test(ua)) return 'linux';
  return 'other';
}

function getStandaloneState(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    isDesktopElectronApp() ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches
  );
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(getStandaloneState);
  const [isNativeDesktop] = useState<boolean>(isDesktopElectronApp);
  const [os] = useState<DetectedOS>(detectOS);

  useEffect(() => {
    const mq = window.matchMedia('(display-mode: standalone)');
    const syncStandalone = () => setIsInstalled(getStandaloneState());

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    mq.addEventListener?.('change', syncStandalone);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mq.removeEventListener?.('change', syncStandalone);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isNativeDesktop,
    os,
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 left-4 z-[65] flex items-center gap-2 rounded-xl bg-amber-600/95 border border-amber-300/40 px-3.5 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-md"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Local archive &amp; saved downloads available.</span>
    </div>
  );
};

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
  onShowToast?: (msg: string) => void;
}

const PC_BASE_DL = 'https://github.com/shehabkabir394-collab/Pc-app/releases/download/pc-latest';
const WIN_SETUP_URL = `${PC_BASE_DL}/MovieStreamBD-Setup.exe`;
const WIN_PORTABLE_URL = `${PC_BASE_DL}/MovieStreamBD-Portable.exe`;
const LINUX_DEB_URL = `${PC_BASE_DL}/MovieStreamBD-Linux.deb`;
const LINUX_APPIMAGE_URL = `${PC_BASE_DL}/MovieStreamBD-Linux.AppImage`;

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  onShowToast,
}) => {
  const { isInstallable, isInstalled, isNativeDesktop, os, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useBackHandler(showGuide, () => setShowGuide(false));

  const osLabel =
    os === 'windows'
      ? 'Windows'
      : os === 'linux'
        ? 'Linux'
        : os === 'mac'
          ? 'macOS'
          : 'PC / Laptop';

  const handleInstallClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) onShowToast?.('MovieStream BD installed on your desktop.');
      return;
    }
    setShowGuide(true);
  };

  if (variant === 'header' && isInstalled) {
    return null;
  }

  const guideModal = showGuide ? (
    <div
      className="fixed inset-0 z-[1060] bg-black/82 flex items-center justify-center p-4"
      onClick={() => setShowGuide(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Download Desktop App"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-[#0B1020] border border-cv-glass-border-strong p-5 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center shrink-0">
              <Laptop className="w-4 h-4 text-cv-accent-red-light" />
            </span>
            <div>
              <h3 className="font-display font-bold text-base text-white">
                MovieStream BD for PC
              </h3>
              <p className="text-[11px] text-cv-text-muted">
                Windows 10/11 &amp; Linux Desktop ({osLabel})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide(false)}
            aria-label="Close install guide"
            className="p-1.5 rounded-lg text-cv-text-muted hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs text-cv-text-muted">
          <div className="p-3.5 rounded-xl bg-cv-surface border border-cv-glass-border space-y-2.5">
            <p className="font-display font-bold text-white">Windows 10 / 11 (.exe)</p>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={WIN_SETUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Setup .exe
              </a>
              <a
                href={WIN_PORTABLE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-cv-surface-elevated hover:bg-white/10 border border-cv-glass-border text-white font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Portable .exe
              </a>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-cv-surface border border-cv-glass-border space-y-2.5">
            <p className="font-display font-bold text-white">Linux (.deb &amp; .AppImage)</p>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={LINUX_DEB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Ubuntu .deb
              </a>
              <a
                href={LINUX_APPIMAGE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-cv-surface-elevated hover:bg-white/10 border border-cv-glass-border text-white font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                .AppImage
              </a>
            </div>
            <p className="font-mono text-[10.5px] text-cv-text-dim break-all">
              sudo apt install ./MovieStreamBD-Linux.deb
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGuide(false)}
            className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-cv-glass-border text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            Close
          </button>
          <a
            href="/downloads"
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-cv-surface-elevated hover:bg-white/10 border border-cv-glass-border text-white font-display text-xs font-bold transition-colors"
          >
            Open Download Page
          </a>
        </div>
      </div>
    </div>
  ) : null;

  if (variant === 'card') {
    return (
      <>
        <section className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-cv-accent-red/15 border border-cv-accent-red/30 flex items-center justify-center shrink-0">
              <Monitor className="w-5 h-5 text-cv-accent-red-light" />
            </span>
            <div className="min-w-0">
              <p className="font-display font-bold text-sm text-white">
                Windows &amp; Linux Desktop App
              </p>
              <p className="text-xs text-cv-text-muted mt-0.5">
                {isNativeDesktop
                  ? `Running as native desktop application on ${osLabel}.`
                  : isInstalled
                    ? `Running as an installed standalone desktop window (${osLabel}).`
                    : 'Download native .exe (Windows) or .AppImage / .deb (Linux) from GitHub Releases.'}
              </p>
            </div>
          </div>

          {isInstalled ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cv-emerald/15 border border-cv-emerald/35 text-cv-emerald text-xs font-display font-bold shrink-0">
              <Check className="w-3.5 h-3.5" />
              {isNativeDesktop ? 'Desktop App' : 'Installed'}
            </span>
          ) : (
            <button
              type="button"
              onClick={handleInstallClick}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isInstallable ? 'Install App' : 'Get PC App'}
            </button>
          )}
        </section>
        {guideModal}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        aria-label="Download Windows or Linux desktop app"
        title="Download Windows / Linux App"
        className="hidden sm:inline-flex h-9 px-3 rounded-lg bg-cv-surface border border-cv-glass-border hover:border-cv-accent-red/50 text-cv-text-primary hover:text-white items-center gap-1.5 text-xs font-medium transition-colors shrink-0 cursor-pointer whitespace-nowrap"
      >
        <Download className="w-3.5 h-3.5 text-cv-accent-red-light" />
        <span>Get PC App</span>
      </button>
      {guideModal}
    </>
  );
};
