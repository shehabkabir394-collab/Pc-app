import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  MovieRequestEntity,
  NotificationItem,
  OfflineDownloadEntity,
  SearchHistoryEntity,
  SportsMatch,
  SportsReminderEntity,
  SubtitleStylePreferences,
  UserPreferences,
  WatchHistoryEntity,
  WatchlistBackupPayload,
  WatchlistEntity,
} from '../types/media';
import { MovieApiService } from './apiService';
import {
  hashPinCode,
  looksLikeErrorTextBytes,
  sanitizeMediaUrl,
  unwrapDirectMp4CdnUrl,
} from './contentRules';
import {
  clearAllOfflineBlobs,
  deleteOfflineBlob,
  getOfflineBlobUrl,
  saveOfflineBlob,
} from './offlineDownloadManager';

const STORAGE_KEYS = {
  prefs: 'cv_user_prefs_v1',
  watchlist: 'cv_watchlist_v1',
  history: 'cv_watch_history_v1',
  reminders: 'cv_sports_reminders_v1',
  searchHistory: 'cv_search_history_v1',
  downloads: 'cv_offline_downloads_v1',
  requests: 'cv_movie_requests_v1',
  readNotifications: 'cv_read_notifications_v1',
  notifiedMovieIds: 'cv_notified_movie_ids_v1',
} as const;

export const DEFAULT_SUBTITLE_STYLE: SubtitleStylePreferences = {
  bottomPct: 10,
  fontSize: 18,
  fontFamily: 'sans',
  color: '#FFFFFF',
  bgStyle: 'dark',
};

const DEFAULT_PREFS: UserPreferences = {
  apiLanguage: 'en',
  familySafe: false,
  hidePrivateZoneForever: false,
  kidsMode: false,
  appLockEnabled: false,
  appLockPinHash: '',
  playbackMode: 'high-quality',
  newMovieAlerts: true,
  subtitleSettings: DEFAULT_SUBTITLE_STYLE,
};

export function getNotificationKey(item: Pick<NotificationItem, 'id' | 'path' | 'title'>): string {
  const id = (item.id || '').trim();
  if (/^\d{4,}$/.test(id)) return id;
  return (item.path || id || item.title || '').trim().toLowerCase();
}

function triggerBrowserMovieNotification(
  item: NotificationItem,
  onSelect?: (item: NotificationItem) => void
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted') return;
  try {
    const notif = new window.Notification(`New Release: ${item.title}`, {
      body: item.message || `${item.quality} · Added on MovieStream BD`,
      icon: item.poster || '/images/pwa-192x192.png',
      tag: `msbd-${getNotificationKey(item)}`,
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore focus restriction
      }
      notif.close();
      onSelect?.(item);
    };
  } catch {
    // ignore environments where Notification constructor is restricted (e.g. Android WebView without SW)
  }
}

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues gracefully
  }
}

interface StartDownloadArgs {
  id: string;
  path: string;
  title: string;
  poster: string;
  quality: string;
  episodeLabel: string;
  season: number;
  episode: number;
  sourceUrl: string;
}

interface AppStoreContextValue {
  prefs: UserPreferences;
  watchlist: WatchlistEntity[];
  savedPaths: Set<string>;
  watchHistory: WatchHistoryEntity[];
  sportsReminders: SportsReminderEntity[];
  searchHistory: SearchHistoryEntity[];
  offlineDownloads: OfflineDownloadEntity[];
  movieRequests: MovieRequestEntity[];
  notifications: NotificationItem[];
  readNotificationIds: Set<string>;
  unreadNotificationCount: number;
  latestIncomingAlert: NotificationItem | null;

  effectiveFamilySafe: boolean;
  hasAppPin: boolean;

  setApiLanguage: (lang: string) => void;
  setFamilySafe: (enabled: boolean) => void;
  setHidePrivateZoneForever: (enabled: boolean) => void;
  setKidsMode: (enabled: boolean) => void;
  setAppLock: (enabled: boolean, newPin?: string) => void;
  verifyAppPin: (pin: string) => boolean;
  setSubtitleSettings: (patch: Partial<SubtitleStylePreferences>) => void;
  resetSubtitleSettings: () => void;
  setPlaybackMode: (mode: 'high-quality' | 'data-saver') => void;
  setNewMovieAlerts: (enabled: boolean) => void;
  markNotificationRead: (itemOrKey: NotificationItem | string) => void;
  markAllNotificationsRead: () => void;
  dismissIncomingAlert: () => void;
  refreshNotifications: (manual?: boolean) => Promise<NotificationItem[]>;
  registerAlertClickHandler: (handler: (item: NotificationItem) => void) => void;

