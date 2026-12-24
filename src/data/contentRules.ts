import type { ExploreCategory, MediaItem, StreamingPlatform } from '../types/media';

const API_BASE_ORIGIN = 'https://moviestreambd.fun';

const ADULT_REGEX =
  /(?:\b(?:adult|erotic|erotica|xxx|porn|pornographic|softcore|soft\s*porn|hentai|ecchi|nsfw|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|uncut|unrated|nymphomaniac|obscene|lust\s+stories|gabriel'?s\s+inferno|charmsukh|gandi\s*baat|rasleela|kamasutra|kama\s*sutra|playboy|penthouse|onlyfans|bdsm|fetish|nudity|stripper|brothel|escort|milf|stepmom|stepsis|bhabhi|devar|palang\s*tod|threesome|orgy|incest|nc-?17|adult\s*animation|tv-?ma|r-?rated|sexually\s+explicit)\b|\b(?:sex|sexy|lust|nude)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i;
const STRICT_ADULT_DESC_REGEX =
  /(?:\b(?:erotic|erotica|porn|pornographic|softcore|soft\s*porn|hentai|nsfw|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|charmsukh|gandi\s*baat|sexually\s+explicit|nudity|xxx)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i;
const ADULT_SECTION_TITLE_REGEX =
  /(?:\b(?:adult|erotic|erotica|nsfw|porn|xxx|softcore|uncut|unrated|midnight|adult\s*animation|private\s*zone)\b|18\+)/i;
const KIDS_BLOCK_SECTION_TITLE_REGEX =
  /\b(?:bl\s*story|short\s*drama|horror|gangster|crime|romance|romantic|hot\s+returnings|bet\+)\b/i;
const HINDI_REGEX = /\bhindi\b/i;

const _viteEnv = (import.meta as unknown as { env?: Record<string, unknown> }).env;
const _rawBuild = Number(_viteEnv?.VITE_APP_BUILD_NUMBER);
export const APP_BUILD_NUMBER = Number.isFinite(_rawBuild) && _rawBuild > 0 ? Math.floor(_rawBuild) : 1;
const _rawRepo = (typeof _viteEnv?.VITE_GITHUB_REPO === 'string' ? _viteEnv.VITE_GITHUB_REPO : '')
  .trim()
  .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
  .replace(/\.git$/i, '')
  .replace(/^\/+|\/+$/g, '');
export const GITHUB_APK_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(_rawRepo)
  ? _rawRepo
  : 'shehabkabir394-collab/Pc-app';
export const GITHUB_APK_REPOS: ReadonlyArray<string> = Array.from(
  new Set([GITHUB_APK_REPO, 'shehabkabir394-collab/Pc-app'])
);
export const APP_VERSION = APP_BUILD_NUMBER > 1 ? `1.0.${APP_BUILD_NUMBER}` : '1.0.1';

export interface DesktopUpdateProgress {
  status: 'idle' | 'downloading' | 'installing' | 'error';
  receivedBytes: number;
  totalBytes: number;
  percent: number;
  error?: string;
}

export interface DesktopAppInfo {
  version: string;
  buildNumber: number;
  platform: string;
}

export type PcDownloadStatus =
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'interrupted'
  | 'cancelled'
  | 'failed';

export interface PcDownloadItem {
  id: string;
  url: string;
  title: string;
  filename: string;
  savePath: string;
  poster?: string;
  quality?: string;
  status: PcDownloadStatus;
  receivedBytes: number;
  totalBytes: number;
  speedBps: number;
  canResume?: boolean;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface PcDownloadSnapshot {
  downloadDir: string;
  items: PcDownloadItem[];
}

export interface PcDownloadStartPayload {
  url: string;
  filename?: string;
  title?: string;
  poster?: string;
  quality?: string;
}

export interface DesktopDownloadManagerBridge {
  list: () => Promise<PcDownloadSnapshot>;
  start: (payload: PcDownloadStartPayload) => Promise<{ ok: boolean; error?: string }>;
  pause: (id: string) => Promise<{ ok: boolean; error?: string }>;
  resume: (id: string) => Promise<{ ok: boolean; mode?: string; error?: string }>;
  cancel: (id: string) => Promise<{ ok: boolean; error?: string }>;
  remove: (id: string, deleteFile?: boolean) => Promise<{ ok: boolean; error?: string }>;
  clearCompleted: () => Promise<{ ok: boolean }>;
  openFile: (id: string) => Promise<{ ok: boolean; error?: string }>;
  showInFolder: (id: string) => Promise<{ ok: boolean; error?: string }>;
  chooseDir: () => Promise<{ ok: boolean; canceled?: boolean; downloadDir: string; error?: string }>;
  openDir: () => Promise<{ ok: boolean; error?: string }>;
  onUpdate: (cb: (snapshot: PcDownloadSnapshot) => void) => () => void;
}

export interface DesktopBridge {
  isDesktopApp: boolean;
  platform: string;
  getAppInfo?: () => Promise<DesktopAppInfo>;
  downloadAndInstallUpdate?: (
    url: string,
    filename: string
  ) => Promise<{ ok: boolean; filePath?: string; action?: string; error?: string }>;
  cancelUpdateDownload?: () => Promise<{ ok: boolean }>;
  onUpdateProgress?: (cb: (payload: DesktopUpdateProgress) => void) => () => void;
  onWindowFocused?: (cb: () => void) => () => void;
  downloadManager?: DesktopDownloadManagerBridge;
}

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { MovieStreamDesktop?: DesktopBridge }).MovieStreamDesktop;
  return bridge && bridge.isDesktopApp ? bridge : null;
}

export function getDesktopDownloadManager(): DesktopDownloadManagerBridge | null {
  return getDesktopBridge()?.downloadManager || null;
}

export async function startDirectPcDownload(payload: PcDownloadStartPayload): Promise<{
  ok: boolean;
  mode: 'desktop' | 'browser';
  error?: string;
}> {
  if (typeof window === 'undefined') {
    return { ok: false, mode: 'browser', error: 'Window unavailable.' };
  }
  let resolvedUrl = '';
  try {
    const parsed = new URL(payload.url, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, mode: 'browser', error: 'Unsupported download URL.' };
    }
    resolvedUrl = parsed.toString();
  } catch {
    return { ok: false, mode: 'browser', error: 'Invalid download URL.' };
  }

  const dm = getDesktopDownloadManager();
  if (dm) {
    const res = await dm.start({
      url: resolvedUrl,
      filename: payload.filename,
      title: payload.title,
      poster: payload.poster,
      quality: payload.quality,
    });
    return { ok: Boolean(res?.ok), mode: 'desktop', error: res?.error };
  }

  const a = document.createElement('a');
  a.href = resolvedUrl;
  if (payload.filename) a.download = payload.filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1500);
  return { ok: true, mode: 'browser' };
}

