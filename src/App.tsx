import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  Clapperboard,
  Compass,
  Download,
  Film,
  HardDrive,
  Home,
  Play,
  Plus,
  Radio,
  Settings,
  Tv,
  User,
  X,
} from 'lucide-react';
import type { AppRoute, AppUpdateInfo, MediaItem, NotificationItem } from './types/media';
import { MovieApiService } from './data/apiService';
import {
  exitAnyActiveFullscreen,
  runTopBackOverlayHandler,
} from './data/backNavigation';
import {
  APP_VERSION,
  getDesktopBridge,
  getDesktopDownloadManager,
  isAdultCategoryPath,
  isKidsBlockedCategoryPath,
  resolveApiUrl,
} from './data/contentRules';
import { AppStoreProvider, useAppStore } from './data/store';
import { MovieStreamLogoMark, MovieStreamTopBar } from './components/MovieComponents';
import { OfflineIndicator } from './components/PWAInstallButton';
import { SplashIntro } from './components/SplashIntro';
import { HomeScreen } from './screens/HomeScreen';

const AppLockOverlay = lazy(() =>
  import('./components/AppLockOverlay').then((m) => ({ default: m.AppLockOverlay }))
);
const AppUpdateModal = lazy(() =>
  import('./components/AppUpdateModal').then((m) => ({ default: m.AppUpdateModal }))
);
const SearchOverlayDialog = lazy(() =>
  import('./components/DiscoveryModals').then((m) => ({ default: m.SearchOverlayDialog }))
);
const NotificationsSheet = lazy(() =>
  import('./components/DiscoveryModals').then((m) => ({ default: m.NotificationsSheet }))
);
const RequestMovieDialog = lazy(() =>
  import('./components/DiscoveryModals').then((m) => ({ default: m.RequestMovieDialog }))
);

const CatalogScreen = lazy(() =>
  import('./screens/CatalogScreen').then((m) => ({ default: m.CatalogScreen }))
);
const PlatformScreen = lazy(() =>
  import('./screens/PlatformScreen').then((m) => ({ default: m.PlatformScreen }))
);
const SportsScreen = lazy(() =>
  import('./screens/SportsScreen').then((m) => ({ default: m.SportsScreen }))
);
const DownloadsScreen = lazy(() =>
  import('./screens/DownloadsScreen').then((m) => ({ default: m.DownloadsScreen }))
);
const AccountScreen = lazy(() =>
  import('./screens/AccountScreen').then((m) => ({ default: m.AccountScreen }))
);
const WatchScreen = lazy(() =>
  import('./screens/WatchScreen').then((m) => ({ default: m.WatchScreen }))
);
const DownloadCenterScreen = lazy(() =>
  import('./screens/DownloadCenterScreen').then((m) => ({ default: m.DownloadCenterScreen }))
);
const DownloadServerScreen = lazy(() =>
  import('./screens/DownloadServerScreen').then((m) => ({ default: m.DownloadServerScreen }))
);
const ReelsScreen = lazy(() =>
  import('./screens/ReelsScreen').then((m) => ({ default: m.ReelsScreen }))
);
const OwnerAnalyticsPanel = lazy(() =>
  import('./components/OwnerAnalyticsPanel').then((m) => ({ default: m.OwnerAnalyticsPanel }))
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-[60vh] w-full">
      <div className="h-0.5 w-full bg-cv-surface overflow-hidden">
        <div className="h-full w-1/3 bg-gradient-to-r from-cv-accent-red-deep via-cv-accent-red to-cv-accent-red-light animate-pulse" />
      </div>
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 space-y-4">
        <div className="h-48 sm:h-64 rounded-2xl bg-cv-surface/75 border border-cv-glass-border animate-pulse" />
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[2/3] rounded-xl bg-cv-surface/70 border border-cv-glass-border/60 animate-pulse"
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function serializeRouteHash(route: AppRoute): string {
  const qs = new URLSearchParams();
  switch (route.name) {
    case 'home':
      return '#/home';
    case 'catalog':
      if (route.category) qs.set('cat', route.category);
      if (route.ranking) qs.set('rank', route.ranking);
      if (route.query) qs.set('q', route.query);
      return `#/catalog${qs.toString() ? `?${qs}` : ''}`;
    case 'platform':
      qs.set('name', route.platformName);
      return `#/platform?${qs}`;
    case 'sports':
      if (route.leagueId) qs.set('league', route.leagueId);
      return `#/sports${qs.toString() ? `?${qs}` : ''}`;
    case 'downloads':
      if (route.initialTab) qs.set('tab', route.initialTab);
      return `#/saved${qs.toString() ? `?${qs}` : ''}`;
    case 'account':
      return '#/me';
    case 'watch':
      qs.set('path', route.path);
      if (route.title) qs.set('title', route.title);
      if (route.offlineId) qs.set('offline', route.offlineId);
      return `#/watch?${qs}`;
    case 'downloadCenter':
      qs.set('path', route.path);
      if (route.title) qs.set('title', route.title);
      if (typeof route.episodeIndex === 'number' && route.episodeIndex > 0) {
        qs.set('ep', String(route.episodeIndex));
      }
      return `#/download?${qs}`;
    case 'downloadServer':
      qs.set('t', route.token);
      if (route.title) qs.set('title', route.title);
      if (route.quality) qs.set('quality', route.quality);
      if (route.sizeText) qs.set('size', route.sizeText);
      if (route.filename) qs.set('filename', route.filename);
      if (route.path) qs.set('path', route.path);
      if (route.poster) qs.set('poster', route.poster);
      if (route.fallbackMp4Url) qs.set('fallback', route.fallbackMp4Url);
      return `#/download-server?${qs}`;
    case 'reels':
      if (route.initialId) qs.set('id', route.initialId);
      return `#/reels${qs.toString() ? `?${qs}` : ''}`;
    case 'ownerAnalytics':
      return '#/owner';
  }
}

function parseRouteHash(hash: string): AppRoute {
  if (typeof window !== 'undefined') {
    const pageQs = new URLSearchParams(window.location.search || '');
    if (pageQs.get('owner') === '1') {
      return { name: 'ownerAnalytics' };
    }
  }
  const clean = (hash || '').replace(/^#/, '');
  const [rawPath, rawQuery] = clean.split('?');
  const qs = new URLSearchParams(rawQuery || '');
  switch (rawPath) {
    case '/catalog':
      return {
        name: 'catalog',
        category: qs.get('cat') || undefined,
        ranking: qs.get('rank') || undefined,
        query: qs.get('q') || undefined,
      };
    case '/platform':
      return {
        name: 'platform',
        platformName: qs.get('name') || 'Netflix',
      };
    case '/sports':
      return {
        name: 'sports',
        leagueId: qs.get('league') || undefined,
      };
    case '/saved': {
      const t = qs.get('tab');
      const validTab =
        t === 'pc' || t === 'offline' || t === 'favorites' || t === 'watchLater' || t === 'all'
          ? t
          : undefined;
      return { name: 'downloads', initialTab: validTab };
    }
    case '/me':
      return { name: 'account' };
    case '/watch': {
      const p = qs.get('path');
      if (!p) return { name: 'home' };
      return {
        name: 'watch',
        path: p,
        title: qs.get('title') || undefined,
        offlineId: qs.get('offline') || undefined,
      };
    }
    case '/download': {
      const p = qs.get('path');
      if (!p) return { name: 'home' };
      const rawEp = Number(qs.get('ep') || '0');
      return {
        name: 'downloadCenter',
        path: p,
        title: qs.get('title') || undefined,
        episodeIndex: Number.isFinite(rawEp) && rawEp >= 0 ? Math.floor(rawEp) : 0,
      };
    }
    case '/download-server': {
      const t = qs.get('t') || '';
      const fallbackMp4Url = qs.get('fallback') || undefined;
      if (!t && !fallbackMp4Url) return { name: 'home' };
      return {
        name: 'downloadServer',
        token: t,
        title: qs.get('title') || 'Download',
        quality: qs.get('quality') || 'HD',
        sizeText: qs.get('size') || undefined,
        filename: qs.get('filename') || qs.get('title') || 'MovieStreamBD-Video',
        path: qs.get('path') || undefined,
        poster: qs.get('poster') || undefined,
        fallbackMp4Url,
      };
    }
    case '/reels':
      return { name: 'reels', initialId: qs.get('id') || undefined };
    case '/owner':
      return { name: 'ownerAnalytics' };
    default:
      return { name: 'home' };
  }
}

interface RouteStackEntry {
  id: string;
  route: AppRoute;
  scrollY: number;
}

function isOverlayRouteName(name: AppRoute['name']): boolean {
  return (
    name === 'watch' ||
    name === 'downloadCenter' ||
    name === 'downloadServer' ||
    name === 'reels' ||
    name === 'ownerAnalytics'
  );
}

let routeSeq = 1;
function createStackEntry(route: AppRoute, scrollY = 0): RouteStackEntry {
  return { id: `rt_${routeSeq++}`, route, scrollY };
}

interface CapacitorAppPlugin {
  addListener?: (
    eventName: 'backButton' | 'appStateChange',
    listenerFunc: (data: { canGoBack?: boolean; isActive?: boolean }) => void
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => void };
  exitApp?: () => Promise<void> | void;
}

function getCapacitorAppPlugin(): CapacitorAppPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: { Plugins?: { App?: CapacitorAppPlugin } } }).Capacitor;
  return cap?.Plugins?.App || null;
}

