import firebaseConfig from '../../firebase-applet-config.json';
import {
  APP_VERSION,
  getNativeCapacitorAppInfo,
  isCapacitorNativeApp,
} from './contentRules';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __msbdGaConfiguredId?: string;
    __msbdGtmContainerId?: string;
  }
}

const DEFAULT_GA_MEASUREMENT_ID = 'G-N432BNLMRL';
const DEFAULT_GTM_CONTAINER_ID = 'GTM-T4S7ZXJW';
const GA_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/i;
const GA_SCRIPT_ID = 'msbd-ga4-gtag';

let initializedId = '';
let cachedPlatform: 'android' | 'web' = isCapacitorNativeApp() ? 'android' : 'web';
let cachedVersion = APP_VERSION.replace(/^v/i, '').slice(0, 32) || '1.0.0';

export function getGaMeasurementId(): string {
  const viteEnv = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  const fromEnv =
    typeof viteEnv?.VITE_GA_MEASUREMENT_ID === 'string'
      ? viteEnv.VITE_GA_MEASUREMENT_ID.trim()
      : '';
  const fromFirebase =
    typeof firebaseConfig.measurementId === 'string'
      ? firebaseConfig.measurementId.trim()
      : '';
  const candidate = fromEnv || fromFirebase || DEFAULT_GA_MEASUREMENT_ID;
  return GA_ID_PATTERN.test(candidate) ? candidate.toUpperCase() : '';
}

export function isGoogleAnalyticsConfigured(): boolean {
  return getGaMeasurementId().length > 0;
}

export function initGoogleAnalytics(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const measurementId = getGaMeasurementId();
  if (!measurementId) return false;
  if (initializedId === measurementId) return true;

  initializedId = measurementId;
  cachedPlatform = isCapacitorNativeApp() ? 'android' : 'web';

  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer?.push(arguments);
    };
  }

  if (window.__msbdGaConfiguredId !== measurementId) {
    window.gtag('js', new Date());
    window.gtag('config', measurementId, {
      send_page_view: false,
      anonymize_ip: true,
      cookie_flags: window.location.protocol === 'https:' ? 'SameSite=None;Secure' : 'SameSite=Lax',
      app_name: 'MovieStream BD',
      app_platform: cachedPlatform,
      app_version: cachedVersion,
    });
    window.__msbdGaConfiguredId = measurementId;
  }

  window.gtag('set', 'user_properties', {
    app_platform: cachedPlatform,
    app_version: cachedVersion,
  });

  const hasExistingGoogleTag =
    Boolean(document.getElementById(GA_SCRIPT_ID)) ||
    Boolean(document.querySelector('script[src*="googletagmanager.com/"]'));
  if (!hasExistingGoogleTag) {
    const script = document.createElement('script');
    script.id = GA_SCRIPT_ID;
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(DEFAULT_GTM_CONTAINER_ID)}`;
    document.head.appendChild(script);
    window.__msbdGtmContainerId = DEFAULT_GTM_CONTAINER_ID;
  }

  if (isCapacitorNativeApp()) {
    void getNativeCapacitorAppInfo()
      .then((info) => {
        if (info?.version) {
          cachedVersion = info.version.replace(/^v/i, '').slice(0, 32) || cachedVersion;
          window.gtag?.('set', 'user_properties', {
            app_platform: cachedPlatform,
            app_version: cachedVersion,
          });
        }
      })
      .catch(() => {});
  }

  return true;
}

export function trackGaPageView(pagePath: string, pageTitle?: string): void {
  if (typeof window === 'undefined') return;
  if (!initializedId && !initGoogleAnalytics()) return;
  const cleanPath = pagePath.startsWith('/') ? pagePath : `/${pagePath}`;
  try {
    window.gtag?.('event', 'page_view', {
      page_path: cleanPath,
      page_location: `${window.location.origin}${cleanPath}`,
      page_title: pageTitle || document.title || 'MovieStream BD',
      app_platform: cachedPlatform,
      app_version: cachedVersion,
    });
  } catch {
    // Non-blocking analytics
  }
}

export function trackGaEvent(
  eventName: string,
  params: Record<string, string | number | boolean> = {}
): void {
  if (typeof window === 'undefined') return;
  if (!initializedId && !initGoogleAnalytics()) return;
  const safeName = eventName.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
  if (!safeName) return;
  try {
    window.gtag?.('event', safeName, {
      ...params,
      app_platform: cachedPlatform,
      app_version: cachedVersion,
    });
  } catch {
    // Non-blocking analytics
  }
}