export const supportedLanguages: ReadonlyArray<[string, string]> = [
  ['en', 'English (EN)'],
  ['bn', 'বাংলা (BN)'],
  ['hi', 'हिन्दी (HI)'],
  ['ar', 'العربية (AR)'],
  ['fr', 'Français (FR)'],
  ['id', 'Indonesia (ID)'],
  ['ur', 'اردو (UR)'],
];

export const exploreCategories: ReadonlyArray<ExploreCategory> = [
  { icon: '📦', title: 'Source Archive', bnLabel: 'আর্কাইভ (সব)', categoryPath: '/archive' },
  { icon: '🔥', title: 'MovieStream BD', bnLabel: 'মুভিস্ট্রিম বিডি', categoryPath: '/mlbd' },
  { icon: '🆕', title: 'Recently Added', bnLabel: 'নতুন আপলোড', categoryPath: '/new' },
  { icon: '⏳', title: 'Ongoing Series', bnLabel: 'চলমান সিরিজ', categoryPath: '/ongoing' },
  { icon: '🇧🇩', title: 'Bangla', bnLabel: 'বাংলা মুভি', categoryPath: '/language/bangla' },
  { icon: '🎙️', title: 'Bangla Dubbed', bnLabel: 'বাংলা ডাবড', categoryPath: '/language/bangla-dubbed' },
  { icon: '🎧', title: 'Dual Audio', bnLabel: 'ডুয়াল অডিও', categoryPath: '/language/dual-audio' },
  { icon: '🎤', title: 'Hindi Dubbed', bnLabel: 'হিন্দি ডাবড', categoryPath: '/language/hindi-dubbed' },
  { icon: '🎬', title: 'Bollywood', bnLabel: 'বলিউড', categoryPath: '/bollywood' },
  { icon: '🎥', title: 'Hollywood', bnLabel: 'হলিউড', categoryPath: '/language/english' },
  { icon: '🌏', title: 'South Indian', bnLabel: 'সাউথ ইন্ডিয়ান', categoryPath: '/southIndian' },
  { icon: '🇰🇷', title: 'K-Drama', bnLabel: 'কে-ড্রামা', categoryPath: '/language/korean' },
  { icon: '🇨🇳', title: 'C-Drama', bnLabel: 'সি-ড্রামা', categoryPath: '/language/chinese' },
  { icon: '🇯🇵', title: 'J-Drama', bnLabel: 'জে-ড্রামা', categoryPath: '/language/japanese-drama' },
  { icon: '🇹🇷', title: 'Turkish Drama', bnLabel: 'তুর্কি ড্রামা', categoryPath: '/language/turkish' },
  { icon: '🍥', title: 'Anime', bnLabel: 'এনিমে', categoryPath: '/anime' },
  { icon: '🎨', title: 'Animation', bnLabel: 'অ্যানিমেশন', categoryPath: '/genre/animation' },
  { icon: '🤼', title: 'WWE', bnLabel: 'ডব্লিউডব্লিউই', categoryPath: '/category/wwe' },
  { icon: '🛡️', title: 'MCU', bnLabel: 'মার্ভেল', categoryPath: '/collection/mcu-marvel-cinematic-universe' },
  { icon: '🦇', title: 'DC Universe', bnLabel: 'ডিসি', categoryPath: '/collection/dc-universe-dceu-dcu' },
  { icon: '👻', title: 'Horror', bnLabel: 'হরর', categoryPath: '/genre/horror' },
  { icon: '🔒', title: 'Private Zone (18+)', bnLabel: 'প্রাইভেট জোন (১৮+)', categoryPath: '/midnight' },
];