  toggleWatchlist: (item: {
    path: string;
    title: string;
    poster: string;
    typeBadge: string;
    rating: string;
    quality: string;
    folder?: 'favorites' | 'watchLater';
  }) => boolean;
  toggleWatchlistFolder: (path: string) => void;
  removeWatchlist: (path: string) => void;
  exportWatchlistJson: () => string;
  importWatchlistJson: (rawJson: string) => number;

  saveWatchProgress: (entry: Omit<WatchHistoryEntity, 'updatedAt'>) => void;
  getWatchProgress: (path: string) => WatchHistoryEntity | undefined;
  removeWatchHistoryItem: (path: string) => void;
  clearWatchHistory: () => void;

  toggleSportsReminder: (match: SportsMatch) => boolean;
  removeSportsReminder: (matchId: string) => void;

  addSearchHistory: (query: string, typeFilter?: string) => void;
  removeSearchHistory: (query: string) => void;
  clearSearchHistory: () => void;

  startOrResumeDownload: (args: StartDownloadArgs) => void;
  pauseDownload: (id: string) => void;
  resumeDownload: (id: string) => void;
  deleteDownload: (id: string) => Promise<void>;
  clearAllDownloads: () => Promise<void>;
  resolveOfflinePlaybackUrl: (id: string) => Promise<string | null>;

  submitMovieRequest: (title: string, type: string, language: string, notes: string) => Promise<boolean>;
}

const AppStoreContext = createContext<AppStoreContextValue | null>(null);

