import {
  Timestamp,
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  OperationType,
  PRIMARY_ADMIN_EMAIL,
  db,
  handleFirestoreError,
} from './firebaseClient';

export type TelemetryPlatform = 'android' | 'web';
export type DownloadEventSource =
  | 'update_modal'
  | 'update_banner'
  | 'account_update'
  | 'apk_install';

export interface ActiveDeviceRecord {
  deviceId: string;
  platform: TelemetryPlatform;
  appVersion: string;
  lastDay: string;
  sessionsCount: number;
  apkClicks: number;
  lastSeenMs: number;
  firstSeenMs: number;
}

export interface DownloadEventRecord {
  id: string;
  deviceId: string;
  platform: TelemetryPlatform;
  appVersion: string;
  source: DownloadEventSource;
  createdAtMs: number;
}

export interface OwnerAnalyticsSummary {
  liveOnlineCount: number;
  activeTodayCount: number;
  totalDevicesCount: number;
  androidDevicesCount: number;
  webDevicesCount: number;
  inAppDownloadClicksCount: number;
  recentDevices: ActiveDeviceRecord[];
  recentDownloads: DownloadEventRecord[];
  fetchedAtMs: number;
}

function getTodayDateKey(): string {
  // Use UTC YYYY-MM-DD consistently so client date matches server queries cleanly
  return new Date().toISOString().slice(0, 10);
}

export async function checkIsVerifiedAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if ((user.email || '').toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

function toMs(val: unknown): number {
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

export async function fetchOwnerAnalyticsSummary(
  liveWindowMinutes = 5
): Promise<OwnerAnalyticsSummary> {
  const todayKey = getTodayDateKey();
  const cutoffTs = Timestamp.fromMillis(Date.now() - liveWindowMinutes * 60_000);
  const sessionsCol = collection(db, 'deviceSessions');
  const downloadsCol = collection(db, 'downloadEvents');

  try {
    const [
      totalSnap,
      androidSnap,
      webSnap,
      todaySnap,
      liveSnap,
      dlCountSnap,
      recentDevicesSnap,
      recentDownloadsSnap,
    ] = await Promise.all([
      getCountFromServer(sessionsCol),
      getCountFromServer(query(sessionsCol, where('platform', '==', 'android'))),
      getCountFromServer(query(sessionsCol, where('platform', '==', 'web'))),
      getCountFromServer(query(sessionsCol, where('lastDay', '==', todayKey))),
      getCountFromServer(query(sessionsCol, where('lastSeenAt', '>=', cutoffTs))),
      getCountFromServer(downloadsCol),
      getDocs(query(sessionsCol, orderBy('lastSeenAt', 'desc'), limit(15))),
      getDocs(query(downloadsCol, orderBy('createdAt', 'desc'), limit(12))),
    ]);

    const recentDevices: ActiveDeviceRecord[] = recentDevicesSnap.docs.map((d) => {
      const data = d.data();
      return {
        deviceId: String(data.deviceId || d.id),
        platform: data.platform === 'android' ? 'android' : 'web',
        appVersion: String(data.appVersion || '1.0.0'),
        lastDay: String(data.lastDay || ''),
        sessionsCount: Number(data.sessionsCount || 1),
        apkClicks: Number(data.apkClicks || 0),
        lastSeenMs: toMs(data.lastSeenAt),
        firstSeenMs: toMs(data.firstSeenAt),
      };
    });

    const recentDownloads: DownloadEventRecord[] = recentDownloadsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        deviceId: String(data.deviceId || ''),
        platform: data.platform === 'android' ? 'android' : 'web',
        appVersion: String(data.appVersion || '1.0.0'),
        source: (data.source as DownloadEventSource) || 'account_update',
        createdAtMs: toMs(data.createdAt),
      };
    });

    return {
      liveOnlineCount: liveSnap.data().count,
      activeTodayCount: todaySnap.data().count,
      totalDevicesCount: totalSnap.data().count,
      androidDevicesCount: androidSnap.data().count,
      webDevicesCount: webSnap.data().count,
      inAppDownloadClicksCount: dlCountSnap.data().count,
      recentDevices,
      recentDownloads,
      fetchedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'deviceSessions');
  }
}

export function subscribeRecentDevicesLive(
  onUpdate: (devices: ActiveDeviceRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, 'deviceSessions'), orderBy('lastSeenAt', 'desc'), limit(15));
  return onSnapshot(
    q,
    (snap) => {
      const list: ActiveDeviceRecord[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          deviceId: String(data.deviceId || d.id),
          platform: data.platform === 'android' ? 'android' : 'web',
          appVersion: String(data.appVersion || '1.0.0'),
          lastDay: String(data.lastDay || ''),
          sessionsCount: Number(data.sessionsCount || 1),
          apkClicks: Number(data.apkClicks || 0),
          lastSeenMs: toMs(data.lastSeenAt),
          firstSeenMs: toMs(data.firstSeenAt),
        };
      });
      onUpdate(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'deviceSessions');
      } catch (wrapped) {
        onError?.(wrapped);
      }
    }
  );
}
