import React, { useEffect, useState } from 'react';
import { Check, Download, Laptop, Monitor, Smartphone, WifiOff, X } from 'lucide-react';
import { useBackHandler } from '../data/backNavigation';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type DetectedOS = 'windows' | 'linux' | 'mac' | 'android' | 'ios' | 'other';

function detectOS(): DetectedOS {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent.toLowerCase();
  const platform = (navigator.platform || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/win/.test(platform) || /windows/.test(ua)) return 'windows';
  if (/mac/.test(platform) || /macintosh|mac os x/.test(ua)) return 'mac';
  if (/linux|cros|x11/.test(platform) || /linux|ubuntu|fedora|debian|arch/.test(ua)) return 'linux';
  return 'other';
}

function getStandaloneState(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(getStandaloneState);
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
    isIOS: os === 'ios',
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
      <span>Offline Mode — Cached app shell &amp; saved downloads available.</span>
    </div>
  );
};

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
  onShowToast?: (msg: string) => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  onShowToast,
}) => {
  const { isInstallable, isInstalled, isIOS, os, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useBackHandler(showGuide, () => setShowGuide(false));

  const osLabel =
    os === 'windows'
      ? 'Windows PC'
      : os === 'linux'
        ? 'Linux'
        : os === 'mac'
          ? 'macOS'
          : os === 'android'
            ? 'Android'
            : os === 'ios'
              ? 'iPhone / iPad'
              : 'Desktop / Mobile';

  const handleInstallClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) onShowToast?.('MovieStream BD installed as a standalone app!');
      return;
    }
    setShowGuide(true);
  };

  if (variant === 'header' && isInstalled) {
    return null;
  }

  const guideModal = showGuide ? (
    <div
      className="fixed inset-0 z-[1060] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => setShowGuide(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Install MovieStream BD"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-cv-surface border border-cv-glass-border-strong p-5 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center shrink-0">
              {isIOS || os === 'android' ? (
                <Smartphone className="w-4.5 h-4.5 text-cv-accent-red-light" />
              ) : (
                <Laptop className="w-4.5 h-4.5 text-cv-accent-red-light" />
              )}
            </span>
            <div>
              <h3 className="font-display font-bold text-base text-white">
                Install MovieStream BD
              </h3>
              <p className="text-[11px] text-cv-text-muted">
                Detected platform: {osLabel}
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

        <div className="space-y-2.5 text-xs text-cv-text-muted leading-relaxed">
          {isIOS ? (
            <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border space-y-1.5">
              <p className="font-display font-bold text-white">iPhone / iPad (Safari)</p>
              <p>1. Tap the <strong className="text-white">Share</strong> button in the Safari toolbar.</p>
              <p>2. Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.</p>
              <p>3. Tap <strong className="text-white">Add</strong> to launch full-screen.</p>
            </div>
          ) : (
            <>
              <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border space-y-1.5">
                <p className="font-display font-bold text-white">Windows 10 / 11 &amp; Linux (Chrome / Edge / Brave)</p>
                <p>1. Open this site in <strong className="text-white">Chrome</strong>, <strong className="text-white">Edge</strong>, or <strong className="text-white">Brave</strong>.</p>
                <p>2. Click the <strong className="text-white">Install icon</strong> inside the right side of the address bar (or Menu → <strong className="text-white">Install MovieStream BD</strong>).</p>
                <p>3. Pin it to your Taskbar, Desktop, or Linux App Launcher — it opens like a native desktop app.</p>
              </div>
              <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border space-y-1.5">
                <p className="font-display font-bold text-white">Run locally on Windows / Linux PC</p>
                <p>On Windows, double-click <span className="font-mono text-cv-accent-red-light">start-windows.bat</span>. On Linux/macOS, run <span className="font-mono text-cv-accent-red-light">./start-linux.sh</span> (or <span className="font-mono text-cv-accent-red-light">npm install &amp;&amp; npm run build &amp;&amp; npm start</span>).</p>
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowGuide(false)}
          className="w-full py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  ) : null;

  if (variant === 'card') {
    return (
      <>
        <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-cv-accent-red/18 border border-cv-accent-red/35 flex items-center justify-center shrink-0">
              <Monitor className="w-5 h-5 text-cv-accent-red-light" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-display font-bold text-sm text-white">
                  Desktop &amp; Laptop App
                </p>
                <span className="px-1.5 py-0.5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-[10px] font-semibold text-cv-text-muted">
                  Windows · Linux · macOS
                </span>
              </div>
              <p className="text-xs text-cv-text-muted mt-0.5">
                {isInstalled
                  ? `Running as an installed standalone app (${osLabel}).`
                  : `Install MovieStream BD on your ${osLabel} for a dedicated window, taskbar icon, and faster launch.`}
              </p>
            </div>
          </div>

          {isInstalled ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cv-emerald/15 border border-cv-emerald/35 text-cv-emerald text-xs font-display font-bold shrink-0">
              <Check className="w-3.5 h-3.5" />
              Installed
            </span>
          ) : (
            <button
              type="button"
              onClick={handleInstallClick}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isInstallable ? 'Install App' : 'How to Install'}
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
        aria-label="Install app on PC, laptop, or mobile"
        title="Install MovieStream BD"
        className="hidden sm:inline-flex h-9 px-2.5 rounded-full bg-cv-surface border border-cv-glass-border hover:border-cv-accent-red/50 text-cv-text-primary hover:text-white items-center gap-1.5 font-mono text-[11px] font-semibold transition-colors shrink-0 cursor-pointer whitespace-nowrap"
      >
        <Download className="w-3.5 h-3.5 text-cv-accent-red-light" />
        <span className="hidden lg:inline">Install</span>
      </button>
      {guideModal}
    </>
  );
};
