import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  doc,
  getFirestore,
  increment,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore/lite';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  APP_VERSION,
  getNativeCapacitorAppInfo,
  isCapacitorNativeApp,
} from './contentRules';

const DEVICE_ID_LS_KEY = 'cv_device_id_v1';
const DEVICE_REGISTERED_LS_KEY = 'cv_device_registered_v1';
const LAST_HEARTBEAT_TS_KEY = 'cv_last_heartbeat_ms';

export type TelemetryPlatform = 'android' | 'web';
export type DownloadEventSource =
  | 'update_modal'
  | 'update_banner'
  | 'account_update'
  | 'apk_install';

function getLiteDb() {
  const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

function randomIdSuffix(len = 16): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const out: string[] = [];
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) {
      out.push(chars[buf[i] % chars.length]);
    }
    return out.join('');
  }
  for (let i = 0; i < len; i++) {
    out.push(chars[Math.floor(Math.random() * chars.length)]);
  }
  return out.join('');
}

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_LS_KEY) || '';
    if (/^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = `dev_${randomIdSuffix(20)}`.slice(0, 48);
    localStorage.setItem(DEVICE_ID_LS_KEY, created);
    return created;
  } catch {
    return `dev_${randomIdSuffix(20)}`;
  }
}

export function getDevicePlatform(): TelemetryPlatform {
  return isCapacitorNativeApp() ? 'android' : 'web';
}

function getTodayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

let cachedAppVersion = APP_VERSION.slice(0, 32);
async function resolveClientVersion(): Promise<string> {
  if (isCapacitorNativeApp()) {
    const info = await getNativeCapacitorAppInfo().catch(() => null);
    if (info?.version) {
      cachedAppVersion = info.version.replace(/^v/i, '').slice(0, 32) || APP_VERSION;
    }
  }
  return cachedAppVersion || '1.0.0';
}

let sessionCountedThisBoot = false;
let heartbeatInFlight = false;

export async function recordDeviceHeartbeat(forceSessionCount = false): Promise<void> {
  if (heartbeatInFlight) return;
  const now = Date.now();

  try {
    const lastTs = Number(sessionStorage.getItem(LAST_HEARTBEAT_TS_KEY) || '0');
    if (!forceSessionCount && sessionCountedThisBoot && now - lastTs < 150_000) {
      return;
    }
  } catch {
    // ignore sessionStorage restrictions
  }

  heartbeatInFlight = true;
  const liteDb = getLiteDb();
  const deviceId = getOrCreateDeviceId();
  const platform = getDevicePlatform();
  const appVersion = await resolveClientVersion();
  const lastDay = getTodayDateKey();
  const docRef = doc(liteDb, 'deviceSessions', deviceId);
  const countThisSession = forceSessionCount || !sessionCountedThisBoot;

  let alreadyRegistered = false;
  try {
    alreadyRegistered = localStorage.getItem(DEVICE_REGISTERED_LS_KEY) === '1';
  } catch {
    alreadyRegistered = false;
  }

  try {
    if (alreadyRegistered) {
      try {
        await updateDoc(docRef, {
          appVersion,
          lastDay,
          lastSeenAt: serverTimestamp(),
          ...(countThisSession ? { sessionsCount: increment(1) } : {}),
        });
        sessionCountedThisBoot = true;
        try {
          sessionStorage.setItem(LAST_HEARTBEAT_TS_KEY, String(Date.now()));
        } catch {
          // ignore
        }
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (!msg.includes('not-found') && !msg.includes('no document to update')) {
          throw err;
        }
      }
    }

    try {
      await setDoc(docRef, {
        deviceId,
        platform,
        appVersion,
        lastDay,
        sessionsCount: 1,
        apkClicks: 0,
        firstSeenAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      });
      try {
        localStorage.setItem(DEVICE_REGISTERED_LS_KEY, '1');
        sessionStorage.setItem(LAST_HEARTBEAT_TS_KEY, String(Date.now()));
      } catch {
        // ignore
      }
      sessionCountedThisBoot = true;
    } catch {
      try {
        await updateDoc(docRef, {
          appVersion,
          lastDay,
          lastSeenAt: serverTimestamp(),
        });
        localStorage.setItem(DEVICE_REGISTERED_LS_KEY, '1');
        sessionCountedThisBoot = true;
      } catch {
        // Non-blocking telemetry
      }
    }
  } catch {
    // Never disrupt viewer streaming if offline/quota-limited
  } finally {
    heartbeatInFlight = false;
  }
}

export async function trackApkDownloadClick(source: DownloadEventSource): Promise<void> {
  const liteDb = getLiteDb();
  const deviceId = getOrCreateDeviceId();
  const platform = getDevicePlatform();
  const appVersion = await resolveClientVersion();
  const lastDay = getTodayDateKey();
  const eventId = `evt_${Date.now()}_${randomIdSuffix(8)}`.slice(0, 64);

  void import('./googleAnalytics')
    .then((m) => m.trackGaEvent('apk_download_click', { source, platform, app_version: appVersion }))
    .catch(() => {});

  try {
    await setDoc(doc(liteDb, 'downloadEvents', eventId), {
      deviceId,
      platform,
      appVersion,
      source,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking telemetry
  }

  const sessionRef = doc(liteDb, 'deviceSessions', deviceId);
  try {
    await updateDoc(sessionRef, {
      appVersion,
      lastDay,
      apkClicks: increment(1),
      lastSeenAt: serverTimestamp(),
    });
    localStorage.setItem(DEVICE_REGISTERED_LS_KEY, '1');
  } catch {
    try {
      await setDoc(sessionRef, {
        deviceId,
        platform,
        appVersion,
        lastDay,
        sessionsCount: 1,
        apkClicks: 1,
        firstSeenAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      });
      localStorage.setItem(DEVICE_REGISTERED_LS_KEY, '1');
    } catch {
      // Non-blocking telemetry
    }
  }
}