function MovieStreamShell() {
  const {
    prefs,
    hasAppPin,
    notifications,
    readNotificationIds,
    unreadNotificationCount,
    latestIncomingAlert,
    setApiLanguage,
    setNewMovieAlerts,
    markNotificationRead,
    markAllNotificationsRead,
    dismissIncomingAlert,
    refreshNotifications,
    registerAlertClickHandler,
    submitMovieRequest,
    verifyAppPin,
  } = useAppStore();
  const kidsMode = Boolean(prefs.kidsMode);
  const privateZoneLocked = Boolean(prefs.hidePrivateZoneForever || kidsMode);
  const [isAppLocked, setIsAppLocked] = useState<boolean>(() =>
    Boolean(prefs.appLockEnabled && prefs.appLockPinHash)
  );
  const [routeStack, setRouteStack] = useState<RouteStackEntry[]>(() => {
    const initialRoute = parseRouteHash(window.location.hash);
    const entry = createStackEntry(initialRoute);
    try {
      window.history.replaceState({ cvEntryId: entry.id }, '', window.location.hash || serializeRouteHash(initialRoute));
    } catch {
      // ignore restricted history environments
    }
    return [entry];
  });
  const [showSearch, setShowSearch] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showRequest, setShowRequest] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [currentNativeVersion, setCurrentNativeVersion] = useState<string>(APP_VERSION);
  const [updateModalSnoozed, setUpdateModalSnoozed] = useState<boolean>(false);
  const updateRePromptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snoozedUpdateTagRef = useRef<string>(
    (() => {
      try {
        return sessionStorage.getItem('msbd_snoozed_update_tag') || '';
      } catch {
        return '';
      }
    })()
  );
  const [dismissedUpdateTag, setDismissedUpdateTag] = useState<string>('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHomeBackAtRef = useRef<number>(0);
  const lastUpdateCheckAtRef = useRef<number>(0);
  const lastNotifiedUpdateTagRef = useRef<string>('');
  const [activePcDownloads, setActivePcDownloads] = useState(0);

  const routeStackRef = useRef(routeStack);
  routeStackRef.current = routeStack;
  const overlaysRef = useRef({ showSearch, showNotifications, showRequest });
  overlaysRef.current = { showSearch, showNotifications, showRequest };
  const skipNextPopRef = useRef(false);

  const currentRoute = useMemo<AppRoute>(
    () => routeStack[routeStack.length - 1]?.route ?? { name: 'home' },
    [routeStack]
  );
  const isOverlayRoute = isOverlayRouteName(currentRoute.name);
  let activeBrowseEntry: RouteStackEntry = routeStack[0] || {
    id: 'fallback_home',
    route: { name: 'home' },
    scrollY: 0,
  };
  for (let i = routeStack.length - 1; i >= 0; i--) {
    if (!isOverlayRouteName(routeStack[i].route.name)) {
      activeBrowseEntry = routeStack[i];
      break;
    }
  }
  const browseRoute = isOverlayRouteName(activeBrowseEntry.route.name)
    ? ({ name: 'home' } as AppRoute)
    : activeBrowseEntry.route;

  const restoreScroll = useCallback((y: number) => {
    const targetY = Number.isFinite(y) && y > 0 ? y : 0;
    requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      if (targetY > 0) {
        setTimeout(() => {
          if (Math.abs((window.scrollY || 0) - targetY) > 12) {
            window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
          }
        }, 45);
      }
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    const dm = getDesktopDownloadManager();
    if (!dm) return;
    let active = true;
    const apply = (snap: { items?: Array<{ status?: string }> }) => {
      if (!active || !Array.isArray(snap?.items)) return;
      const count = snap.items.filter(
        (i) => i.status === 'downloading' || i.status === 'paused'
      ).length;
      setActivePcDownloads(count);
    };
    void dm.list().then(apply).catch(() => {});
    const unsub = dm.onUpdate(apply);
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (!latestIncomingAlert) return;
    const timer = setTimeout(() => {
      dismissIncomingAlert();
    }, 7500);
    return () => clearTimeout(timer);
  }, [latestIncomingAlert, dismissIncomingAlert]);

  // Quota-efficient anonymous presence heartbeat for live user & install counts
  useEffect(() => {
    if (currentRoute.name === 'ownerAnalytics') return;
    const sendBeat = (initial: boolean) => {
      void import('./data/analyticsTelemetry')
        .then((m) => m.recordDeviceHeartbeat(initial))
        .catch(() => {});
    };
    const startupTimer = setTimeout(() => sendBeat(true), 1500);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        sendBeat(false);
      }
    }, 180_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendBeat(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(startupTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [currentRoute.name]);

  // Google Analytics 4 (GA4) screen views & key events when a Measurement ID is configured
  useEffect(() => {
    if (currentRoute.name === 'ownerAnalytics') return;
    const pagePath = serializeRouteHash(currentRoute).replace(/^#/, '') || '/home';
    const pageTitle =
      currentRoute.name === 'watch' && currentRoute.title
        ? `${currentRoute.title} — MovieStream BD`
        : currentRoute.name === 'platform'
          ? `${currentRoute.platformName} — MovieStream BD`
          : `MovieStream BD — ${currentRoute.name}`;

    void import('./data/googleAnalytics')
      .then((ga) => {
        if (!ga.initGoogleAnalytics()) return;
        ga.trackGaPageView(pagePath, pageTitle);
        if (currentRoute.name === 'watch') {
          ga.trackGaEvent('watch_content', {
            item_path: currentRoute.path.slice(0, 120),
            item_title: (currentRoute.title || '').slice(0, 100),
          });
        } else if (currentRoute.name === 'catalog' && currentRoute.query) {
          ga.trackGaEvent('search', {
            search_term: currentRoute.query.slice(0, 100),
          });
        }
      })
      .catch(() => {});
  }, [currentRoute]);

  // Auto-check for unified Windows & Linux desktop updates on startup, focus, and every 2 minutes
  useEffect(() => {
    const bridge = getDesktopBridge();
    let active = true;

    if (bridge?.getAppInfo) {
      void bridge.getAppInfo().then((info) => {
        if (active && info?.version) {
          setCurrentNativeVersion(info.version.replace(/^v/i, ''));
        }
      });
    }

    const retryTimers: ReturnType<typeof setTimeout>[] = [];
    const scheduleRetry = (attempt: number) => {
      if (attempt >= 2) return;
      const delayMs = attempt === 0 ? 4_000 : 12_000;
      const t = setTimeout(() => {
        if (active && document.visibilityState === 'visible') {
          runCheck(true, attempt + 1);
        }
      }, delayMs);
      retryTimers.push(t);
    };

    const runCheck = (force = false, attempt = 0) => {
      const now = Date.now();
      if (!force && now - lastUpdateCheckAtRef.current < 15_000) return;
      lastUpdateCheckAtRef.current = now;
      void MovieApiService.checkForAppUpdate()
        .then((info) => {
          if (!active) return;
          if (!info) {
            scheduleRetry(attempt);
            return;
          }
          if (info.hasUpdate && info.apkUrl) {
            setAvailableUpdate(info);
            if (snoozedUpdateTagRef.current !== info.latestTag) {
              setUpdateModalSnoozed(false);
              setDismissedUpdateTag((prev) => (prev === info.latestTag ? prev : ''));
            } else {
              setUpdateModalSnoozed(true);
            }
            if (lastNotifiedUpdateTagRef.current !== info.latestTag) {
              lastNotifiedUpdateTagRef.current = info.latestTag;
              showToast(`Update ${info.latestTag} is ready to install!`);
              void import('./data/googleAnalytics')
                .then((ga) => ga.trackGaEvent('app_update_available', { latest_tag: info.latestTag }))
                .catch(() => {});
            }
          } else {
            setAvailableUpdate(null);
            setUpdateModalSnoozed(false);
            snoozedUpdateTagRef.current = '';
            try {
              sessionStorage.removeItem('msbd_snoozed_update_tag');
            } catch {
              // ignore storage errors
            }
            if (updateRePromptTimerRef.current) {
              clearTimeout(updateRePromptTimerRef.current);
              updateRePromptTimerRef.current = null;
            }
          }
        })
        .catch(() => {
          if (active) scheduleRetry(attempt);
        });
    };

    const timer = setTimeout(() => runCheck(true, 0), 900);
    const periodic = setInterval(() => {
      if (document.visibilityState === 'visible') {
        runCheck(false, 2);
      }
    }, 120_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        runCheck(false, 2);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const removeFocusListener = bridge?.onWindowFocused?.(() => {
      runCheck(false, 2);
    });

    return () => {
      active = false;
      clearTimeout(timer);
      retryTimers.forEach((t) => clearTimeout(t));
      clearInterval(periodic);
      if (updateRePromptTimerRef.current) {
        clearTimeout(updateRePromptTimerRef.current);
        updateRePromptTimerRef.current = null;
      }
      document.removeEventListener('visibilitychange', onVisibility);
      removeFocusListener?.();
    };
  }, [showToast]);

  // Remember dismissed version tag for this session instead of interrupting repeatedly every 90s
  const dismissUpdateModal = useCallback(() => {
    setUpdateModalSnoozed(true);
    if (updateRePromptTimerRef.current) {
      clearTimeout(updateRePromptTimerRef.current);
      updateRePromptTimerRef.current = null;
    }
    const tag = availableUpdate?.latestTag || '';
    if (tag) {
      snoozedUpdateTagRef.current = tag;
      try {
        sessionStorage.setItem('msbd_snoozed_update_tag', tag);
      } catch {
        // ignore storage errors
      }
    }
  }, [availableUpdate?.latestTag]);

  const sanitizeRouteForSafety = useCallback(
    (next: AppRoute): AppRoute => {
      if (next.name === 'catalog') {
        const cat = next.category || '/all';
        if (privateZoneLocked && isAdultCategoryPath(cat)) {
          return { ...next, category: kidsMode ? '/genre/animation' : '/all' };
        }
        if (kidsMode && isKidsBlockedCategoryPath(cat)) {
          return { ...next, category: '/genre/animation' };
        }
      }
      if (kidsMode && (next.name === 'sports' || next.name === 'reels')) {
        return { name: 'home' };
      }
      return next;
    },
    [privateZoneLocked, kidsMode]
  );

  const navigate = useCallback(
    (rawNext: AppRoute, replace = false) => {
      const next = sanitizeRouteForSafety(rawNext);
      const hash = serializeRouteHash(next);
      const curScrollY = window.scrollY || window.pageYOffset || 0;
      const entry = createStackEntry(next, 0);
      if (replace) {
        try {
          window.history.replaceState({ cvEntryId: entry.id }, '', hash);
        } catch {
          // ignore restricted history environments
        }
        setRouteStack((prev) => [...prev.slice(0, -1), entry]);
      } else {
        try {
          window.history.pushState({ cvEntryId: entry.id }, '', hash);
        } catch {
          // ignore restricted history environments
        }
        setRouteStack((prev) => {
          const updated = prev.map((item, idx) =>
            idx === prev.length - 1 ? { ...item, scrollY: curScrollY } : item
          );
          return [...updated.slice(-24), entry];
        });
      }
      window.scrollTo({ top: 0 });
    },
    [sanitizeRouteForSafety]
  );

  const switchRootTab = useCallback(
    (rawNext: AppRoute) => {
      const next = sanitizeRouteForSafety(rawNext);
      const hash = serializeRouteHash(next);
      const entry = createStackEntry(next, 0);
      if (next.name === 'home') {
        try {
          window.history.pushState({ cvEntryId: entry.id }, '', hash);
        } catch {
          // ignore
        }
        setRouteStack([entry]);
      } else {
        const homeEntry =
          routeStackRef.current[0]?.route.name === 'home'
            ? { ...routeStackRef.current[0], scrollY: 0 }
            : createStackEntry({ name: 'home' }, 0);
        try {
          window.history.pushState({ cvEntryId: entry.id }, '', hash);
        } catch {
          // ignore
        }
        setRouteStack([homeEntry, entry]);
      }
      window.scrollTo({ top: 0 });
    },
    [sanitizeRouteForSafety]
  );

  useEffect(() => {
    const safe = sanitizeRouteForSafety(currentRoute);
    if (serializeRouteHash(safe) !== serializeRouteHash(currentRoute)) {
      navigate(safe, true);
    }
  }, [currentRoute, sanitizeRouteForSafety, navigate]);

  const goBack = useCallback(() => {
    if (exitAnyActiveFullscreen()) return;
    const stack = routeStackRef.current;
    if (stack.length > 1) {
      const targetEntry = stack[stack.length - 2];
      const restoreY = targetEntry?.scrollY || 0;
      setRouteStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
      if (window.history.state?.cvEntryId && window.history.length > 1) {
        skipNextPopRef.current = true;
        setTimeout(() => {
          skipNextPopRef.current = false;
        }, 250);
        window.history.back();
      } else if (targetEntry) {
        try {
          window.history.replaceState(
            { cvEntryId: targetEntry.id },
            '',
            serializeRouteHash(targetEntry.route)
          );
        } catch {
          // ignore
        }
      }
      restoreScroll(restoreY);
    } else {
      switchRootTab({ name: 'home' });
    }
  }, [restoreScroll, switchRootTab]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      if (skipNextPopRef.current) {
        skipNextPopRef.current = false;
        return;
      }
      const stateId = (e.state as { cvEntryId?: string } | null)?.cvEntryId;
      const parsed = parseRouteHash(window.location.hash);
      const prev = routeStackRef.current;
      let nextStack: RouteStackEntry[];
      let targetScrollY = 0;

      if (stateId) {
        const hitIdx = prev.findIndex((item) => item.id === stateId);
        if (hitIdx >= 0) {
          nextStack = prev.slice(0, hitIdx + 1);
          targetScrollY = prev[hitIdx].scrollY || 0;
        } else {
          nextStack = [createStackEntry(parsed, 0)];
        }
      } else {
        const parsedHash = serializeRouteHash(parsed);
        if (prev.length > 1 && serializeRouteHash(prev[prev.length - 2].route) === parsedHash) {
          nextStack = prev.slice(0, -1);
          targetScrollY = prev[prev.length - 2].scrollY || 0;
        } else {
          nextStack = [createStackEntry(parsed, 0)];
        }
      }
      setRouteStack(nextStack);
      restoreScroll(targetScrollY);
    };
    const onHashChange = () => {
      if (skipNextPopRef.current) return;
      const parsed = parseRouteHash(window.location.hash);
      const topRoute = routeStackRef.current[routeStackRef.current.length - 1]?.route;
      if (parsed.name === 'ownerAnalytics' && topRoute?.name !== 'ownerAnalytics') {
        navigate({ name: 'ownerAnalytics' });
      }
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [navigate, restoreScroll]);

  // Intercept Android hardware / gesture Back button in Capacitor WebView
  useEffect(() => {
    const handleHardwareBack = () => {
      if (exitAnyActiveFullscreen()) return;

      const { showSearch: sOpen, showNotifications: nOpen, showRequest: rOpen } =
        overlaysRef.current;
      if (sOpen) {
        setShowSearch(false);
        return;
      }
      if (nOpen) {
        setShowNotifications(false);
        return;
      }
      if (rOpen) {
        setShowRequest(false);
        return;
      }
      if (runTopBackOverlayHandler()) return;

      const stack = routeStackRef.current;
      if (stack.length > 1) {
        goBack();
        return;
      }

      const activeRoute = stack[stack.length - 1]?.route;
      if (activeRoute && activeRoute.name !== 'home') {
        switchRootTab({ name: 'home' });
        return;
      }

      const now = Date.now();
      if (now - lastHomeBackAtRef.current < 2000) {
        lastHomeBackAtRef.current = 0;
        const appPlugin = getCapacitorAppPlugin();
        if (appPlugin?.exitApp) {
          void appPlugin.exitApp();
        }
      } else {
        lastHomeBackAtRef.current = now;
        showToast('Press back again to exit');
      }
    };

    const appPlugin = getCapacitorAppPlugin();
    let listenerHandle: { remove?: () => Promise<void> | void } | null = null;
    let disposed = false;

    if (appPlugin?.addListener) {
      Promise.resolve(appPlugin.addListener('backButton', handleHardwareBack))
        .then((handle) => {
          if (disposed) {
            void handle?.remove?.();
          } else {
            listenerHandle = handle;
          }
        })
        .catch(() => {});
    }

    const onCordovaBack = (ev: Event) => {
      ev.preventDefault();
      handleHardwareBack();
    };
    document.addEventListener('backbutton', onCordovaBack);

    return () => {
      disposed = true;
      void listenerHandle?.remove?.();
      document.removeEventListener('backbutton', onCordovaBack);
    };
  }, [goBack, showToast, switchRootTab]);

  // Global desktop keyboard shortcuts: Ctrl+K / Cmd+K search, Ctrl+J downloads (desktop app), Alt+Left back
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSearch((v) => !v);
      } else if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'j' &&
        getDesktopDownloadManager()
      ) {
        e.preventDefault();
        switchRootTab({ name: 'downloads', initialTab: 'pc' });
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack, switchRootTab]);

  const openWatchItem = useCallback(
    (item: MediaItem) => {
      navigate({ name: 'watch', path: item.path || item.id, title: item.title });
    },
    [navigate]
  );

  const openWatchPath = useCallback(
    (path: string, title?: string, offlineId?: string) => {
      navigate({ name: 'watch', path, title, offlineId });
    },
    [navigate]
  );

  const openDownloadCenter = useCallback(
    (path: string, title: string, episodeIndex = 0) => {
      navigate({ name: 'downloadCenter', path, title, episodeIndex });
    },
    [navigate]
  );
  const openDownloadServer = useCallback(
    (args: {
      token: string;
      title: string;
      quality: string;
      sizeText?: string;
      filename: string;
      path?: string;
      poster?: string;
      fallbackMp4Url?: string;
    }) => {
      navigate({ name: 'downloadServer', ...args });
    },
    [navigate]
  );

  const displayNotifications = useMemo<NotificationItem[]>(() => {
    if (!availableUpdate?.hasUpdate || !availableUpdate.apkUrl) return notifications;
    const updateItem: NotificationItem = {
      id: `app_update_${availableUpdate.latestTag}`,
      type: 'update',
      title: `App Update ${availableUpdate.latestTag} Available`,
      message: `Current v${currentNativeVersion} → Latest ${availableUpdate.latestTag}. Tap to update without uninstalling.`,
      path: '',
      poster: '/images/pwa-192x192.png',
      quality: 'UPDATE',
      rating: '',
      createdAt: Date.now(),
      isNew: true,
    };
    return [updateItem, ...notifications.filter((n) => n.id !== updateItem.id)];
  }, [availableUpdate, currentNativeVersion, notifications]);

  const displayUnreadCount = useMemo(() => {
    if (
      availableUpdate?.hasUpdate &&
      !readNotificationIds.has(`app_update_${availableUpdate.latestTag}`)
    ) {
      return unreadNotificationCount + 1;
    }
    return unreadNotificationCount;
  }, [availableUpdate, readNotificationIds, unreadNotificationCount]);

  const handleOpenNotification = useCallback(
    (n: NotificationItem) => {
      markNotificationRead(n);
      if (n.id.startsWith('app_update_')) {
        setShowNotifications(false);
        if (updateRePromptTimerRef.current) {
          clearTimeout(updateRePromptTimerRef.current);
          updateRePromptTimerRef.current = null;
        }
        setUpdateModalSnoozed(false);
        return;
      }
      if (n.path) navigate({ name: 'watch', path: n.path, title: n.title });
      else switchRootTab({ name: 'catalog', category: '/updates-24h' });
    },
    [markNotificationRead, navigate, switchRootTab]
  );

  useEffect(() => {
    registerAlertClickHandler(handleOpenNotification);
  }, [registerAlertClickHandler, handleOpenNotification]);

  const handleToggleMovieAlerts = useCallback(async () => {
    const next = prefs.newMovieAlerts === false;
    setNewMovieAlerts(next);
    if (next && typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'default') {
      try {
        await window.Notification.requestPermission();
      } catch {
        // ignore
      }
    }
    showToast(next ? 'New movie alerts enabled' : 'New movie alerts paused');
  }, [prefs.newMovieAlerts, setNewMovieAlerts, showToast]);

  const handleSubmitRequest = useCallback(
    async (title: string, type: string, language: string, notes: string) => {
      setShowRequest(false);
      const sent = await submitMovieRequest(title, type, language, notes);
      showToast(
        sent
          ? `Request sent for "${title}"`
          : `Request saved for "${title}" (queued locally)`
      );
    },
    [submitMovieRequest, showToast]
  );

  const isFullscreenRoute =
    currentRoute.name === 'watch' ||
    currentRoute.name === 'reels' ||
    currentRoute.name === 'ownerAnalytics';

  const navItems: ReadonlyArray<{
    id: 'home' | 'catalog' | 'sports' | 'downloads' | 'account';
    label: string;
    badge?: string;
    isAccent?: boolean;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
  }> = [
    {
      id: 'home',
      label: 'Home',
      icon: Home,
      onClick: () => switchRootTab({ name: 'home' }),
    },
    {
      id: 'catalog',
      label: kidsMode ? 'Cartoons' : 'Explore',
      badge: kidsMode ? 'KIDS' : 'HOT',
      icon: Compass,
      onClick: () =>
        switchRootTab({
          name: 'catalog',
          category: kidsMode ? '/genre/animation' : '/all',
        }),
    },
    ...(kidsMode
      ? []
      : [
          {
            id: 'sports' as const,
            label: 'Sports',
            isAccent: true,
            icon: Radio,
            onClick: () => switchRootTab({ name: 'sports' }),
          },
        ]),
    {
      id: 'downloads',
      label: 'Saved',
      icon: Bookmark,
      onClick: () => switchRootTab({ name: 'downloads' }),
    },
    {
      id: 'account',
      label: 'Me',
      icon: User,
      onClick: () => switchRootTab({ name: 'account' }),
    },
  ];

  const desktopBrowseLinks: ReadonlyArray<{
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      id: 'home',
      label: 'Home',
      icon: Home,
      active: currentRoute.name === 'home',
      onClick: () => switchRootTab({ name: 'home' }),
    },
    {
      id: 'explore',
      label: kidsMode ? 'Cartoons' : 'Explore Catalog',
      icon: Compass,
      active:
        currentRoute.name === 'catalog' &&
        (!currentRoute.category || currentRoute.category === '/all' || currentRoute.category === '/genre/animation'),
      onClick: () =>
        switchRootTab({
          name: 'catalog',
          category: kidsMode ? '/genre/animation' : '/all',
        }),
    },
    ...(kidsMode
      ? []
      : [
          {
            id: 'movies',
            label: 'Movies',
            icon: Film,
            active: currentRoute.name === 'catalog' && currentRoute.category === '/movies',
            onClick: () => navigate({ name: 'catalog', category: '/movies' }),
          },
          {
            id: 'series',
            label: 'Web Series',
            icon: Tv,
            active: currentRoute.name === 'catalog' && currentRoute.category === '/drama',
            onClick: () => navigate({ name: 'catalog', category: '/drama' }),
          },
          {
            id: 'anime',
            label: 'Anime',
            icon: Clapperboard,
            active: currentRoute.name === 'catalog' && currentRoute.category === '/anime',
            onClick: () => navigate({ name: 'catalog', category: '/anime' }),
          },
          {
            id: 'sports',
            label: 'Live Sports',
            icon: Radio,
            active: currentRoute.name === 'sports',
            onClick: () => switchRootTab({ name: 'sports' }),
          },
          {
            id: 'reels',
            label: 'Reels & Trailers',
            icon: Play,
            active: currentRoute.name === 'reels',
            onClick: () => navigate({ name: 'reels' }),
          },
        ]),
  ];

  const desktopLibraryLinks: ReadonlyArray<{
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badgeCount?: number;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      id: 'pcDownloads',
      label: 'Download Manager',
      icon: HardDrive,
      badgeCount: activePcDownloads,
      active: currentRoute.name === 'downloads' && currentRoute.initialTab === 'pc',
      onClick: () => switchRootTab({ name: 'downloads', initialTab: 'pc' }),
    },
    {
      id: 'saved',
      label: 'Watchlist & Saved',
      icon: Bookmark,
      active:
        currentRoute.name === 'downloads' &&
        currentRoute.initialTab !== 'offline' &&
        currentRoute.initialTab !== 'pc',
      onClick: () => switchRootTab({ name: 'downloads' }),
    },
    {
      id: 'offline',
      label: 'Offline Downloads',
      icon: Download,
      active: currentRoute.name === 'downloads' && currentRoute.initialTab === 'offline',
      onClick: () => switchRootTab({ name: 'downloads', initialTab: 'offline' }),
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: Settings,
      active: currentRoute.name === 'account',
      onClick: () => switchRootTab({ name: 'account' }),
    },
  ];

  return (
    <div className="min-h-screen cv-liquid-canvas text-cv-text-primary flex">
      {/* Full Desktop Sidebar (Windows / Linux >= 1024px) */}
      {!isFullscreenRoute && (
        <aside
          aria-label="Desktop navigation"
          className="hidden lg:flex flex-col w-[236px] shrink-0 sticky top-0 h-screen bg-[#060914]/96 border-r border-cv-glass-border z-40"
        >
          <div className="h-[64px] px-5 flex items-center gap-2.5 border-b border-cv-glass-border/70 shrink-0">
            <button
              type="button"
              onClick={() => switchRootTab({ name: 'home' })}
              className="flex items-center gap-2.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-cv-accent-red rounded-lg"
            >
              <MovieStreamLogoMark className="w-9 h-7 shrink-0" />
              <span className="font-display font-extrabold text-[16px] tracking-tight text-white whitespace-nowrap">
                MovieStream<span className="text-[#E53232]">BD</span>
              </span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
            <div className="space-y-1">
              <p className="px-3 pb-1 text-[11px] font-medium text-cv-text-dim">
                Browse
              </p>
              {desktopBrowseLinks.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    className={`w-full h-10 px-3 rounded-lg flex items-center gap-3 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      item.active
                        ? 'bg-cv-accent-red/16 text-white border border-cv-accent-red/30'
                        : 'text-cv-text-muted hover:text-white hover:bg-white/[0.05] border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        item.active ? 'text-cv-accent-red-light' : 'text-cv-text-muted'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1 pt-4 border-t border-cv-glass-border/60">
              <p className="px-3 pb-1 text-[11px] font-medium text-cv-text-dim">
                Library
              </p>
              {desktopLibraryLinks.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    className={`w-full h-10 px-3 rounded-lg flex items-center gap-3 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      item.active
                        ? 'bg-cv-accent-red/16 text-white border border-cv-accent-red/30'
                        : 'text-cv-text-muted hover:text-white hover:bg-white/[0.05] border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        item.active ? 'text-cv-accent-red-light' : 'text-cv-text-muted'
                      }`}
                    />
                    <span className="truncate flex-1 text-left">{item.label}</span>
                    {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[10px] font-bold text-cv-emerald tabular-nums">
                        {item.badgeCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-3 border-t border-cv-glass-border/70 space-y-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowRequest(true)}
              className="w-full h-9 px-3 rounded-lg bg-cv-surface hover:bg-cv-surface-elevated border border-cv-glass-border text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-cv-accent-red-light" />
              Request a Title
            </button>
            <p className="px-1 text-[11px] text-cv-text-dim text-center tabular-nums">
              Desktop Edition · v{currentNativeVersion}
            </p>
          </div>
        </aside>
      )}

      {/* Tablet Compact Rail (md–lg) */}
      {!isFullscreenRoute && (
        <aside
          aria-label="Primary navigation"
          className="hidden md:flex lg:hidden flex-col items-center w-[76px] shrink-0 sticky top-0 h-screen bg-[#060914]/94 border-r border-cv-glass-border py-4 gap-2 z-40"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active =
              currentRoute.name === item.id ||
              (item.id === 'catalog' && currentRoute.name === 'platform');
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`relative w-[62px] py-2.5 rounded-xl flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                  item.isAccent
                    ? active
                      ? 'bg-cv-accent-red-deep text-white'
                      : 'bg-cv-accent-red/16 text-cv-accent-red-light border border-cv-accent-red/30 hover:bg-cv-accent-red/25'
                    : active
                      ? 'bg-cv-surface-elevated text-cv-accent-red-light border border-cv-glass-border-strong'
                      : 'text-cv-text-muted hover:text-white hover:bg-cv-surface/70'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="font-display text-[10px] font-bold leading-none">
                  {item.label}
                </span>
              </button>
            );
          })}
        </aside>
      )}

      {/* Main content area */}
      <div className={`flex-1 min-w-0 flex flex-col ${!isFullscreenRoute ? 'pb-20 md:pb-0' : ''}`}>
        {!isFullscreenRoute && (
          <MovieStreamTopBar
            onBrandClick={() => switchRootTab({ name: 'home' })}
            onSearchClick={() => setShowSearch(true)}
            onNotificationsClick={() => setShowNotifications(true)}
            onRequestClick={() => setShowRequest(true)}
            currentLanguage={prefs.apiLanguage}
            onSelectLanguage={(lang) => {
              setApiLanguage(lang);
              showToast(`Catalog language: ${lang.toUpperCase()}`);
            }}
            notificationCount={displayUnreadCount}
            showBackButton={
              currentRoute.name === 'platform' ||
              currentRoute.name === 'downloadCenter' ||
              currentRoute.name === 'downloadServer'
            }
            onBackClick={goBack}
            titleOverride={
              currentRoute.name === 'platform'
                ? currentRoute.platformName
                : currentRoute.name === 'downloadCenter'
                  ? 'Downloads'
                  : currentRoute.name === 'downloadServer'
                    ? 'Select Server'
                    : undefined
            }
            kidsMode={kidsMode}
            showLockButton={Boolean(prefs.appLockEnabled && hasAppPin)}
            onLockClick={() => setIsAppLocked(true)}
          />
        )}

        {!isFullscreenRoute &&
          availableUpdate &&
          availableUpdate.hasUpdate &&
          dismissedUpdateTag !== availableUpdate.latestTag && (
            <div className="mx-3 md:mx-6 mt-2.5 px-3.5 py-2.5 rounded-xl bg-gradient-to-r from-[#241019] via-[#171226] to-[#0E162B] border border-cv-accent-red/35 flex items-center justify-between gap-2.5">
              <div className="min-w-0">
                <p className="font-display text-xs font-bold text-white truncate">
                  New update {availableUpdate.latestTag} available
                </p>
                <p className="text-[11px] text-cv-text-muted truncate">
                  Open to download the latest Windows (.exe) or Linux (.AppImage / .deb) release
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (updateRePromptTimerRef.current) {
                      clearTimeout(updateRePromptTimerRef.current);
                      updateRePromptTimerRef.current = null;
                    }
                    setUpdateModalSnoozed(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-xs font-bold transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Update
                </button>
                <button
                  type="button"
                  aria-label="Dismiss update banner"
                  onClick={() => setDismissedUpdateTag(availableUpdate.latestTag)}
                  className="p-1.5 rounded-lg text-cv-text-muted hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

        <main className="flex-1 min-w-0">
          <div className={isOverlayRoute ? 'hidden' : 'contents'}>
            {browseRoute.name === 'home' && (
              <HomeScreen
                onOpenWatch={openWatchItem}
                onOpenCategory={(cat) => navigate({ name: 'catalog', category: cat })}
                onOpenRanking={(rank) => navigate({ name: 'catalog', ranking: rank })}
                onOpenPlatform={(name) => navigate({ name: 'platform', platformName: name })}
                onOpenReels={(initialId) => navigate({ name: 'reels', initialId })}
                onOpenSports={() => switchRootTab({ name: 'sports' })}
                onOpenRequest={() => setShowRequest(true)}
                onShowToast={showToast}
              />
            )}

            <Suspense fallback={<RouteLoadingFallback />}>
              {browseRoute.name === 'catalog' && (
                <CatalogScreen
                  initialCategory={browseRoute.category}
                  initialRanking={browseRoute.ranking}
                  initialQuery={browseRoute.query}
                  onOpenWatch={openWatchItem}
                />
              )}

              {browseRoute.name === 'platform' && (
                <PlatformScreen
                  platformName={browseRoute.platformName}
                  onSwitchPlatform={(name) => navigate({ name: 'platform', platformName: name }, true)}
                  onOpenWatch={openWatchItem}
                />
              )}

              {browseRoute.name === 'sports' && (
                <SportsScreen initialLeagueId={browseRoute.leagueId} onShowToast={showToast} />
              )}

              {browseRoute.name === 'downloads' && (
                <DownloadsScreen
                  initialTab={browseRoute.initialTab}
                  onOpenWatch={openWatchPath}
                  onShowToast={showToast}
                />
              )}

              {browseRoute.name === 'account' && (
                <AccountScreen
                  onOpenWatch={openWatchPath}
                  onOpenSearchQuery={(query) => navigate({ name: 'catalog', query })}
                  onOpenAdultMode={() => navigate({ name: 'catalog', category: '/midnight' })}
                  onOpenRequest={() => setShowRequest(true)}
                  onShowToast={showToast}
                  onOpenUpdateModal={(info) => {
                    if (updateRePromptTimerRef.current) {
                      clearTimeout(updateRePromptTimerRef.current);
                      updateRePromptTimerRef.current = null;
                    }
                    setUpdateModalSnoozed(false);
                    setDismissedUpdateTag('');
                    setAvailableUpdate(info);
                  }}
                  onOpenOwnerConsole={() => navigate({ name: 'ownerAnalytics' })}
                  onLockAppNow={() => setIsAppLocked(true)}
                />
              )}
            </Suspense>
          </div>

          <Suspense fallback={<RouteLoadingFallback />}>
            {currentRoute.name === 'watch' && (
              <WatchScreen
                key={currentRoute.path}
                path={currentRoute.path}
                initialTitle={currentRoute.title}
                offlineId={currentRoute.offlineId}
                onBack={goBack}
                onOpenWatch={(p, t) => navigate({ name: 'watch', path: p, title: t })}
                onOpenDownloadCenter={openDownloadCenter}
                onOpenDownloadServer={openDownloadServer}
                onShowToast={showToast}
              />
            )}

            {currentRoute.name === 'downloadCenter' && (
              <DownloadCenterScreen
                key={`${currentRoute.path}_${currentRoute.episodeIndex || 0}`}
                path={currentRoute.path}
                initialTitle={currentRoute.title}
                initialEpisodeIndex={currentRoute.episodeIndex}
                onBack={goBack}
                onPlayOffline={(p, t, offlineId) =>
                  navigate({ name: 'watch', path: p, title: t, offlineId })
                }
                onOpenDownloadServer={openDownloadServer}
                onOpenPcDownloads={() => switchRootTab({ name: 'downloads', initialTab: 'pc' })}
                onShowToast={showToast}
              />
            )}

            {currentRoute.name === 'downloadServer' && (
              <DownloadServerScreen
                key={`${currentRoute.token.slice(0, 24)}_${currentRoute.quality}`}
                token={currentRoute.token}
                title={currentRoute.title}
                quality={currentRoute.quality}
                sizeText={currentRoute.sizeText}
                filename={currentRoute.filename}
                path={currentRoute.path}
                poster={currentRoute.poster}
                fallbackMp4Url={currentRoute.fallbackMp4Url}
                onBack={goBack}
                onPlayOffline={(p, t, offlineId) =>
                  navigate({ name: 'watch', path: p, title: t, offlineId })
                }
                onOpenPcDownloads={() => switchRootTab({ name: 'downloads', initialTab: 'pc' })}
                onShowToast={showToast}
              />
            )}

            {currentRoute.name === 'reels' && (
              <ReelsScreen
                initialId={currentRoute.initialId}
                onBack={goBack}
                onOpenWatch={(p, t) => navigate({ name: 'watch', path: p, title: t })}
              />
            )}

            {currentRoute.name === 'ownerAnalytics' && (
              <div className="max-w-4xl mx-auto px-4 md:px-6 py-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-cv-accent-red-light">
                      Private Owner Console
                    </p>
                    <h1 className="font-display font-extrabold text-xl text-white">
                      MovieStream BD Analytics
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchRootTab({ name: 'home' })}
                    className="px-3.5 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white cursor-pointer"
                  >
                    Open App
                  </button>
                </div>
                <OwnerAnalyticsPanel onShowToast={showToast} />
              </div>
            )}
          </Suspense>
        </main>
      </div>

      {/* Mobile Bottom Fixed NavigationBar */}
      {!isFullscreenRoute && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 h-[66px] bg-[#060914] border-t border-cv-glass-border px-2 flex items-center justify-around"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active =
              currentRoute.name === item.id ||
              (item.id === 'catalog' && currentRoute.name === 'platform');

            if (item.isAccent) {
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className="-mt-4 flex flex-col items-center gap-0.5 cursor-pointer"
                >
                  <span
                    className={`w-12 h-12 rounded-full flex items-center justify-center shadow-lg border transition-transform ${
                      active
                        ? 'bg-cv-accent-red-deep border-white/40 text-white scale-105 shadow-red-900/70'
                        : 'bg-gradient-to-br from-[#DC2626] to-[#991B1B] border-[#FCA5A5]/40 text-white'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </span>
                  <span className="font-display text-[10px] font-bold text-cv-accent-red-light leading-none">
                    {item.label}
                  </span>
                </button>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`relative flex flex-col items-center justify-center gap-1 min-w-[54px] py-1 cursor-pointer ${
                  active ? 'text-cv-accent-red-light' : 'text-cv-text-muted'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="font-display text-[10px] font-bold leading-none">
                  {item.label}
                </span>
                {item.badge && !active && (
                  <span className="absolute top-0 right-1 px-1 rounded bg-cv-accent-red-deep text-white font-mono text-[7px] font-bold leading-tight">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* Global Overlays */}
      <Suspense fallback={null}>
        {showSearch && (
          <SearchOverlayDialog
            onDismiss={() => setShowSearch(false)}
            onOpenItem={openWatchItem}
            onSubmitToCatalog={(q) => navigate({ name: 'catalog', query: q })}
          />
        )}

        {showNotifications && (
          <NotificationsSheet
            notifications={displayNotifications}
            readIds={readNotificationIds}
            onMarkRead={markNotificationRead}
            onMarkAllRead={markAllNotificationsRead}
            onRefresh={async () => {
              const prevUnread = unreadNotificationCount;
              await refreshNotifications(true);
              showToast(
                prevUnread > 0
                  ? 'Checked for new movies & episodes'
                  : 'Notification feed updated'
              );
            }}
            alertsEnabled={prefs.newMovieAlerts !== false}
            onToggleAlerts={handleToggleMovieAlerts}
            onDismiss={() => setShowNotifications(false)}
            onOpenNotification={handleOpenNotification}
          />
        )}

        {showRequest && (
          <RequestMovieDialog
            onDismiss={() => setShowRequest(false)}
            onSubmit={handleSubmitRequest}
          />
        )}

        {!isFullscreenRoute &&
          availableUpdate &&
          availableUpdate.hasUpdate &&
          availableUpdate.apkUrl &&
          !updateModalSnoozed && (
            <AppUpdateModal
              update={availableUpdate}
              currentVersion={currentNativeVersion}
              onDismiss={dismissUpdateModal}
            />
          )}
      </Suspense>

      {/* Live New Movie Added Alert Banner */}
      {latestIncomingAlert && !showNotifications && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 right-3 left-3 md:left-auto md:w-[360px] z-[55] p-2.5 rounded-2xl bg-[#0D1326] border border-cv-accent-red/45 shadow-xl shadow-black/70 flex items-center gap-3"
        >
          {resolveApiUrl(latestIncomingAlert.poster) ? (
            <img
              src={resolveApiUrl(latestIncomingAlert.poster)}
              alt={latestIncomingAlert.title}
              referrerPolicy="no-referrer"
              className="w-10 h-14 rounded-lg object-cover bg-cv-surface shrink-0"
            />
          ) : (
            <div className="w-10 h-14 rounded-lg bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center shrink-0">
              <Bell className="w-4 h-4 text-cv-accent-red-light" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-cv-emerald">
              New Movie Added
            </p>
            <p className="font-display text-xs font-bold text-white truncate">
              {latestIncomingAlert.title}
            </p>
            <p className="text-[11px] text-cv-text-muted truncate">
              {latestIncomingAlert.message || latestIncomingAlert.quality}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                const target = latestIncomingAlert;
                dismissIncomingAlert();
                handleOpenNotification(target);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white font-display text-[11px] font-bold transition-colors cursor-pointer"
            >
              <Play className="w-3 h-3 fill-white" />
              Watch
            </button>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={dismissIncomingAlert}
              className="p-1.5 rounded-lg text-cv-text-muted hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Toast / Snackbar Host */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] max-w-[90vw] px-4 py-2.5 rounded-xl bg-[#0F172A] border border-cv-glass-border-strong shadow-xl shadow-black/60 text-xs sm:text-sm font-medium text-white text-center"
        >
          {toast}
        </div>
      )}

      {/* Offline Mode Indicator */}
      <OfflineIndicator />

      {/* App Lock PIN Overlay */}
      {isAppLocked && prefs.appLockEnabled && hasAppPin && (
        <Suspense fallback={null}>
          <AppLockOverlay
            onVerifyPin={verifyAppPin}
            onUnlocked={() => setIsAppLocked(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  const [showSplash, setShowSplash] = useState(
    () => parseRouteHash(window.location.hash).name !== 'ownerAnalytics'
  );
  const handleSplashDone = useCallback(() => setShowSplash(false), []);

  return (
    <AppStoreProvider>
      <MovieStreamShell />
      {showSplash && <SplashIntro onDone={handleSplashDone} />}
    </AppStoreProvider>
  );
}