export const quickNavTabs: ReadonlyArray<[string, string]> = [
  ['HOME', 'home'],
  ['MOVIESTREAM BD', '/mlbd'],
  ['MOVIES', '/type/movies'],
  ['WEB SERIES', '/type/series'],
  ['HINDI DUBBED', '/language/hindi-dubbed'],
  ['K-DRAMA', '/language/korean'],
  ['SOUTH INDIAN', '/southIndian'],
  ['ANIME', '/anime'],
];

export const kidsQuickNavTabs: ReadonlyArray<[string, string]> = [
  ['CARTOONS HOME', 'home'],
  ['ANIMATION', '/genre/animation'],
  ['KIDS ANIME', '/anime'],
  ['HINDI CARTOONS', '/language/hindi-dubbed'],
  ['BANGLA', '/language/bangla'],
  ['ENGLISH', '/language/english'],
];

export const streamingPlatforms: ReadonlyArray<StreamingPlatform> = [
  { name: 'Chorki', shortCode: 'CH', logoUrl: '/images/chorki-logo.svg' },
  { name: 'Bongo', shortCode: 'BG', logoUrl: 'https://www.google.com/s2/favicons?domain=bongobd.com&sz=128' },
  { name: 'Hoichoi', shortCode: 'H', logoUrl: 'https://www.google.com/s2/favicons?domain=hoichoi.tv&sz=128' },
  { name: 'Zee5', shortCode: 'Z5', logoUrl: 'https://www.google.com/s2/favicons?domain=zee5.com&sz=128' },
  { name: 'Netflix', shortCode: 'N', logoUrl: 'https://www.google.com/s2/favicons?domain=netflix.com&sz=128' },
  { name: 'Prime Video', shortCode: 'PV', logoUrl: 'https://www.google.com/s2/favicons?domain=primevideo.com&sz=128' },
  { name: 'Disney+', shortCode: 'D+', logoUrl: 'https://www.google.com/s2/favicons?domain=disneyplus.com&sz=128' },
  { name: 'Apple TV+', shortCode: 'TV+', logoUrl: 'https://www.google.com/s2/favicons?domain=tv.apple.com&sz=128' },
  { name: 'Max', shortCode: 'MAX', logoUrl: 'https://www.google.com/s2/favicons?domain=max.com&sz=128' },
  { name: 'Crunchyroll', shortCode: 'CR', logoUrl: 'https://www.google.com/s2/favicons?domain=crunchyroll.com&sz=128' },
  { name: 'Viu', shortCode: 'Viu', logoUrl: 'https://www.google.com/s2/favicons?domain=viu.com&sz=128' },
  { name: 'Hulu', shortCode: 'hulu', logoUrl: 'https://www.google.com/s2/favicons?domain=hulu.com&sz=128' },
];

export const rankingChips: ReadonlyArray<[string, string]> = [
  ['Top 10', 'top'],
  ['Popular', 'popular'],
  ['Top Rated', 'top-rated'],
  ['Trending', 'trending'],
  ['Recently Updated', 'recently-updated'],
];

const SAME_ORIGIN_API_PREFIXES = [
  '/api/movie-api/download-file',
  '/api/mlbd/',
  '/api/mlbd-stream.mp4',
  '/api/mlbd-hls.m3u8',
  '/api/cinepulse-media',
  '/api/moviebox-image/',
  '/api/moviebox-subtitle/',
  '/api/sports-hls',
];