export function AppStoreProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<UserPreferences>(() => ({
    ...DEFAULT_PREFS,
    ...readStorage<Partial<UserPreferences>>(STORAGE_KEYS.prefs, {}),
  }));
  const [watchlist, setWatchlist] = useState<WatchlistEntity[]>(() =>
    readStorage<WatchlistEntity[]>(STORAGE_KEYS.watchlist, [])
  );
  const [watchHistory, setWatchHistory] = useState<WatchHistoryEntity[]>(() =>
    readStorage<WatchHistoryEntity[]>(STORAGE_KEYS.history, [])
  );
  const [sportsReminders, setSportsReminders] = useState<SportsReminderEntity[]>(() =>
    readStorage<SportsReminderEntity[]>(STORAGE_KEYS.reminders, [])
  );
  const [searchHistory, setSearchHistory] = useState<SearchHistoryEntity[]>(() =>
    readStorage<SearchHistoryEntity[]>(STORAGE_KEYS.searchHistory, [])
  );
  const [offlineDownloads, setOfflineDownloads] = useState<OfflineDownloadEntity[]>(() =>
    readStorage<OfflineDownloadEntity[]>(STORAGE_KEYS.downloads, []).map((d) =>
      d.status === 'downloading' ? { ...d, status: 'paused' as const } : d
    )
  );
  const [movieRequests, setMovieRequests] = useState<MovieRequestEntity[]>(() =>
    readStorage<MovieRequestEntity[]>(STORAGE_KEYS.requests, [])
  );
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [readNotificationList, setReadNotificationList] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.readNotifications, [])
  );
  const [latestIncomingAlert, setLatestIncomingAlert] = useState<NotificationItem | null>(null);

  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const downloadsRef = useRef(offlineDownloads);
  downloadsRef.current = offlineDownloads;
  const notifiedIdsRef = useRef<Set<string>>(
    new Set(readStorage<string[]>(STORAGE_KEYS.notifiedMovieIds, []))
  );
  const hasSeededReadRef = useRef<boolean>(
    (() => {
      try {
        return localStorage.getItem(STORAGE_KEYS.readNotifications) !== null;
      } catch {
        return false;
      }
    })()
  );
  const lastNotifCheckAtRef = useRef<number>(0);
  const alertClickHandlerRef = useRef<((item: NotificationItem) => void) | null>(null);

  useEffect(() => writeStorage(STORAGE_KEYS.prefs, prefs), [prefs]);
  useEffect(() => writeStorage(STORAGE_KEYS.watchlist, watchlist), [watchlist]);
  useEffect(() => writeStorage(STORAGE_KEYS.history, watchHistory), [watchHistory]);
  useEffect(() => writeStorage(STORAGE_KEYS.reminders, sportsReminders), [sportsReminders]);
  useEffect(() => writeStorage(STORAGE_KEYS.searchHistory, searchHistory), [searchHistory]);
  useEffect(() => writeStorage(STORAGE_KEYS.downloads, offlineDownloads), [offlineDownloads]);
  useEffect(() => writeStorage(STORAGE_KEYS.requests, movieRequests), [movieRequests]);
  useEffect(
    () => writeStorage(STORAGE_KEYS.readNotifications, readNotificationList.slice(0, 250)),
    [readNotificationList]
  );

  const registerAlertClickHandler = useCallback((handler: (item: NotificationItem) => void) => {
    alertClickHandlerRef.current = handler;
  }, []);

  const dismissIncomingAlert = useCallback(() => {
    setLatestIncomingAlert(null);
  }, []);

  const effectiveFamilySafe = Boolean(
    prefs.familySafe || prefs.hidePrivateZoneForever || prefs.kidsMode
  );
  const hasAppPin = Boolean(prefs.appLockPinHash && prefs.appLockPinHash.length >= 8);

  const syncNotifications = useCallback(
    async (opts?: { bypassCache?: boolean; triggerAlerts?: boolean }): Promise<NotificationItem[]> => {
      lastNotifCheckAtRef.current = Date.now();
      const list = await MovieApiService.getNotifications({
        familySafe: effectiveFamilySafe,
        kidsMode: Boolean(prefs.kidsMode),
        lang: prefs.apiLanguage,
        bypassCache: Boolean(opts?.bypassCache),
      });
      setNotifications(list);

      const incomingKeys = list.map(getNotificationKey).filter(Boolean);
      if (incomingKeys.length === 0) return list;
      const now = Date.now();

      if (notifiedIdsRef.current.size === 0) {
        for (const k of incomingKeys) notifiedIdsRef.current.add(k);
        writeStorage(STORAGE_KEYS.notifiedMovieIds, [...notifiedIdsRef.current].slice(-250));

        if (!hasSeededReadRef.current) {
          hasSeededReadRef.current = true;
          const unreadCap = new Set(
            list
              .filter((item) => Boolean(item.isNew) || now - item.createdAt <= 24 * 3600_000)
              .slice(0, 5)
              .map(getNotificationKey)
          );
          const preRead = incomingKeys.filter((k) => !unreadCap.has(k));
          setReadNotificationList(preRead);
        }
        return list;
      }

      const newlyAdded = list.filter((item) => {
        const k = getNotificationKey(item);
        return k && !notifiedIdsRef.current.has(k);
      });

      if (newlyAdded.length > 0) {
        for (const item of newlyAdded) {
          notifiedIdsRef.current.add(getNotificationKey(item));
        }
        writeStorage(STORAGE_KEYS.notifiedMovieIds, [...notifiedIdsRef.current].slice(-250));

        const freshIncoming = newlyAdded.find(
          (item) => Boolean(item.isNew) || now - item.createdAt <= 48 * 3600_000
        );
        if (opts?.triggerAlerts && prefs.newMovieAlerts !== false && freshIncoming) {
          setLatestIncomingAlert(freshIncoming);
          triggerBrowserMovieNotification(freshIncoming, (clickedItem) => {
            alertClickHandlerRef.current?.(clickedItem);
          });
        }
      }

      return list;
    },
    [prefs.apiLanguage, effectiveFamilySafe, prefs.kidsMode, prefs.newMovieAlerts]
  );

  useEffect(() => {
    let active = true;
    void syncNotifications({ bypassCache: false, triggerAlerts: false }).then(() => {
      if (!active) return;
    });

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncNotifications({ bypassCache: true, triggerAlerts: true });
      }
    }, 90_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastNotifCheckAtRef.current >= 45_000) {
        void syncNotifications({ bypassCache: true, triggerAlerts: true });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncNotifications]);

  const readNotificationIds = useMemo(() => new Set(readNotificationList), [readNotificationList]);

  const unreadNotificationCount = useMemo(
    () => notifications.filter((n) => !readNotificationIds.has(getNotificationKey(n))).length,
    [notifications, readNotificationIds]
  );

  const markNotificationRead = useCallback((itemOrKey: NotificationItem | string) => {
    const key =
      typeof itemOrKey === 'string' ? itemOrKey.trim().toLowerCase() : getNotificationKey(itemOrKey);
    if (!key) return;
    hasSeededReadRef.current = true;
    setReadNotificationList((prev) => (prev.includes(key) ? prev : [key, ...prev].slice(0, 250)));
  }, []);

  const markAllNotificationsRead = useCallback(() => {
    hasSeededReadRef.current = true;
    setReadNotificationList((prev) => {
      const merged = new Set(prev);
      for (const n of notifications) {
        const k = getNotificationKey(n);
        if (k) merged.add(k);
      }
      return [...merged].slice(0, 250);
    });
  }, [notifications]);

  const refreshNotifications = useCallback(
    async (manual = false) => {
      return syncNotifications({ bypassCache: true, triggerAlerts: manual });
    },
    [syncNotifications]
  );

  const savedPaths = useMemo(() => new Set(watchlist.map((w) => w.path)), [watchlist]);

  const setApiLanguage = useCallback((lang: string) => {
    const allowed = new Set(['en', 'bn', 'hi', 'ar', 'fr', 'id', 'ur']);
    const clean = allowed.has(lang) ? lang : 'en';
    setPrefs((prev) => ({ ...prev, apiLanguage: clean }));
  }, []);

  const setFamilySafe = useCallback((enabled: boolean) => {
    setPrefs((prev) => ({
      ...prev,
      familySafe: prev.hidePrivateZoneForever || prev.kidsMode ? true : Boolean(enabled),
    }));
  }, []);

  const setHidePrivateZoneForever = useCallback((enabled: boolean) => {
    setPrefs((prev) => ({
      ...prev,
      hidePrivateZoneForever: Boolean(enabled),
      familySafe: enabled ? true : prev.familySafe,
    }));
  }, []);

  const setKidsMode = useCallback((enabled: boolean) => {
    const next = Boolean(enabled);
    setPrefs((prev) => ({
      ...prev,
      kidsMode: next,
      familySafe: next ? true : prev.hidePrivateZoneForever ? true : prev.familySafe,
    }));
  }, []);

  const setAppLock = useCallback((enabled: boolean, newPin?: string) => {
    setPrefs((prev) => {
      const nextHash = newPin ? hashPinCode(newPin) : prev.appLockPinHash || '';
      return {
        ...prev,
        appLockEnabled: Boolean(enabled) && Boolean(nextHash),
        appLockPinHash: nextHash,
      };
    });
  }, []);

  const verifyAppPin = useCallback(
    (pin: string) => {
      if (!prefs.appLockPinHash) return false;
      return hashPinCode(pin) === prefs.appLockPinHash;
    },
    [prefs.appLockPinHash]
  );

  const setSubtitleSettings = useCallback((patch: Partial<SubtitleStylePreferences>) => {
    setPrefs((prev) => ({
      ...prev,
      subtitleSettings: {
        ...DEFAULT_SUBTITLE_STYLE,
        ...(prev.subtitleSettings || {}),
        ...patch,
      },
    }));
  }, []);

  const resetSubtitleSettings = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      subtitleSettings: { ...DEFAULT_SUBTITLE_STYLE },
    }));
  }, []);

  const setPlaybackMode = useCallback((mode: 'high-quality' | 'data-saver') => {
    setPrefs((prev) => ({ ...prev, playbackMode: mode === 'data-saver' ? 'data-saver' : 'high-quality' }));
  }, []);

  const setNewMovieAlerts = useCallback((enabled: boolean) => {
    setPrefs((prev) => ({ ...prev, newMovieAlerts: Boolean(enabled) }));
  }, []);

  const toggleWatchlist = useCallback(
    (item: {
      path: string;
      title: string;
      poster: string;
      typeBadge: string;
      rating: string;
      quality: string;
      folder?: 'favorites' | 'watchLater';
    }) => {
      const exists = watchlist.some((w) => w.path === item.path);
      if (exists) {
        setWatchlist((prev) => prev.filter((w) => w.path !== item.path));
        return false;
      }
      const next: WatchlistEntity = {
        path: item.path,
        title: item.title,
        poster: sanitizeMediaUrl(item.poster),
        typeBadge: item.typeBadge,
        rating: item.rating,
        quality: item.quality,
        folder: item.folder === 'favorites' ? 'favorites' : 'watchLater',
        addedAt: Date.now(),
      };
      setWatchlist((prev) => [next, ...prev.filter((w) => w.path !== item.path)]);
      return true;
    },
    [watchlist]
  );

  const toggleWatchlistFolder = useCallback((path: string) => {
    setWatchlist((prev) =>
      prev.map((w) =>
        w.path === path
          ? { ...w, folder: w.folder === 'favorites' ? 'watchLater' : 'favorites' }
          : w
      )
    );
  }, []);

  const removeWatchlist = useCallback((path: string) => {
    setWatchlist((prev) => prev.filter((w) => w.path !== path));
  }, []);

  const exportWatchlistJson = useCallback(() => {
    const payload: WatchlistBackupPayload = {
      app: 'MovieStream BD',
      exportedAt: Date.now(),
      watchlist,
    };
    return JSON.stringify(payload, null, 2);
  }, [watchlist]);

  const importWatchlistJson = useCallback((rawJson: string): number => {
    const parsed = JSON.parse(rawJson);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.watchlist) ? parsed.watchlist : null;
    if (!list) throw new Error('Invalid backup format');

    const safeEntries: WatchlistEntity[] = [];
    for (const raw of list.slice(0, 2000)) {
      if (!raw || typeof raw !== 'object') continue;
      const itemPath = typeof raw.path === 'string' ? raw.path.trim().slice(0, 240) : '';
      const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 240) : '';
      if (!itemPath || !title) continue;
      safeEntries.push({
        path: itemPath,
        title,
        poster: typeof raw.poster === 'string' ? sanitizeMediaUrl(raw.poster) : '',
        typeBadge: typeof raw.typeBadge === 'string' ? raw.typeBadge.slice(0, 40) : '',
        rating: typeof raw.rating === 'string' ? raw.rating.slice(0, 16) : '',
        quality: typeof raw.quality === 'string' ? raw.quality.slice(0, 24) : '',
        folder: raw.folder === 'favorites' ? 'favorites' : 'watchLater',
        addedAt: typeof raw.addedAt === 'number' && Number.isFinite(raw.addedAt) ? raw.addedAt : Date.now(),
      });
    }

    setWatchlist((prev) => {
      const map = new Map<string, WatchlistEntity>();
      for (const existing of prev) map.set(existing.path, existing);
      for (const incoming of safeEntries) map.set(incoming.path, incoming);
      return [...map.values()].sort((a, b) => b.addedAt - a.addedAt);
    });
    return safeEntries.length;
  }, []);

  const saveWatchProgress = useCallback((entry: Omit<WatchHistoryEntity, 'updatedAt'>) => {
    if (!entry.path || entry.positionMs < 1500) return;
    const record: WatchHistoryEntity = {
      ...entry,
      poster: sanitizeMediaUrl(entry.poster),
      updatedAt: Date.now(),
    };
    setWatchHistory((prev) => [record, ...prev.filter((h) => h.path !== entry.path)].slice(0, 60));
  }, []);

  const getWatchProgress = useCallback(
    (path: string) => watchHistory.find((h) => h.path === path),
    [watchHistory]
  );

  const removeWatchHistoryItem = useCallback((path: string) => {
    setWatchHistory((prev) => prev.filter((h) => h.path !== path));
  }, []);

  const clearWatchHistory = useCallback(() => setWatchHistory([]), []);

  const toggleSportsReminder = useCallback(
    (match: SportsMatch) => {
      const exists = sportsReminders.some((r) => r.matchId === match.id);
      if (exists) {
        setSportsReminders((prev) => prev.filter((r) => r.matchId !== match.id));
        return false;
      }
      const next: SportsReminderEntity = {
        matchId: match.id,
        matchTitle: match.name,
        league: match.leagueName || match.league,
        timeDesc: match.timeDesc,
        createdAt: Date.now(),
      };
      setSportsReminders((prev) => [next, ...prev]);
      return true;
    },
    [sportsReminders]
  );

  const removeSportsReminder = useCallback((matchId: string) => {
    setSportsReminders((prev) => prev.filter((r) => r.matchId !== matchId));
  }, []);

  const addSearchHistory = useCallback((query: string, typeFilter = '0') => {
    const clean = query.trim().slice(0, 120);
    if (!clean) return;
    setSearchHistory((prev) => {
      const next: SearchHistoryEntity = { query: clean, typeFilter, searchedAt: Date.now() };
      return [next, ...prev.filter((s) => s.query.toLowerCase() !== clean.toLowerCase())].slice(0, 20);
    });
  }, []);

  const removeSearchHistory = useCallback((query: string) => {
    setSearchHistory((prev) => prev.filter((s) => s.query !== query));
  }, []);

  const clearSearchHistory = useCallback(() => setSearchHistory([]), []);

  const upsertDownload = useCallback((record: OfflineDownloadEntity) => {
    setOfflineDownloads((prev) => [record, ...prev.filter((d) => d.id !== record.id)]);
  }, []);

  const patchDownload = useCallback((id: string, patch: Partial<OfflineDownloadEntity>) => {
    setOfflineDownloads((prev) =>
      prev.map((d) => (d.id === id ? { ...d, ...patch, updatedAt: Date.now() } : d))
    );
  }, []);

  const startOrResumeDownload = useCallback(
    (args: StartDownloadArgs) => {
      if (controllersRef.current.has(args.id)) return;
      const safeUrl = sanitizeMediaUrl(args.sourceUrl);
      if (!safeUrl) return;
      if (/\.m3u8(?:$|\?)|mlbd-hls|sports-hls|\/api\/go(?:\?|$)/i.test(safeUrl)) {
        upsertDownload({
          id: args.id,
          path: args.path,
          title: args.title,
          poster: sanitizeMediaUrl(args.poster),
          quality: args.quality || 'HD',
          episodeLabel: args.episodeLabel,
          season: args.season,
          episode: args.episode,
          sourceUrl: safeUrl,
          totalBytes: 0,
          downloadedBytes: 0,
          status: 'error',
          errorMessage: 'Select a Direct MP4 mirror for offline saving (HLS streams cannot be saved offline).',
          hasLocalBlob: false,
          updatedAt: Date.now(),
        });
        return;
      }

      const unwrappedDirect = unwrapDirectMp4CdnUrl(safeUrl);
      const isNative =
        typeof window !== 'undefined' &&
        Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
      const candidates = (isNative ? [unwrappedDirect, safeUrl] : [safeUrl, unwrappedDirect]).filter(
        (u, i, arr): u is string => Boolean(u) && arr.indexOf(u) === i
      );

      const controller = new AbortController();
      controllersRef.current.set(args.id, controller);

      upsertDownload({
        id: args.id,
        path: args.path,
        title: args.title,
        poster: sanitizeMediaUrl(args.poster),
        quality: args.quality || 'HD',
        episodeLabel: args.episodeLabel,
        season: args.season,
        episode: args.episode,
        sourceUrl: safeUrl,
        totalBytes: 0,
        downloadedBytes: 0,
        status: 'downloading',
        errorMessage: '',
        hasLocalBlob: false,
        updatedAt: Date.now(),
      });

      (async () => {
        try {
          let lastError: unknown = null;
          let completed = false;

          for (const candidateUrl of candidates) {
            if (controller.signal.aborted) break;
            try {
              const chunks: Uint8Array<ArrayBuffer>[] = [];
              let received = 0;
              let expectedTotal = 0;
              let canResumeRange = true;
              let lastEmit = 0;
              let retries = 0;
              let lastMime = 'video/mp4';
              const maxRetries = 6;
              const stallMs = 45_000;

              while (true) {
                if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
                const reqHeaders: Record<string, string> = {};
                if (received > 0) {
                  reqHeaders.Range = `bytes=${received}-`;
                }
                const resp = await fetch(candidateUrl, {
                  headers: reqHeaders,
                  signal: controller.signal,
                });
                if (!resp.ok && resp.status !== 206) {
                  throw new Error(`HTTP ${resp.status}`);
                }
                if (received > 0) {
                  if (resp.status !== 206) {
                    throw new Error('Server does not support resume from dropped byte');
                  }
                  const cr = resp.headers.get('content-range') || '';
                  const crMatch = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
                  if (!crMatch || Number(crMatch[1]) !== received) {
                    throw new Error('Server returned mismatched resume range');
                  }
                  if (crMatch[3] && crMatch[3] !== '*') {
                    const tot = Number(crMatch[3]);
                    if (Number.isFinite(tot) && tot > 0) expectedTotal = tot;
                  }
                  const rct = (resp.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
                  if (rct.startsWith('video/')) lastMime = rct;
                } else {
                  const ct = (resp.headers.get('content-type') || '').toLowerCase();
                  if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('mpegurl')) {
                    throw new Error('Server returned non-video response');
                  }
                  const baseCt = ct.split(';')[0].trim();
                  if (baseCt.startsWith('video/')) {
                    lastMime = baseCt;
                  } else if (/\.mkv(?:$|\?)/i.test(candidateUrl)) {
                    lastMime = 'video/x-matroska';
                  } else if (/\.webm(?:$|\?)/i.test(candidateUrl)) {
                    lastMime = 'video/webm';
                  } else if (/\.mov(?:$|\?)/i.test(candidateUrl)) {
                    lastMime = 'video/quicktime';
                  } else if (/\.avi(?:$|\?)/i.test(candidateUrl)) {
                    lastMime = 'video/x-msvideo';
                  }
                  const cr = resp.headers.get('content-range') || '';
                  const crMatch = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
                  if (crMatch) {
                    expectedTotal = Number(crMatch[1]) || 0;
                  } else {
                    expectedTotal = Number(resp.headers.get('content-length') || 0) || 0;
                  }
                  canResumeRange = (resp.headers.get('accept-ranges') || '').toLowerCase() !== 'none';
                }

                if (!resp.body) {
                  throw new Error('Empty media stream');
                }

                const reader = resp.body.getReader();
                let streamErr: unknown = null;
                try {
                  while (true) {
                    let stallTimer: ReturnType<typeof setTimeout> | null = null;
                    const readRes = await Promise.race([
                      reader.read(),
                      new Promise<never>((_resolve, reject) => {
                        stallTimer = setTimeout(() => {
                          void reader.cancel().catch(() => {});
                          reject(new Error('Offline download stalled'));
                        }, stallMs);
                      }),
                    ]).finally(() => {
                      if (stallTimer) clearTimeout(stallTimer);
                    });
                    if (readRes.done) break;
                    const value = readRes.value;
                    if (value && value.byteLength > 0) {
                      if (received === 0 && looksLikeErrorTextBytes(value)) {
                        throw new Error('Server returned error page instead of media');
                      }
                      chunks.push(new Uint8Array(value));
                      received += value.byteLength;
                      const now = Date.now();
                      if (now - lastEmit >= 250) {
                        lastEmit = now;
                        patchDownload(args.id, {
                          downloadedBytes: received,
                          totalBytes: Math.max(expectedTotal, received),
                          status: 'downloading',
                        });
                      }
                    }
                  }
                } catch (err: any) {
                  if (err?.name === 'AbortError' || controller.signal.aborted) {
                    void reader.cancel().catch(() => {});
                    throw err;
                  }
                  streamErr = err;
                  void reader.cancel().catch(() => {});
                }

                if (received <= 0) {
                  throw new Error('Empty media stream');
                }

                const finished =
                  expectedTotal > 0 ? received >= expectedTotal : !streamErr;
                if (finished) break;

                if (!canResumeRange || retries >= maxRetries) {
                  throw new Error(
                    `Download incomplete (${received} / ${expectedTotal || '?'} bytes)`
                  );
                }
                retries += 1;
                await new Promise((r) => setTimeout(r, Math.min(8000, 700 * retries)));
              }

              if (expectedTotal > 0 && received < expectedTotal) {
                throw new Error('Download ended early before full file was received');
              }

              const blob = new Blob(chunks, { type: lastMime });
              const stored = await saveOfflineBlob(args.id, blob);
              if (!stored) {
                patchDownload(args.id, {
                  downloadedBytes: received,
                  totalBytes: Math.max(expectedTotal, received),
                  status: 'error',
                  hasLocalBlob: false,
                  errorMessage: 'Browser storage is full or blocked; use Download to PC instead.',
                });
                completed = true;
                break;
              }
              patchDownload(args.id, {
                downloadedBytes: received,
                totalBytes: Math.max(expectedTotal, received),
                status: 'complete',
                hasLocalBlob: true,
                errorMessage: '',
              });
              completed = true;
              break;
            } catch (candidateErr: any) {
              if (candidateErr?.name === 'AbortError') throw candidateErr;
              lastError = candidateErr;
            }
          }

          if (!completed) {
            throw lastError || new Error('Download failed');
          }
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            patchDownload(args.id, { status: 'paused' });
          } else {
            patchDownload(args.id, {
              status: 'error',
              errorMessage: 'Offline cache failed for this server; use Download links below.',
            });
          }
        } finally {
          controllersRef.current.delete(args.id);
        }
      })();
    },
    [patchDownload, upsertDownload]
  );

  const pauseDownload = useCallback(
    (id: string) => {
      const ctrl = controllersRef.current.get(id);
      if (ctrl) {
        ctrl.abort();
        controllersRef.current.delete(id);
      } else {
        patchDownload(id, { status: 'paused' });
      }
    },
    [patchDownload]
  );

  const resumeDownload = useCallback(
    (id: string) => {
      const rec = downloadsRef.current.find((d) => d.id === id);
      if (!rec) return;
      startOrResumeDownload({
        id: rec.id,
        path: rec.path,
        title: rec.title,
        poster: rec.poster,
        quality: rec.quality,
        episodeLabel: rec.episodeLabel,
        season: rec.season,
        episode: rec.episode,
        sourceUrl: rec.sourceUrl,
      });
    },
    [startOrResumeDownload]
  );

  const deleteDownload = useCallback(async (id: string) => {
    const ctrl = controllersRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      controllersRef.current.delete(id);
    }
    await deleteOfflineBlob(id);
    setOfflineDownloads((prev) => prev.filter((d) => d.id !== id));
  }, []);

  const clearAllDownloads = useCallback(async () => {
    for (const ctrl of controllersRef.current.values()) ctrl.abort();
    controllersRef.current.clear();
    await clearAllOfflineBlobs();
    setOfflineDownloads([]);
  }, []);

  const resolveOfflinePlaybackUrl = useCallback(async (id: string): Promise<string | null> => {
    const blobUrl = await getOfflineBlobUrl(id);
    if (blobUrl) return blobUrl;
    const rec = downloadsRef.current.find((d) => d.id === id);
    return rec ? rec.sourceUrl : null;
  }, []);

  const submitMovieRequest = useCallback(
    async (title: string, type: string, language: string, notes: string): Promise<boolean> => {
      const sent = await MovieApiService.submitMovieRequest(title, type, language, notes);
      const record: MovieRequestEntity = {
        id: `req-${Date.now()}`,
        title: title.trim(),
        type,
        language: language.trim() || 'Any',
        notes: notes.trim(),
        status: sent ? 'SENT' : 'QUEUED',
        createdAt: Date.now(),
      };
      setMovieRequests((prev) => [record, ...prev]);
      return sent;
    },
    []
  );

  const value = useMemo<AppStoreContextValue>(
    () => ({
      prefs,
      effectiveFamilySafe,
      hasAppPin,
      watchlist,
      savedPaths,
      watchHistory,
      sportsReminders,
      searchHistory,
      offlineDownloads,
      movieRequests,
      notifications,
      readNotificationIds,
      unreadNotificationCount,
      latestIncomingAlert,
      setApiLanguage,
      setFamilySafe,
      setHidePrivateZoneForever,
      setKidsMode,
      setAppLock,
      verifyAppPin,
      setSubtitleSettings,
      resetSubtitleSettings,
      setPlaybackMode,
      setNewMovieAlerts,
      markNotificationRead,
      markAllNotificationsRead,
      dismissIncomingAlert,
      refreshNotifications,
      registerAlertClickHandler,
      toggleWatchlist,
      toggleWatchlistFolder,
      removeWatchlist,
      exportWatchlistJson,
      importWatchlistJson,
      saveWatchProgress,
      getWatchProgress,
      removeWatchHistoryItem,
      clearWatchHistory,
      toggleSportsReminder,
      removeSportsReminder,
      addSearchHistory,
      removeSearchHistory,
      clearSearchHistory,
      startOrResumeDownload,
      pauseDownload,
      resumeDownload,
      deleteDownload,
      clearAllDownloads,
      resolveOfflinePlaybackUrl,
      submitMovieRequest,
    }),
    [
      prefs,
      effectiveFamilySafe,
      hasAppPin,
      watchlist,
      savedPaths,
      watchHistory,
      sportsReminders,
      searchHistory,
      offlineDownloads,
      movieRequests,
      notifications,
      readNotificationIds,
      unreadNotificationCount,
      latestIncomingAlert,
      setApiLanguage,
      setFamilySafe,
      setHidePrivateZoneForever,
      setKidsMode,
      setAppLock,
      verifyAppPin,
      setSubtitleSettings,
      resetSubtitleSettings,
      setPlaybackMode,
      setNewMovieAlerts,
      markNotificationRead,
      markAllNotificationsRead,
      dismissIncomingAlert,
      refreshNotifications,
      registerAlertClickHandler,
      toggleWatchlist,
      toggleWatchlistFolder,
      removeWatchlist,
      exportWatchlistJson,
      importWatchlistJson,
      saveWatchProgress,
      getWatchProgress,
      removeWatchHistoryItem,
      clearWatchHistory,
      toggleSportsReminder,
      removeSportsReminder,
      addSearchHistory,
      removeSearchHistory,
      clearSearchHistory,
      startOrResumeDownload,
      pauseDownload,
      resumeDownload,
      deleteDownload,
      clearAllDownloads,
      resolveOfflinePlaybackUrl,
      submitMovieRequest,
    ]
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStoreContextValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error('useAppStore must be used inside AppStoreProvider');
  return ctx;
}