function stripApiKeys(u: string): string {
  return u.replace(/([?&])(api_key|apikey|x-api-key)=[^&#]*/gi, '$1').replace(/[?&]+$/, '');
}

export interface NativeCapacitorHttpPlugin {
  request(options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    data?: unknown;
    responseType?: 'text' | 'json' | 'blob' | 'arraybuffer' | 'document';
    connectTimeout?: number;
    readTimeout?: number;
  }): Promise<{ status: number; data: unknown; headers?: Record<string, string> }>;
}

export function isCapacitorNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export async function getNativeCapacitorAppInfo(): Promise<{ version: string; build: number } | null> {
  if (!isCapacitorNativeApp()) return null;
  const cap = (
    window as unknown as {
      Capacitor?: {
        Plugins?: {
          App?: {
            getInfo?: () => Promise<{ version?: string; build?: string | number }>;
          };
        };
      };
    }
  ).Capacitor;
  if (typeof cap?.Plugins?.App?.getInfo !== 'function') return null;
  try {
    const info = await cap.Plugins.App.getInfo();
    const build = Math.floor(Number(info?.build || 0)) || 0;
    const version = typeof info?.version === 'string' ? info.version.trim() : '';
    return { version, build };
  } catch {
    return null;
  }
}

export function isNativeBundledApp(): boolean {
  if (!isCapacitorNativeApp()) return false;
  const host = (window.location?.hostname || '').toLowerCase();
  const proto = (window.location?.protocol || '').toLowerCase();
  return proto === 'capacitor:' || ((host === 'localhost' || host === '127.0.0.1') && !window.location?.port);
}

export interface NativeInAppUpdaterBridge {
  isSupported?: () => boolean;
  canRequestPackageInstalls?: () => boolean;
  openInstallPermissionSettings?: () => boolean;
  startInAppUpdate?: (apkUrl: string, versionTag?: string) => boolean;
  retryInstallDownloadedApk?: () => boolean;
}

export function getNativeInAppUpdater(): NativeInAppUpdaterBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { MovieStreamUpdater?: NativeInAppUpdaterBridge }).MovieStreamUpdater;
  if (!bridge || typeof bridge.startInAppUpdate !== 'function') return null;
  if (typeof bridge.isSupported === 'function' && !bridge.isSupported()) return null;
  return bridge;
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent || '');
}

export function getNativeCapacitorHttp(): NativeCapacitorHttpPlugin | null {
  if (typeof window === 'undefined' || !isNativeBundledApp()) return null;
  const cap = (
    window as unknown as {
      Capacitor?: { Plugins?: { CapacitorHttp?: NativeCapacitorHttpPlugin } };
    }
  ).Capacitor;
  return typeof cap?.Plugins?.CapacitorHttp?.request === 'function'
    ? cap.Plugins.CapacitorHttp
    : null;
}

export function getApiOrigin(): string {
  const env = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  const configured =
    typeof env?.VITE_API_BASE === 'string'
      ? env.VITE_API_BASE.trim().replace(/\/+$/, '')
      : '';
  if (configured) return configured;
  return isNativeBundledApp() ? API_BASE_ORIGIN : '';
}

export function resolveEndpointUrl(pathAndQuery: string): string {
  if (!pathAndQuery) return '';
  if (/^https?:\/\//i.test(pathAndQuery)) return pathAndQuery;
  const origin = getApiOrigin();
  if (origin && pathAndQuery.startsWith('/api/')) {
    return `${origin}${pathAndQuery}`;
  }
  return pathAndQuery;
}

function decodeBase64UrlUtf8(b64Url: string): string | null {
  try {
    const norm = b64Url.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    const bin = atob(`${norm}${pad}`);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Extracts and validates the upstream CDN URL encoded inside a signed `?t=<b64url>.<sig>` token.
 * Only allows verified HTTPS worker CDN domains used by MovieStream BD.
 */
export function decodeMlbdSignedUrl(rawUrl: string | undefined | null): string | null {
  const raw = (rawUrl || '').trim();
  if (!raw) return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : API_BASE_ORIGIN;
    const u = new URL(raw, base);
    if (
      u.pathname !== '/api/mlbd-stream.mp4' &&
      u.pathname !== '/api/mlbd-hls.m3u8' &&
      !u.pathname.startsWith('/api/moviebox-subtitle/')
    ) {
      return null;
    }
    const t = (u.searchParams.get('t') || '').trim();
    if (!t) return null;
    const payloadPart = t.split('.')[0];
    if (!payloadPart) return null;
    const decoded = decodeBase64UrlUtf8(payloadPart);
    if (!decoded) return null;
    const target = new URL(decoded);
    if (target.protocol !== 'https:') return null;
    const host = target.hostname.toLowerCase();
    if (!host.endsWith('.workers.dev')) return null;
    return target.toString();
  } catch {
    return null;
  }
}

function isEdgeHlsHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h.startsWith('mlbd-hls.') || (h.includes('edge-') && h.endsWith('.workers.dev'));
}

/**
 * Unwraps Direct MP4 CDN (`fsl-cdn.*.workers.dev`) URLs which reliably support
 * HTTP 206 Partial Content Range requests & CORS (`Access-Control-Allow-Origin: *`),
 * whereas `moviestreambd.fun/api/mlbd-stream.mp4` intermittently omits `Content-Range`.
 */
export function unwrapDirectMp4CdnUrl(rawUrl: string | undefined | null): string | null {
  const decoded = decodeMlbdSignedUrl(rawUrl);
  if (!decoded) return null;
  try {
    const u = new URL(decoded);
    if (isEdgeHlsHostname(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Unwraps `mlbd-hls.edge-*.workers.dev` URLs from signed proxy tokens so
 * Capacitor native HTTP can fetch HLS manifests, fMP4 segments, and VTT subtitles
 * without sending an `Origin: https://localhost` header (which the CDN blocks with 403).
 */
export function unwrapEdgeDeliveryUrl(rawUrl: string | undefined | null): string | null {
  const raw = (rawUrl || '').trim();
  if (!raw) return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : API_BASE_ORIGIN;
    const direct = new URL(raw, base);
    if (isEdgeHlsHostname(direct.hostname) && direct.protocol === 'https:') {
      return direct.toString();
    }
  } catch {
    // ignore
  }
  const decoded = decodeMlbdSignedUrl(raw);
  if (!decoded) return null;
  try {
    const u = new URL(decoded);
    return isEdgeHlsHostname(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Validates and resolves external/relative media URLs while blocking unsafe schemes
 * (javascript:, data:, vbscript:) and keeping allowlisted /api/* proxy paths on same origin
 * on web (or resolving to upstream origin in bundled native APKs) so streaming, downloads,
 * Range resume, offline saving, and ZIP generation work reliably.
 */
export function sanitizeMediaUrl(rawUrl: string | undefined | null): string {
  const u = (rawUrl || '').trim();
  if (!u) return '';
  if (u.startsWith('blob:')) return u;
  if (u.startsWith('/images/') || u.startsWith('/fonts/')) return u;
  if (/^(javascript|data|vbscript|file):/i.test(u)) return '';
  const apiOrigin = getApiOrigin();
  if (SAME_ORIGIN_API_PREFIXES.some((prefix) => u.startsWith(prefix))) {
    const clean = stripApiKeys(u);
    return apiOrigin ? `${apiOrigin}${clean}` : clean;
  }
  if (/^https?:\/\/(?:www\.)?moviestreambd\.fun(\/api\/.+)$/i.test(u)) {
    const match = u.match(/^https?:\/\/(?:www\.)?moviestreambd\.fun(\/api\/.+)$/i);
    if (match && SAME_ORIGIN_API_PREFIXES.some((prefix) => match[1].startsWith(prefix))) {
      const clean = stripApiKeys(match[1]);
      return apiOrigin ? `${apiOrigin}${clean}` : clean;
    }
  }
  if (/^https:\/\//i.test(u)) return stripApiKeys(u);
  if (/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(u)) return stripApiKeys(u);
  if (/^http:\/\//i.test(u)) return stripApiKeys(`https://${u.slice(7)}`);
  if (u.startsWith('//')) return stripApiKeys(`https:${u}`);
  if (u.startsWith('/')) return stripApiKeys(`${API_BASE_ORIGIN}${u}`);
  return stripApiKeys(`${API_BASE_ORIGIN}/${u}`);
}

export function resolveApiUrl(rawUrl: string | undefined | null): string {
  return sanitizeMediaUrl(rawUrl);
}

/**
 * Resolves relative /api/* streaming and download links against the active Express
 * server origin (or preserves already-resolved absolute/proxy URLs), avoiding
 * broken redirects when a static fallback domain serves HTML instead of API responses.
 */
export function toUpstreamDirectUrl(rawUrl: string | undefined | null): string {
  const clean = sanitizeMediaUrl(rawUrl);
  if (!clean) return '';
  if (clean.startsWith('blob:')) return clean;
  if (clean.startsWith('/api/')) {
    return typeof window !== 'undefined' ? `${window.location.origin}${clean}` : clean;
  }
  return clean;
}

export function normalizeDownloadQuality(raw: string): { num: number; label: string } {
  const text = String(raw || '').trim();
  if (/2160|4k|uhd/i.test(text)) return { num: 2160, label: '2160p 4K' };
  if (/1440|2k|qhd/i.test(text)) return { num: 1440, label: '1440p 2K' };
  if (/1080|fhd|full\s*hd/i.test(text)) return { num: 1080, label: '1080p Full HD' };
  if (/720/i.test(text)) return { num: 720, label: '720p HD' };
  if (/540/i.test(text)) return { num: 540, label: '540p SD' };
  if (/480/i.test(text)) return { num: 480, label: '480p SD' };
  if (/360/i.test(text)) return { num: 360, label: '360p Low' };
  if (/240/i.test(text)) return { num: 240, label: '240p Low' };
  const m = text.match(/(\d{3,4})p?/i);
  if (m) {
    const n = Number(m[1]);
    return { num: n, label: `${n}p` };
  }
  return { num: 720, label: text || 'HD MP4' };
}

export function safeDownloadName(raw: string): string {
  return (
    String(raw || '')
      .replace(/[<>:"/\\|?*\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90) || 'MovieStreamBD'
  );
}

export function looksLikeErrorTextBytes(buf: ArrayBuffer | Uint8Array): boolean {
  try {
    const bytes = buf instanceof Uint8Array ? buf.subarray(0, 256) : new Uint8Array(buf.slice(0, 256));
    const head = new TextDecoder('utf-8', { fatal: false })
      .decode(bytes)
      .replace(/^\uFEFF/, '')
      .trimStart()
      .toLowerCase();
    if (!head) return false;
    if (/^(?:<!doctype|<html\b|<head\b|<body\b|<script\b|<\?xml\b)/.test(head)) return true;
    if (/^\{[\s\S]*"(?:ok"\s*:\s*false|error"\s*:)/.test(head)) return true;
    if (head.includes('security shield') || (head.includes('access denied') && head.startsWith('{'))) {
      return true;
    }
  } catch {
    // ignore decode issues on binary MP4 bytes
  }
  return false;
}

export function bestPosterUrl(item: MediaItem): string {
  const candidates = [item.poster, item.previewImage, item.bannerImage, item.rawPoster];
  const raw = candidates.find((c) => c && c.trim() && !c.trim().toLowerCase().endsWith('.svg')) || '';
  return resolveApiUrl(raw);
}

export function bestHeroImageUrl(item: MediaItem): string {
  const candidates = [item.bannerImage, item.previewImage, item.poster, item.rawPoster];
  const raw = candidates.find((c) => c && c.trim() && !c.trim().toLowerCase().endsWith('.svg')) || '';
  return resolveApiUrl(raw);
}

export function isAdultSectionTitle(sectionTitle: string | undefined | null): boolean {
  const clean = (sectionTitle || '').trim();
  if (!clean) return false;
  return ADULT_SECTION_TITLE_REGEX.test(clean);
}

export function isAdult(item: MediaItem): boolean {
  if (item.isAdult) return true;
  const hay = `${item.title} ${item.genre} ${item.typeBadge} ${item.platform} ${item.path}`;
  if (ADULT_REGEX.test(hay)) return true;
  const desc = `${item.storyline || ''} ${item.description || ''}`;
  if (STRICT_ADULT_DESC_REGEX.test(desc)) return true;
  const genreTokens = (item.genre || '')
    .toLowerCase()
    .split(/[,/|·]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return genreTokens.some((g) =>
    ['adult', 'erotic', 'erotica', 'hot', 'midnight', 'nsfw', 'xxx', 'porn', 'hentai', 'ecchi'].includes(g)
  );
}

export function isHindiDubbed(item: MediaItem): boolean {
  if (item.isHindiDubbed) return true;
  return HINDI_REGEX.test(item.language || '') || HINDI_REGEX.test(item.audioLanguage || '');
}

const KIDS_ALLOW_REGEX =
  /\b(?:cartoon|toon|toons|kids|disney|pixar|dreamworks|illumination|nickelodeon|cartoon\s*network|pogo|hungama|doraemon|shin\s*chan|shinchan|pokemon|pok[eé]mon|ben\s*10|tom\s*(?:&|and)\s*jerry|motu\s*patlu|chhota\s*bheem|peppa\s*pig|paw\s*patrol|minion|minions|despicable\s+me|frozen|moana|vaiana|encanto|coco|toy\s+story|cars\b|kung\s+fu\s+panda|shrek|madagascar|ice\s+age|zootopia|finding\s+nemo|incredibles|spider-verse|sponge\s*bob|oggy|ninja\s*hattori|beyblade|dragon\s+ball|studio\s+ghibli|totoro|masha|cocomelon|bluey|smurfs|sonic|mario|barbie|looney\s+tunes|scooby|garfield|rio\b|trolls|inside\s+out|elio|wild\s+robot|mufasa|ratatouille|wall-?e|up\b|brave|tangled|aladdin|lion\s+king|zootropolis|turning\s+red|luca|soul|elemental|puss\s+in\s+boots|hotel\s+transylvania|boss\s+baby|croods|megamind|how\s+to\s+train\s+your\s+dragon|big\s+hero\s+6|wreck-it\s+ralph|animation|animated)\b/i;

const KIDS_BLOCK_REGEX =
  /\b(?:horror|slasher|gore|ghost|conjuring|exorcist|vampire|zombie|murder|serial\s+killer|deadpool|wwe|wrestle|smackdown|sausage\s+party|south\s+park|family\s+guy|rick\s+and\s+morty|hazbin|helluva|attack\s+on\s+titan|tokyo\s+ghoul|berserk|chainsaw\s+man|death\s+note|goblin\s+slayer|highschool\s+dxd|demon\s+slayer|jujutsu|parasyte|squid\s+game|thriller|crime|adult\s+animation|big\s+mouth|bojack|american\s+dad|archer|robot\s+chicken|castlevania|invincible|the\s+boys|cyberpunk|dandadan|solo\s+leveling|made\s+in\s+abyss|elfen\s+lied|prison\s+school|redo\s+of\s+healer|haunted\s+hotel|mating\s+season|devil\s+may\s+cry|primal|vox\s+machina|bl\s+story|ecchi|harem|hentai|nsfw|erotic|sexual|r-?rated|tv-?ma|mafia|gangster|drugs|gambling|betting|killer|blood|violent|mature|sensual|affair|temptation|forbidden|seduce)\b/i;

export function isKidsContent(item: MediaItem): boolean {
  if (isAdult(item)) return false;
  const hay = `${item.title} ${item.genre} ${item.typeBadge} ${item.platform} ${item.storyline} ${item.description}`;
  if (KIDS_BLOCK_REGEX.test(hay)) return false;
  const cats = (item as { categories?: string[] }).categories;
  if (Array.isArray(cats) && cats.includes('/genre/animation')) return true;
  if (KIDS_ALLOW_REGEX.test(hay)) return true;
  return false;
}

export function isKidsBlockedCategoryPath(path: string | undefined | null): boolean {
  const clean = (path || '').trim().toLowerCase();
  if (isAdultCategoryPath(clean)) return true;
  return (
    clean === '/genre/horror' ||
    clean === '/category/wwe' ||
    clean === '/language/korean' ||
    clean === '/language/turkish'
  );
}

export function filterItems(
  items: MediaItem[],
  familySafe: boolean,
  sectionTitle = '',
  kidsMode = false
): MediaItem[] {
  if ((familySafe || kidsMode) && isAdultSectionTitle(sectionTitle)) {
    return [];
  }
  if (kidsMode && KIDS_BLOCK_SECTION_TITLE_REGEX.test(sectionTitle || '')) {
    return [];
  }
  if (kidsMode) {
    return items.filter((item) => isKidsContent(item));
  }
  return familySafe ? items.filter((item) => !isAdult(item)) : items;
}

const NOLLYWOOD_COUNTRY_RE = /\b(?:nigeria|nollywood)\b/i;
const NOLLYWOOD_TEXT_RE = /\b(?:nollywood|nigerian?|yoruba)\b/i;

export function isNollywoodItem(item: Partial<MediaItem> | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  if (NOLLYWOOD_COUNTRY_RE.test(String(item.country || ''))) return true;
  const hay = `${item.title || ''} ${item.genre || ''} ${item.platform || ''} ${item.language || ''} ${item.audioLanguage || ''} ${item.storyline || ''} ${item.description || ''} ${item.path || ''}`;
  return NOLLYWOOD_TEXT_RE.test(hay);
}

export function isNollywoodSection(section: {
  title?: string;
  categoryPath?: string;
  items?: ReadonlyArray<Partial<MediaItem>>;
} | null | undefined): boolean {
  if (!section) return false;
  const meta = `${section.title || ''} ${section.categoryPath || ''}`;
  if (NOLLYWOOD_TEXT_RE.test(meta) || NOLLYWOOD_COUNTRY_RE.test(meta)) return true;
  const items = Array.isArray(section.items) ? section.items : [];
  if (items.length === 0) return false;
  const nollyCount = items.filter((it) => isNollywoodItem(it)).length;
  return nollyCount > 0 && nollyCount / items.length >= 0.4;
}

export function deprioritizeNollywood<T extends Partial<MediaItem>>(items: ReadonlyArray<T>): T[] {
  if (!Array.isArray(items) || items.length <= 1) return items ? [...items] : [];
  const regular: T[] = [];
  const nollywood: T[] = [];
  for (const item of items) {
    if (isNollywoodItem(item)) {
      nollywood.push(item);
    } else {
      regular.push(item);
    }
  }
  return nollywood.length === 0 ? [...items] : [...regular, ...nollywood];
}

export function hashPinCode(pin: string): string {
  const clean = String(pin || '').trim();
  if (!clean) return '';
  const salted = `msbd_lock_v1:${clean}:salt94`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < salted.length; i++) {
    const ch = salted.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function decodeHtmlText(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input
    .replace(/&zwj;/gi, '\u200d')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function exactTitleKey(rawTitle: string): string {
  return decodeHtmlText(String(rawTitle || ''))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalTitleKey(rawTitle: string): string {
  const decoded = decodeHtmlText(String(rawTitle || '')).toLowerCase();
  if (!decoded.trim()) return '';
  const seasonMatch = decoded.match(/\b(?:s|season)\s*0*(\d+)\b/i);
  const partMatch = decoded.match(/\bpart\s*0*(\d+)\b/i);
  const yearMatch = decoded.match(/\((19\d{2}|20\d{2})\)/);
  const base = decoded
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ')
    .replace(/\b(?:s|season)\s*0*\d+\b/gi, ' ')
    .replace(/\b(?:ep|episode)\s*0*\d+(?:\s*[-–]\s*0*\d+)?\b/gi, ' ')
    .replace(/\bpart\s*0*\d+\b/gi, ' ')
    .replace(
      /\b(?:full\s*hd|hd|web-?dl|hdtc|hdrip|bluray|blu-ray|hevc|x264|x265|org|hindi|bengali|bangla|tamil|telugu|malayalam|kannada|punjabi|english|korean|japanese|chinese|dubbed|dub|hq|clean\s*audio|dual\s*audio|e-?sub|with\s*bangla\s*subtitle|subtitle|added|completed|complete|alert|the\s*best\s*quality|best\s*quality\s*print|best\s*quality|print|uncut|unrated|aka)\b/gi,
      ' '
    )
    .replace(/18\+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  const parts = [base];
  if (seasonMatch) parts.push(`s${Number(seasonMatch[1])}`);
  if (partMatch) parts.push(`p${Number(partMatch[1])}`);
  if (yearMatch && !seasonMatch) parts.push(yearMatch[1]);
  return parts.filter(Boolean).join('|') || exactTitleKey(rawTitle);
}

export function isAdultCategoryPath(path: string | undefined | null): boolean {
  const clean = (path || '').trim().toLowerCase();
  return (
    clean === '/midnight' ||
    clean === '/adult18plus' ||
    clean === '/adult' ||
    clean === '/18+' ||
    clean === '/hot' ||
    clean === '/genre/adult' ||
    clean === '/genre/erotic' ||
    clean === '/genre/hot'
  );
}

export function categoryLabel(path: string): string {
  const clean = (path || '').trim().toLowerCase();
  if (isAdultCategoryPath(clean)) return 'Private Zone (18+)';
  const explore = exploreCategories.find((c) => c.categoryPath.toLowerCase() === clean);
  if (explore) return explore.title;
  const quick = quickNavTabs.find(([, key]) => key.toLowerCase() === clean);
  if (quick) return quick[0];

  switch (clean) {
    case '/all':
    case '/':
    case '':
      return 'All Releases';
    case '/archive':
      return 'Source Archive';
    case '/mlbd':
    case '/mlbd/':
      return 'MovieStream BD Live';
    case '/ongoing':
      return 'Ongoing Series';
    case '/new':
      return 'Recently Added';
    case '/updates-24h':
      return 'Last 24h Updates';
    case '/top-rated':
      return 'IMDb Top Rated';
    case '/top10':
      return 'Top 10 This Week';
    case '/popular':
      return 'Most Popular';
    case '/recently-updated':
      return 'Recently Updated';
    case '/mostwatch/7d':
      return 'Trending Now';
    case '/indian-series':
      return 'Indian Web Series';
    case '/bengali-series':
      return 'Bengali Series';
    case '/language/tamil':
      return 'Tamil Movies';
    case '/language/telugu':
      return 'Telugu Movies';
    case '/language/malayalam':
      return 'Malayalam Movies';
    case '/language/kannada':
      return 'Kannada Movies';
    case '/language/punjabi':
      return 'Punjabi Movies';
    case '/language/turkish':
      return 'Turkish Drama';
    default: {
      const seg = path.split('/').filter(Boolean).pop()?.replace(/-/g, ' ') || '';
      return seg ? seg.charAt(0).toUpperCase() + seg.slice(1) : 'Catalog';
    }
  }
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}
