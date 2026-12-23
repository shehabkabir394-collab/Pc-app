import type {
  AppUpdateInfo,
  CatalogPageData,
  CommentItem,
  FilterOptionsData,
  HomeFeedData,
  HomeSection,
  HotSearchData,
  MediaItem,
  NotificationItem,
  ReelItem,
  SportsChannel,
  SportsLeagueOption,
  SportsMatch,
  StreamData,
  StreamSource,
  SubtitleTrack,
  TitleDetail,
} from '../types/media';
import { getDownloadStreamUrl, isGatewaySource } from '../types/media';
import {
  APP_BUILD_NUMBER,
  GITHUB_APK_REPOS,
  canonicalTitleKey,
  decodeHtmlText,
  deprioritizeNollywood,
  exactTitleKey,
  filterItems,
  getApiOrigin,
  getNativeCapacitorAppInfo,
  getNativeCapacitorHttp,
  isAdultCategoryPath,
  isAdultSectionTitle,
  isKidsContent,
  isNativeBundledApp,
  isNollywoodItem,
  isNollywoodSection,
  resolveApiUrl,
  resolveEndpointUrl,
  unwrapDirectMp4CdnUrl,
} from './contentRules';
const loadArchiveMod = () => import('./bundledArchive');
const loadFallbackMod = () => import('./localFallback');

function hasConfiguredApiOrigin(): boolean {
  const env = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  return typeof env?.VITE_API_BASE === 'string' && env.VITE_API_BASE.trim().length > 0;
}

function str(obj: Record<string, any> | undefined, key: string): string {
  if (!obj) return '';
  const v = obj[key];
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function num(obj: Record<string, any> | undefined, key: string): number {
  if (!obj) return 0;
  const v = obj[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function arr(obj: Record<string, any> | undefined, key: string): any[] {
  if (!obj) return [];
  return Array.isArray(obj[key]) ? obj[key] : [];
}

function extractImage(obj: Record<string, any>, keys: string[]): string {
  for (const k of keys) {
    const el = obj[k];
    if (!el) continue;
    if (typeof el === 'string' && el.trim()) return el.trim();
    if (typeof el === 'object' && !Array.isArray(el)) {
      const u = str(el, 'url') || str(el, 'src') || str(el, 'imageUrl');
      if (u) return u;
    }
    if (Array.isArray(el) && el[0] && typeof el[0] === 'object') {
      const u = str(el[0], 'url');
      if (u) return u;
    }
  }
  return '';
}

function decodeHtmlEntities(input: string): string {
  return decodeHtmlText(input);
}

function normalizeTitleKey(rawTitle: string): string {
  return canonicalTitleKey(rawTitle);
}

function parseMediaItem(raw: any): MediaItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = decodeHtmlEntities(str(raw, 'title') || str(raw, 'name')).trim();
  if (!title) return null;
  const poster = resolveApiUrl(
    extractImage(raw, [
      'poster',
      'posterUrl',
      'poster_url',
      'previewImage',
      'bannerImage',
      'cover',
      'image',
      'thumbnail',
      'rawPoster',
    ])
  );
  const type = decodeHtmlEntities(str(raw, 'type') || str(raw, 'mediaType') || 'movie');
  return {
    id: str(raw, 'id') || str(raw, 'subjectId') || title,
    subjectId: str(raw, 'subjectId'),
    path: str(raw, 'path') || str(raw, 'detailPath'),
    title,
    type,
    mediaType: decodeHtmlEntities(str(raw, 'mediaType')),
    typeBadge: decodeHtmlEntities(str(raw, 'typeBadge')),
    quality: decodeHtmlEntities(str(raw, 'quality')) || 'HD',
    language: decodeHtmlEntities(str(raw, 'language')),
    audioLanguage: decodeHtmlEntities(str(raw, 'audioLanguage')),
    country: decodeHtmlEntities(str(raw, 'country') || str(raw, 'countryName')),
    year: str(raw, 'year'),
    releaseDate: str(raw, 'releaseDate'),
    uploadedAtMs: num(raw, 'uploadedAtMs'),
    genre: decodeHtmlEntities(str(raw, 'genre')),
    platform: decodeHtmlEntities(str(raw, 'platform')),
    views: num(raw, 'views'),
    rating: str(raw, 'rating'),
    status: decodeHtmlEntities(str(raw, 'status')),
    totalEpisodes: Math.floor(num(raw, 'totalEpisodes')),
    storyline: decodeHtmlEntities(str(raw, 'storyline') || str(raw, 'description')),
    description: decodeHtmlEntities(str(raw, 'description')),
    poster,
    rawPoster: resolveApiUrl(str(raw, 'rawPoster')),
    previewImage: resolveApiUrl(str(raw, 'previewImage')),
    bannerImage: resolveApiUrl(str(raw, 'bannerImage')),
    isAnime: Boolean(raw.isAnime),
    isAdult: Boolean(raw.isAdult),
    isHindiDubbed: Boolean(raw._hindiCatalog || raw.isHindiDubbed),
    isUpcoming: Boolean(raw.isUpcoming),
    hasResource: raw.hasResource !== false,
    paletteColors: Array.isArray(raw.paletteColors) ? raw.paletteColors.map(String) : [],
    episodePill: decodeHtmlEntities(str(raw, 'episodePill')),
  };
}

function parseStreamSource(raw: any): StreamSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const url = resolveApiUrl(
    str(raw, 'url') ||
      str(raw, 'downloadUrl') ||
      str(raw, 'download_url') ||
      str(raw, 'link') ||
      str(raw, 'fileUrl') ||
      str(raw, 'file_url') ||
      str(raw, 'streamUrl') ||
      str(raw, 'src')
  );
  const proxyUrl = resolveApiUrl(str(raw, 'proxyUrl') || str(raw, 'proxy_url'));
  const explicitDirect = resolveApiUrl(str(raw, 'directUrl') || str(raw, 'direct_url'));
  const unwrappedFsl = unwrapDirectMp4CdnUrl(proxyUrl || url);
  const directUrl = explicitDirect || unwrappedFsl || '';
  const downloadUrl = resolveApiUrl(str(raw, 'downloadUrl') || str(raw, 'download_url'));
  if (!url && !proxyUrl && !directUrl && !downloadUrl) return null;
  return {
    url: url || downloadUrl || proxyUrl || directUrl,
    proxyUrl,
    directUrl: directUrl || undefined,
    downloadUrl: downloadUrl || undefined,
    label: str(raw, 'label') || str(raw, 'name') || undefined,
    sizeText: str(raw, 'sizeText') || str(raw, 'size_text') || str(raw, 'fileSizeText') || undefined,
    quality:
      str(raw, 'quality') ||
      str(raw, 'res') ||
      str(raw, 'resolution') ||
      str(raw, 'resolutions') ||
      'HD',
    provider:
      str(raw, 'provider') ||
      str(raw, 'server') ||
      str(raw, 'serverName') ||
      str(raw, 'label') ||
      str(raw, 'name') ||
      'Direct Server',
    type: str(raw, 'type') || 'video/mp4',
    format: str(raw, 'format'),
    mime: str(raw, 'mime') || str(raw, 'mimeType'),
    audioLanguage:
      str(raw, 'audioLanguage') ||
      str(raw, 'audio_language') ||
      str(raw, 'dubLanguage') ||
      str(raw, 'language'),
    sizeBytes: num(raw, 'size') || num(raw, 'sizeBytes') || num(raw, 'fileSize'),
    isTrailer: Boolean(raw.isTrailer),
    serverOk: typeof raw.serverOk === 'boolean' ? raw.serverOk : undefined,
    serverLatencyMs: num(raw, 'serverLatencyMs') || undefined,
    serverBps: num(raw, 'serverBps') || undefined,
    autoFast: typeof raw.autoFast === 'boolean' ? raw.autoFast : undefined,
    directAttachment: typeof raw.directAttachment === 'boolean' ? raw.directAttachment : undefined,
    directCors: typeof raw.directCors === 'boolean' ? raw.directCors : Boolean(unwrappedFsl),
  };
}

function isPlayableMediaUrl(rawUrl: string): boolean {
  const u = (rawUrl || '').trim().toLowerCase();
  if (!u || /\/api\/go(?:\?|$)/i.test(u)) return false;
  return (
    /\.(mp4|m3u8|mkv|webm)(\?|#|$)/i.test(u) ||
    u.includes('mlbd-stream') ||
    u.includes('mlbd-hls') ||
    u.includes('workers.dev') ||
    u.includes('fsl-cdn')
  );
}

function scoreStreamSource(src: StreamSource): number {
  let score = 0;
  if (src.serverOk === false) score -= 1000;
  if (src.serverOk === true) score += 200;
  if (src.autoFast) score += 80;
  const u = (src.proxyUrl || src.url || '').toLowerCase();
  const isHls =
    u.includes('.m3u8') ||
    u.includes('mlbd-hls') ||
    String(src.format || '').toLowerCase() === 'hls' ||
    String(src.mime || '').toLowerCase().includes('mpegurl');
  // Adaptive HLS starts faster and eliminates single-file 2GB MP4 buffering on Web and Mobile
  if (isHls && src.serverOk !== false) score += 140;
  else if (isHls) score += 25;
  if (src.directCors && src.serverOk !== false) score += 40;
  const qMatch = (src.quality || '').match(/(\d{3,4})/);
  const qVal = qMatch ? Number(qMatch[1]) : 720;
  const sizeMb = src.sizeBytes ? src.sizeBytes / (1024 * 1024) : 0;
  const conn =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as { connection?: { downlink?: number; saveData?: boolean } }).connection
      : undefined;
  const slowNet = Boolean(conn?.saveData) || (typeof conn?.downlink === 'number' && conn.downlink < 6);

  // 720p is the fast zero-buffering sweet spot; compact 1080p (<=950MB) is also fast; giant >1.3GB MP4s yield to 720p/480p by default
  if (qVal === 720) {
    score += 45;
  } else if (qVal === 1080) {
    if (sizeMb > 1300) score += slowNet ? 0 : 12;
    else if (sizeMb > 0 && sizeMb <= 950) score += 40;
    else score += 22;
  } else if (qVal === 480) {
    score += slowNet ? 38 : 28;
  } else if (qVal === 360) {
    score += 10;
  } else if (qVal >= 1440) {
    score += sizeMb > 1500 ? -5 : 15;
  }
  return score;
}

/**
 * Inside the native Android APK, `moviestreambd.fun/api/mlbd-stream.mp4` intermittently
 * omits `Content-Range` (returning 200 OK instead of 206 Partial Content), causing `<video>`
 * seeks/playback on large files to stall. Promoting verified `fsl-cdn` worker URLs to the
 * primary slot—while retaining the proxy MP4 as a backup server—fixes seeking & playback.
 */
function expandPlayableSourcesForRuntime(sources: StreamSource[]): StreamSource[] {
  const native = isNativeBundledApp();
  const primaryList: StreamSource[] = [];
  const backupList: StreamSource[] = [];
  const seenUrls = new Set<string>();

  for (const src of sources) {
    const unwrapped = native ? unwrapDirectMp4CdnUrl(src.proxyUrl || src.url) : '';
    if (native && unwrapped && unwrapped !== src.proxyUrl && unwrapped !== src.url) {
      if (!seenUrls.has(unwrapped)) {
        seenUrls.add(unwrapped);
        primaryList.push({
          ...src,
          url: unwrapped,
          proxyUrl: unwrapped,
          directUrl: unwrapped,
          directCors: true,
        });
      }
      const proxyFallback = (src.proxyUrl || src.url || '').trim();
      if (proxyFallback && !seenUrls.has(proxyFallback)) {
        seenUrls.add(proxyFallback);
        backupList.push({
          ...src,
          provider: `${src.provider} (Mirror)`,
          url: proxyFallback,
          proxyUrl: proxyFallback,
        });
      }
    } else {
      const key = `${(src.proxyUrl || src.url || '').trim()}::${src.quality}`;
      if (key && !seenUrls.has(key)) {
        seenUrls.add(key);
        primaryList.push(src);
      }
    }
  }

  const sortedPrimary = [...primaryList].sort((a, b) => scoreStreamSource(b) - scoreStreamSource(a));
  const sortedBackup = [...backupList].sort((a, b) => scoreStreamSource(b) - scoreStreamSource(a));
  return [...sortedPrimary, ...sortedBackup];
}

function parseReelItem(raw: any): ReelItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = str(raw, 'title');
  if (!title) return null;
  const playUrl = resolveApiUrl(str(raw, 'playUrl') || str(raw, 'videoUrl') || str(raw, 'directVideoUrl'));
  return {
    id: str(raw, 'id') || title,
    subjectId: str(raw, 'subjectId'),
    path: str(raw, 'path'),
    title,
    reelType: str(raw, 'reelType') || 'trailer',
    playUrl,
    poster: resolveApiUrl(extractImage(raw, ['poster', 'previewImage', 'cover'])),
    durationSec: Math.floor(num(raw, 'durationSec')),
    year: str(raw, 'year'),
    rating: str(raw, 'rating'),
    genre: str(raw, 'genre'),
    season: Math.floor(num(raw, 'season')),
    episode: Math.floor(num(raw, 'episode')) || 1,
    description: str(raw, 'description'),
  };
}

function normalizeSportsStreamCandidate(rawUrl: string): { url: string; isHls: boolean; isEmbed: boolean } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { url: '', isHls: false, isEmbed: false };

  let candidate = trimmed;
  try {
    const u = new URL(trimmed);
    const inner = u.searchParams.get('url');
    if (inner && /^https?:\/\//i.test(inner) && inner.toLowerCase().includes('.m3u8')) {
      candidate = inner;
    }
  } catch {
    // ignore malformed URL
  }

  if (/^https?:\/\/[^/]*aisports\.(?:mobi|cc)\/.*\.m3u8/i.test(candidate)) {
    if (isNativeBundledApp() && !hasConfiguredApiOrigin()) {
      return { url: candidate, isHls: true, isEmbed: false };
    }
    return {
      url: resolveApiUrl(`/api/sports-hls/playlist.m3u8?u=${encodeURIComponent(candidate)}`),
      isHls: true,
      isEmbed: false,
    };
  }

  const resolved = resolveApiUrl(candidate);
  const lower = resolved.toLowerCase();
  const pathOnly = lower.split(/[?#]/)[0];
  const isHls =
    pathOnly.endsWith('.m3u8') ||
    lower.includes('sports-hls') ||
    pathOnly.endsWith('/hls') ||
    lower.includes('/hls?');
  const isEmbed = !isHls && (/\/play\/|\.html?$/i.test(pathOnly) || /sportsteam/i.test(lower));
  return { url: resolved, isHls, isEmbed };
}

function parseSportsMatch(raw: any): SportsMatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const t1 = raw.team1 && typeof raw.team1 === 'object' ? raw.team1 : undefined;
  const t2 = raw.team2 && typeof raw.team2 === 'object' ? raw.team2 : undefined;
  const team1Name = str(t1, 'name') || str(raw, 'team1Name');
  const team2Name = str(t2, 'name') || str(raw, 'team2Name');
  const name = str(raw, 'name') || str(raw, 'title') || (team1Name && team2Name ? `${team1Name} vs ${team2Name}` : 'Live Match');
  const directNorm = normalizeSportsStreamCandidate(str(raw, 'playPath') || str(raw, 'streamUrl') || str(raw, 'url'));

  let channels: SportsChannel[] = arr(raw, 'channels')
    .map((ch): SportsChannel | null => {
      if (!ch || typeof ch !== 'object') return null;
      const norm = normalizeSportsStreamCandidate(str(ch, 'url') || str(ch, 'playPath') || str(ch, 'streamUrl'));
      if (!norm.url) return null;
      const isHls = Boolean(ch.isHls) || norm.isHls;
      const isEmbed = Boolean(ch.isEmbed) || (!isHls && norm.isEmbed);
      return {
        name: str(ch, 'name') || 'Live Feed',
        url: norm.url,
        quality: str(ch, 'quality') || 'LIVE',
        isHls,
        isEmbed,
      };
    })
    .filter((c): c is SportsChannel => c !== null);

  if (channels.length === 0 && directNorm.url) {
    channels = [
      {
        name: 'Main Stream',
        url: directNorm.url,
        quality: str(raw, 'quality') || 'LIVE',
        isHls: directNorm.isHls,
        isEmbed: directNorm.isEmbed,
      },
    ];
  }

  return {
    id: str(raw, 'id') || name,
    name,
    team1Name,
    team2Name,
    team1Score: str(t1, 'score') || str(raw, 'team1Score'),
    team2Score: str(t2, 'score') || str(raw, 'team2Score'),
    team1Avatar: resolveApiUrl(
      str(t1, 'avatar') ||
        str(t1, 'flag') ||
        str(t1, 'logo') ||
        str(raw, 'team1Avatar') ||
        str(raw, 'team1Flag') ||
        str(raw, 'team1Logo')
    ),
    team2Avatar: resolveApiUrl(
      str(t2, 'avatar') ||
        str(t2, 'flag') ||
        str(t2, 'logo') ||
        str(raw, 'team2Avatar') ||
        str(raw, 'team2Flag') ||
        str(raw, 'team2Logo')
    ),
    category: str(raw, 'category'),
    leagueId: str(raw, 'leagueId'),
    leagueName: str(raw, 'leagueName') || str(raw, 'league'),
    league: str(raw, 'league') || str(raw, 'leagueName'),
    startTime: num(raw, 'startTime'),
    timeDesc: str(raw, 'timeDesc'),
    quality: str(raw, 'quality') || 'LIVE',
    live: Boolean(raw.live) || str(raw, 'status') === 'MatchIng',
    status: str(raw, 'status'),
    logo: resolveApiUrl(extractImage(raw, ['logo', 'logoUrl', 'poster', 'image'])),
    streamUrl: channels[0]?.url || directNorm.url,
    channels,
  };
}

function parseCatalogPayload(root: Record<string, any>, requestedPage: number): CatalogPageData | null {
  if (root.ok === false) return null;
  const rawItems =
    arr(root, 'items').length > 0
      ? arr(root, 'items')
      : arr(root, 'results').length > 0
        ? arr(root, 'results')
        : arr(root.data, 'items');
  const items = rawItems.map(parseMediaItem).filter((i): i is MediaItem => i !== null);
  const totalPages = Math.max(1, Math.floor(num(root, 'totalPages') || num(root, 'maxPage') || 1));
  const rawTotalCount = Math.floor(num(root, 'totalCount') || num(root, 'totalItems'));
  const totalCount =
    rawTotalCount > items.length
      ? rawTotalCount
      : totalPages > 1 && items.length > 0
        ? items.length * totalPages
        : rawTotalCount || items.length;
  const hasMore = typeof root.hasMore === 'boolean' ? root.hasMore : requestedPage < totalPages;
  return {
    items,
    page: Math.floor(num(root, 'page')) || requestedPage,
    totalPages,
    totalCount,
    hasMore,
    isFromFallback: false,
  };
}

interface MemCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const memJsonCache = new Map<string, MemCacheEntry<Record<string, any>>>();
const inflightJson = new Map<string, Promise<Record<string, any> | null>>();
const detailCache = new Map<string, MemCacheEntry<TitleDetail>>();
const streamCache = new Map<string, MemCacheEntry<StreamData>>();
const homeFeedCache = new Map<string, MemCacheEntry<HomeFeedData>>();
const catalogPageCache = new Map<string, MemCacheEntry<CatalogPageData>>();

const HOME_LS_KEY = 'cv_home_cache_v16';
const DETAIL_SS_KEY = 'cv_watch_detail_v5';

function isMlbdItemPath(rawPath: string): boolean {
  const clean = (rawPath || '').trim();
  const low = clean.toLowerCase();
  return (
    low === '/mlbd' ||
    low.startsWith('/mlbd/') ||
    /^\/(?:movie|series|drama|anime|web-series)\/mKs_/i.test(clean)
  );
}

function toMlbdItemPath(rawPath: string): string {
  const clean = (rawPath || '').trim();
  if (!clean) return '/mlbd';
  if (clean.toLowerCase() === '/mlbd' || clean.toLowerCase().startsWith('/mlbd/')) return clean;
  return `/mlbd${clean.startsWith('/') ? clean : `/${clean}`}`;
}

function stripMlbdItemPath(rawPath: string): string {
  const clean = (rawPath || '').trim();
  const low = clean.toLowerCase();
  if (low === '/mlbd') return '/';
  if (low.startsWith('/mlbd/')) {
    const stripped = clean.slice('/mlbd'.length);
    return stripped.startsWith('/') ? stripped : `/${stripped}`;
  }
  return clean || '/';
}

function parseMlbdViews(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  const s = String(raw || '').trim().toUpperCase().replace(/,/g, '');
  const m = s.match(/^([\d.]+)\s*([KMB])?$/);
  if (!m) return parseInt(s, 10) || 0;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return 0;
  const mult = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(n * mult);
}

function parseMlbdList(root: any): MediaItem[] {
  if (!root || root.ok === false) return [];
  return arr(root, 'items')
    .map(parseMlbdCardItem)
    .filter((i): i is MediaItem => i !== null);
}

function interleaveMedia(primary: MediaItem[], extra: MediaItem[], limit = 24): MediaItem[] {
  if (extra.length === 0) return primary.slice(0, limit);
  if (primary.length === 0) return extra.slice(0, limit);
  const out: MediaItem[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: MediaItem) => {
    const key = normalizeTitleKey(item.title) || item.path.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };
  let i = 0;
  let j = 0;
  while (out.length < limit && (i < primary.length || j < extra.length)) {
    if (i < primary.length) pushUnique(primary[i++]);
    if (out.length < limit && j < extra.length) pushUnique(extra[j++]);
    if (out.length < limit && i < primary.length) pushUnique(primary[i++]);
  }
  return out;
}

function mlbdFreshnessScore(item: MediaItem): number {
  const txt = `${item.description || ''} ${item.status || ''}`.toLowerCase();
  const minM = txt.match(/(\d+)\s*min/);
  if (minM) return 10000 - Math.min(999, Number(minM[1]) || 0);
  const hrM = txt.match(/(\d+)\s*hour/);
  if (hrM) return 9000 - Math.min(999, Number(hrM[1]) || 0);
  const dayM = txt.match(/(\d+)\s*day/);
  if (dayM) return 8000 - Math.min(999, Number(dayM[1]) || 0) * 10;
  return 5000;
}

function parseMlbdCardItem(raw: any): MediaItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = decodeHtmlEntities(str(raw, 'title')).trim();
  const rawPath = str(raw, 'path');
  if (!title || !rawPath) return null;
  const badgeRaw = str(raw, 'typeBadge').toUpperCase();
  const type =
    badgeRaw === 'ANIME'
      ? 'anime'
      : badgeRaw === 'SERIES' || badgeRaw === 'DRAMA'
        ? 'series'
        : 'movie';
  const typeBadge =
    badgeRaw === 'ANIME'
      ? 'Anime'
      : badgeRaw === 'DRAMA'
        ? 'Drama'
        : badgeRaw === 'SERIES'
          ? 'Series'
          : 'Movie';
  const poster = resolveApiUrl(str(raw, 'poster'));
  const yearMatch = title.match(/\((19\d{2}|20\d{2})\)/);
  const language = decodeHtmlEntities(str(raw, 'language')) || 'Multi Audio';
  return {
    id: `mlbd_${str(raw, 'id') || rawPath.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    subjectId: '',
    path: toMlbdItemPath(rawPath),
    title,
    type,
    mediaType: type,
    typeBadge,
    quality: decodeHtmlEntities(str(raw, 'quality')) || 'WEB-DL',
    language,
    audioLanguage: language,
    country: /bangla|bengali/i.test(language) ? 'Bangladesh' : '',
    year: yearMatch ? yearMatch[1] : '',
    releaseDate: '',
    uploadedAtMs: 0,
    genre: typeBadge,
    platform: 'MovieStream BD',
    views: parseMlbdViews(raw.views),
    rating: '',
    status: str(raw, 'episodePill') || '',
    totalEpisodes: 0,
    storyline: '',
    description: decodeHtmlEntities(str(raw, 'timeAgo')),
    poster,
    rawPoster: poster,
    previewImage: poster,
    bannerImage: poster,
    isAnime: type === 'anime',
    isAdult: Boolean(raw.isAdult),
    isHindiDubbed: /hindi/i.test(`${title} ${language}`),
    isUpcoming: false,
    hasResource: true,
    paletteColors: ['#B91C1C', '#18181B'],
    episodePill: decodeHtmlEntities(str(raw, 'episodePill')),
  };
}

function buildMlbdDetailPayload(
  rawDetail: Record<string, any>,
  itemPath: string
): { detail: TitleDetail; streamsByEp: Map<string, StreamData> } {
  const title = decodeHtmlEntities(str(rawDetail, 'title')) || 'Movie Title';
  const poster = resolveApiUrl(str(rawDetail, 'poster'));
  const language = decodeHtmlEntities(str(rawDetail, 'language')) || 'Multi Audio';
  const yearMatch = (str(rawDetail, 'releaseDate') || title).match(/(19\d{2}|20\d{2})/);
  const streamsByEp = new Map<string, StreamData>();

  const taggedDownloads = arr(rawDetail, 'downloadButtons')
    .map((btn): {
      source: StreamSource;
      episode: number | null;
      season: number | null;
      isBatch: boolean;
    } | null => {
      if (!btn || typeof btn !== 'object') return null;
      const url = resolveApiUrl(str(btn, 'url'));
      if (!url) return null;
      const rawLabel = decodeHtmlEntities(str(btn, 'label')) || 'Direct Download';
      const label = rawLabel
        .replace(/movielink\s*bd(?:\.[a-z]{2,10})?/gi, 'MovieStream BD')
        .trim();
      const isDirectMlbd = url.includes('/api/mlbd/go');
      const rawEp = btn.episode;
      const rawSe = btn.season;
      const episode =
        rawEp !== null && rawEp !== undefined && Number.isFinite(Number(rawEp))
          ? Math.floor(Number(rawEp))
          : null;
      const season =
        rawSe !== null && rawSe !== undefined && Number.isFinite(Number(rawSe))
          ? Math.floor(Number(rawSe))
          : null;
      return {
        source: {
          url,
          proxyUrl: url,
          downloadUrl: url,
          label,
          sizeText: str(btn, 'size') || undefined,
          quality: str(btn, 'quality') || 'HD',
          provider: isDirectMlbd ? 'MovieStream BD Fast Server' : label,
          type: isDirectMlbd ? 'video/mp4' : 'gateway',
          format: isDirectMlbd ? 'mp4' : 'download',
          mime: isDirectMlbd ? 'video/mp4' : '',
          audioLanguage: language,
          sizeBytes: 0,
          isTrailer: false,
          autoFast: isDirectMlbd,
          directAttachment: isDirectMlbd,
        },
        episode,
        season,
        isBatch: Boolean(btn.isBatch),
      };
    })
    .filter((d): d is NonNullable<typeof d> => d !== null);

  const gatewayDownloads: StreamSource[] = taggedDownloads.map((d) => d.source);
  const rawEpisodes = arr(rawDetail, 'episodes').filter(
    (ep): ep is Record<string, any> => Boolean(ep && typeof ep === 'object')
  );
  const hasEpisodeScopedButtons =
    rawEpisodes.length > 1 &&
    taggedDownloads.some((d) => d.episode !== null && !d.isBatch);

  const episodes = rawEpisodes
    .map((ep, idx) => {
      const epNum = Math.floor(num(ep, 'number') || idx + 1);
      const seNum = Math.floor(num(ep, 'season') || 0);
      const epSources: StreamSource[] = arr(ep, 'sources')
        .map((s): StreamSource | null => {
          if (!s || typeof s !== 'object') return null;
          const url = resolveApiUrl(str(s, 'url'));
          if (!url) return null;
          const isHls = str(s, 'type').toLowerCase() === 'hls' || url.toLowerCase().includes('mlbd-hls');
          const dlRaw = resolveApiUrl(str(s, 'downloadUrl'));
          const directDl = dlRaw && !dlRaw.includes('/api/mlbd/go') ? dlRaw : undefined;
          const qLabel = str(s, 'qualityLabel') || `${Math.floor(num(s, 'quality') || 720)}p`;
          const audioLangs = Array.isArray(s.audioLanguages)
            ? s.audioLanguages.map((x: unknown) => String(x)).filter(Boolean)
            : [];
          const audioLabel = audioLangs.length > 0 ? audioLangs.join(' · ') : str(s, 'audio') || language;
          return {
            url,
            proxyUrl: url,
            downloadUrl: directDl,
            label: qLabel,
            quality: qLabel,
            provider: `MovieStream BD · ${qLabel}`,
            type: isHls ? 'application/x-mpegURL' : 'video/mp4',
            format: isHls ? 'hls' : 'mp4',
            mime: isHls ? 'application/x-mpegURL' : 'video/mp4',
            audioLanguage: decodeHtmlEntities(audioLabel),
            sizeBytes: 0,
            isTrailer: false,
            serverOk: true,
          };
        })
        .filter((s): s is StreamSource => s !== null);

      const matchedGatewayDownloads = hasEpisodeScopedButtons
        ? taggedDownloads
            .filter(
              (d) =>
                !d.isBatch &&
                d.episode === epNum &&
                (d.season === null || seNum === 0 || d.season === seNum)
            )
            .map((d) => d.source)
        : gatewayDownloads;

      const seenDl = new Set<string>();
      const epDownloads: StreamSource[] = [
        ...matchedGatewayDownloads,
        ...epSources
          .filter((s) => Boolean(s.downloadUrl) && s.format !== 'hls')
          .map((s) => ({
            ...s,
            url: s.downloadUrl || s.url,
            proxyUrl: s.downloadUrl || s.proxyUrl,
            provider: `${s.label || s.quality} Direct MP4`,
            directAttachment: true,
          })),
      ].filter((item) => {
        const key = `${item.url}|${(item.quality || '').toLowerCase()}|${(item.sizeText || '').toLowerCase()}`;
        if (seenDl.has(key)) return false;
        seenDl.add(key);
        return true;
      });

      const streamData: StreamData = {
        sources: expandPlayableSourcesForRuntime(epSources),
        downloads: epDownloads,
        subtitles: [],
      };
      streamsByEp.set(`${seNum}::${epNum}`, streamData);
      if (idx === 0) {
        streamsByEp.set('0::0', streamData);
        streamsByEp.set('0::1', streamData);
      }

      return {
        label: decodeHtmlEntities(str(ep, 'label')) || `Episode ${epNum}`,
        number: epNum,
        seasonNumber: seNum,
        episodeNumber: epNum,
        thumbnail: poster,
        kind: str(ep, 'kind') || (seNum > 0 ? 'episode' : 'movie'),
        sources: streamData.sources,
        downloadButtons: epDownloads,
      };
    });

  const staff = arr(rawDetail, 'cast')
    .map((m) => {
      if (!m || typeof m !== 'object') return null;
      const name = decodeHtmlEntities(str(m, 'name'));
      if (!name) return null;
      return {
        staffId: name,
        name,
        role: decodeHtmlEntities(str(m, 'role')),
        avatar: resolveApiUrl(str(m, 'photo')),
      };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  const seenPackKeys = new Set<string>();
  const packDownloads: StreamSource[] = taggedDownloads
    .filter((d) => d.isBatch || (hasEpisodeScopedButtons && d.episode === null))
    .map((d) => d.source)
    .filter((item) => {
      const k = `${item.url}|${(item.quality || '').toLowerCase()}|${(item.sizeText || '').toLowerCase()}`;
      if (seenPackKeys.has(k)) return false;
      seenPackKeys.add(k);
      return true;
    });

  const isSeries = str(rawDetail, 'typeBadge').toUpperCase() === 'SERIES' || episodes.length > 1;
  const detail: TitleDetail = {
    id: `mlbd_${itemPath.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    subjectId: '',
    path: itemPath,
    title,
    type: isSeries ? 'series' : 'movie',
    typeBadge: isSeries ? 'Series' : 'Movie',
    quality: decodeHtmlEntities(str(rawDetail, 'quality')) || 'WEB-DL',
    language,
    audioLanguage: language,
    country: /bangla|bengali/i.test(language) ? 'Bangladesh' : '',
    year: yearMatch ? yearMatch[1] : '',
    releaseDate: decodeHtmlEntities(str(rawDetail, 'releaseDate')),
    genre: decodeHtmlEntities(str(rawDetail, 'genre')) || 'Cinema',
    platform: 'MovieStream BD',
    rating: '',
    storyline: decodeHtmlEntities(str(rawDetail, 'storyline')),
    poster,
    rawPoster: poster,
    previewImage: poster,
    episodes,
    ...(packDownloads.length > 0 ? { packDownloads } : {}),
    dubs: [],
    staff,
    isUpcoming: false,
    hasResource: episodes.length > 0 || gatewayDownloads.length > 0,
    paletteColors: ['#B91C1C', '#18181B'],
  };

  return { detail, streamsByEp };
}

function readHomeStorage(key: string): HomeFeedData | null {
  try {
    const raw = localStorage.getItem(HOME_LS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw);
    const entry = map?.[key];
    if (entry && entry.ts && Date.now() - entry.ts < 5 * 60_000 && entry.data) {
      return entry.data as HomeFeedData;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeHomeStorage(key: string, data: HomeFeedData): void {
  try {
    const raw = localStorage.getItem(HOME_LS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[key] = { ts: Date.now(), data };
    localStorage.setItem(HOME_LS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function readDetailSession(pathKey: string): TitleDetail | null {
  try {
    const raw = sessionStorage.getItem(DETAIL_SS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw);
    const hit = map?.[pathKey];
    if (hit && hit.ts && Date.now() - hit.ts < 5 * 60_000 && hit.detail) {
      return hit.detail as TitleDetail;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeDetailSession(pathKey: string, detail: TitleDetail): void {
  try {
    const raw = sessionStorage.getItem(DETAIL_SS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    const keys = Object.keys(map);
    if (keys.length > 24) {
      keys
        .sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0))
        .slice(0, keys.length - 20)
        .forEach((k) => delete map[k]);
    }
    map[pathKey] = { ts: Date.now(), detail };
    sessionStorage.setItem(DETAIL_SS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

// Native CapacitorHttp helper is imported from contentRules.ts

async function getJson(
  pathAndQuery: string,
  ttlMs = 90_000,
  bypassCache = false
): Promise<Record<string, any> | null> {
  const now = Date.now();
  if (!bypassCache && ttlMs > 0) {
    const hit = memJsonCache.get(pathAndQuery);
    if (hit && hit.expiresAt > now) return hit.value;
  }
  const existing = inflightJson.get(pathAndQuery);
  if (existing && !bypassCache) return existing;

  const task = (async () => {
    const cacheAndReturn = (obj: Record<string, any>) => {
      if (ttlMs > 0) {
        if (memJsonCache.size > 200) {
          const oldest = memJsonCache.keys().next().value;
          if (oldest) memJsonCache.delete(oldest);
        }
        memJsonCache.set(pathAndQuery, { value: obj, expiresAt: Date.now() + ttlMs });
      }
      return obj;
    };

    const tryNativeMovieFallback = async (): Promise<Record<string, any> | null> => {
      if (!isNativeBundledApp() || !pathAndQuery.startsWith('/api/movie-api/')) return null;
      try {
        const { handleNativeMovieApiFallback } = await import('./nativeMovieBox');
        return await handleNativeMovieApiFallback(pathAndQuery);
      } catch {
        return null;
      }
    };

    const tryNativeMlbdFallback = async (): Promise<Record<string, any> | null> => {
      if (!isNativeBundledApp() || !pathAndQuery.startsWith('/api/mlbd/')) return null;
      try {
        const { handleNativeMlbdFallback } = await import('./nativeMlbd');
        return await handleNativeMlbdFallback(pathAndQuery);
      } catch {
        return null;
      }
    };

    const tryAnyNativeFallback = async (): Promise<Record<string, any> | null> => {
      if (pathAndQuery.startsWith('/api/mlbd/')) return tryNativeMlbdFallback();
      return tryNativeMovieFallback();
    };

    try {
      const capHttp = getNativeCapacitorHttp();
      const useNativeDirectFirst =
        Boolean(capHttp) &&
        isNativeBundledApp() &&
        !hasConfiguredApiOrigin() &&
        (pathAndQuery.startsWith('/api/movie-api/') || pathAndQuery.startsWith('/api/mlbd/'));

      if (useNativeDirectFirst) {
        const nativeData = await tryAnyNativeFallback();
        if (nativeData && typeof nativeData === 'object') {
          return cacheAndReturn(nativeData);
        }
      }

      const targetUrl = resolveEndpointUrl(pathAndQuery);
      let data: unknown = null;

      if (capHttp && /^https?:\/\//i.test(targetUrl)) {
        const origin = getApiOrigin() || 'https://moviestreambd.fun';
        try {
          const res = await capHttp.request({
            method: 'GET',
            url: targetUrl,
            headers: {
              Accept: 'application/json',
              Referer: `${origin}/`,
            },
            connectTimeout: useNativeDirectFirst ? 5_000 : 12_000,
            readTimeout: useNativeDirectFirst ? 6_000 : 15_000,
          });
          if (res.status >= 200 && res.status < 300) {
            data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
          }
        } catch {
          data = null;
        }
      } else {
        const resp = await fetch(targetUrl, {
          headers: { Accept: 'application/json' },
          cache: bypassCache ? 'no-store' : 'default',
        });
        if (resp.ok) {
          data = await resp.json();
        }
      }

      if (data && typeof data === 'object') {
        const obj = data as Record<string, any>;
        if (obj.ok !== false) {
          return cacheAndReturn(obj);
        }
      }

      if (!useNativeDirectFirst) {
        const nativeFallback = await tryAnyNativeFallback();
        if (nativeFallback && typeof nativeFallback === 'object') {
          return cacheAndReturn(nativeFallback);
        }
      }
      return null;
    } catch {
      const nativeFallback = await tryAnyNativeFallback();
      if (nativeFallback && typeof nativeFallback === 'object') {
        return cacheAndReturn(nativeFallback);
      }
      return null;
    } finally {
      inflightJson.delete(pathAndQuery);
    }
  })();

  inflightJson.set(pathAndQuery, task);
  return task;
}

function dedupeMedia(items: MediaItem[], excludeKeys?: Set<string>): MediaItem[] {
  const seenPaths = new Set<string>();
  const seenExactTitles = new Set<string>();
  const seenCanonicalTitles = new Set<string>();
  return items.filter((item) => {
    const pKey = (item.path || '').trim().toLowerCase();
    const tExact = exactTitleKey(item.title);
    const tCanon = canonicalTitleKey(item.title);
    const idKey = (item.id || '').trim().toLowerCase();
    const primaryKey = pKey || tExact || idKey;
    if (!primaryKey) return false;
    if (
      excludeKeys &&
      (excludeKeys.has(primaryKey) ||
        (pKey && excludeKeys.has(pKey)) ||
        (tExact && excludeKeys.has(tExact)) ||
        (tCanon && excludeKeys.has(tCanon)))
    ) {
      return false;
    }
    if (pKey && seenPaths.has(pKey)) return false;
    if (tExact && seenExactTitles.has(tExact)) return false;
    if (tCanon && seenCanonicalTitles.has(tCanon)) return false;
    if (pKey) seenPaths.add(pKey);
    if (tExact) seenExactTitles.add(tExact);
    if (tCanon) seenCanonicalTitles.add(tCanon);
    return true;
  });
}

function markKeys(items: MediaItem[], target: Set<string>): void {
  for (const item of items) {
    const pKey = (item.path || '').trim().toLowerCase();
    const tExact = exactTitleKey(item.title);
    const tCanon = canonicalTitleKey(item.title);
    if (pKey) target.add(pKey);
    if (tExact) target.add(tExact);
    if (tCanon) target.add(tCanon);
  }
}

export const MovieApiService = {
  peekHomeFeed(lang: string, familySafe: boolean, kidsMode = false): HomeFeedData | null {
    const key = `${lang || 'en'}_${familySafe || kidsMode ? '1' : '0'}_${kidsMode ? 'k' : 'a'}`;
    const mem = homeFeedCache.get(key);
    if (mem && mem.expiresAt > Date.now()) return mem.value;
    const stored = readHomeStorage(key);
    if (stored) {
      homeFeedCache.set(key, { value: stored, expiresAt: Date.now() + 90_000 });
      return stored;
    }
    return null;
  },

  peekCatalog(category: string, page: number, lang: string, familySafe: boolean, kidsMode = false): CatalogPageData | null {
    const key = `${category || '/all'}_${page}_${lang || 'en'}_${familySafe || kidsMode ? '1' : '0'}_${kidsMode ? 'k' : 'a'}`;
    const hit = catalogPageCache.get(key);
    return hit && hit.expiresAt > Date.now() ? hit.value : null;
  },

  peekDetails(path: string): TitleDetail | null {
    if (!path) return null;
    const mem = detailCache.get(path);
    if (mem && mem.expiresAt > Date.now()) return mem.value;
    const ss = readDetailSession(path);
    if (ss) {
      detailCache.set(path, { value: ss, expiresAt: Date.now() + 5 * 60_000 });
      return ss;
    }
    return null;
  },

  peekStreams(path: string, se: number, ep: number): StreamData | null {
    if (!path) return null;
    const key = `${path}::${se}::${ep}`;
    const mem = streamCache.get(key);
    return mem && mem.expiresAt > Date.now() ? mem.value : null;
  },

  prefetchDetails(path: string, title = ''): void {
    if (!path || this.peekDetails(path)) return;
    if (inflightJson.size >= 3) return;
    void this.getDetails(path, title).catch(() => {});
  },

  prefetchStreams(path: string, title = '', se = 0, ep = 0): void {
    if (!path || this.peekStreams(path, se, ep)) return;
    if (inflightJson.size >= 4) return;
    void this.getStreams(path, title, se, ep).catch(() => {});
  },

  async getHomeFeed(lang: string, familySafe: boolean, retryLive = false, kidsMode = false): Promise<HomeFeedData> {
    const effectiveSafe = familySafe || kidsMode;
    const cacheKey = `${lang || 'en'}_${effectiveSafe ? '1' : '0'}_${kidsMode ? 'k' : 'a'}`;
    if (!retryLive) {
      const mem = homeFeedCache.get(cacheKey);
      if (mem && mem.expiresAt > Date.now()) return mem.value;
    }
    const qs = new URLSearchParams();
    if (lang && lang !== 'en') qs.set('lang', lang);
    if (effectiveSafe) qs.set('safe', '1');
    if (retryLive) qs.set('retry', '1');

    const reelsQs = new URLSearchParams({ type: 'all', page: '1', lang: lang || 'en' });
    if (effectiveSafe) reelsQs.set('safe', '1');
    const mlbdCat = (cat: string) =>
      kidsMode
        ? Promise.resolve(null)
        : getJson(`/api/mlbd/catalog?category=${encodeURIComponent(cat)}&page=1`, 90_000, retryLive);
    const [
      root,
      reelsRoot,
      sportsRoot,
      mlbdHomeRoot,
      mlbdBanglaRoot,
      mlbdHindiRoot,
      mlbdBollywoodRoot,
      mlbdSeriesRoot,
      mlbdSouthRoot,
      mlbdAnimeRoot,
      mlbdKoreanRoot,
      mlbdChineseRoot,
      mlbdActionRoot,
      mlbdHorrorRoot,
      mlbdRomanceRoot,
      mlbdComedyRoot,
      animRoot,
      animeRoot,
    ] = await Promise.all([
      getJson(`/api/movie-api/home${qs.toString() ? `?${qs}` : ''}`, 30_000, retryLive),
      kidsMode ? Promise.resolve(null) : getJson(`/api/movie-api/reels?${reelsQs}`, 180_000, retryLive),
      kidsMode ? Promise.resolve(null) : getJson('/api/movie-api/sports', 60_000, retryLive),
      mlbdCat('/'),
      mlbdCat('/language/bangla'),
      mlbdCat('/language/hindi-dubbed'),
      mlbdCat('/category/bollywood'),
      mlbdCat('/category/web-series'),
      mlbdCat('/category/south-indian'),
      mlbdCat('/anime'),
      mlbdCat('/language/korean'),
      mlbdCat('/language/chinese'),
      mlbdCat('/genre/action'),
      mlbdCat('/genre/horror'),
      mlbdCat('/genre/romance'),
      mlbdCat('/genre/comedy'),
      kidsMode
        ? getJson(`/api/movie-api/catalog?category=${encodeURIComponent('/genre/animation')}&page=1&safe=1`, 120_000, retryLive)
        : Promise.resolve(null),
      kidsMode
        ? getJson(`/api/movie-api/catalog?category=${encodeURIComponent('/anime')}&page=1&safe=1`, 120_000, retryLive)
        : Promise.resolve(null),
    ]);
    if (!root || root.ok === false) {
      const { buildArchiveHomeFeed } = await loadArchiveMod();
      const archHome = await buildArchiveHomeFeed(effectiveSafe, undefined, kidsMode);
      if (archHome) {
        homeFeedCache.set(cacheKey, { value: archHome, expiresAt: Date.now() + 90_000 });
        writeHomeStorage(cacheKey, archHome);
        return archHome;
      }
      const { LocalCatalogFallback } = await loadFallbackMod();
      const fb = LocalCatalogFallback.homeFeed();
      return {
        ...fb,
        banners: filterItems(fb.banners, effectiveSafe, '', kidsMode),
        trending: filterItems(fb.trending, effectiveSafe, '', kidsMode),
        upcoming: filterItems(fb.upcoming, effectiveSafe, '', kidsMode),
        updates24h: filterItems(fb.updates24h, effectiveSafe, '', kidsMode),
        latestGrid: filterItems(fb.latestGrid, effectiveSafe, '', kidsMode),
      };
    }

    const payload = root.data && typeof root.data === 'object' ? root.data : root;
    const curatedObj =
      payload.curated && typeof payload.curated === 'object' && !Array.isArray(payload.curated)
        ? (payload.curated as Record<string, any>)
        : null;

    const banners = (arr(payload, 'banners').length
      ? arr(payload, 'banners')
      : arr(payload, 'hero').length
        ? arr(payload, 'hero')
        : arr(payload, 'featured')
    )
      .map(parseMediaItem)
      .filter((i): i is MediaItem => i !== null);

    const updatesRawPool = [
      ...arr(payload, 'updates24h'),
      ...arr(payload, 'latest24h'),
      ...arr(payload, 'mlbdLatest'),
      ...arr(payload, 'latest'),
      ...(curatedObj ? arr(curatedObj, 'recentlyUpdated') : []),
      ...arr(payload, 'recentlyUploaded'),
    ];
    const updates24h = updatesRawPool
      .map(parseMediaItem)
      .filter((i): i is MediaItem => i !== null);

    const trendingRawPool = [
      ...arr(payload, 'trending'),
      ...arr(payload, 'mlbdTrending'),
      ...arr(payload, 'popular'),
      ...arr(payload, 'hot'),
      ...(curatedObj ? arr(curatedObj, 'trending') : []),
      ...arr(payload, 'recentlyUploaded'),
    ];
    const trending = trendingRawPool
      .map(parseMediaItem)
      .filter((i): i is MediaItem => i !== null);

    const upcoming = arr(payload, 'upcoming')
      .map(parseMediaItem)
      .filter((i): i is MediaItem => i !== null);

    const curatedSections: Array<Record<string, any>> = [];
    if (arr(payload, 'mlbdBangla').length > 0) {
      curatedSections.push({
        title: 'Bangla Movies & Series',
        badge: 'BANGLA',
        categoryPath: '/language/bangla',
        items: arr(payload, 'mlbdBangla'),
      });
    }
    if (curatedObj) {
      const curatedSpecs: Array<[string, string, string, string]> = [
        ['bengali', 'Bangla Hits', 'BD', '/language/bangla'],
        ['hindiMovies', 'Hindi Movies', 'BOLLYWOOD', '/bollywood'],
        ['hindiSeries', 'Hindi Web Series', 'HINDI', '/language/hindi-dubbed'],
        ['indiaBangladeshTrending', 'India & BD Trending', 'HOT', '/mostwatch/7d'],
        ['kDramas', 'K-Drama Spotlight', 'K-DRAMA', '/language/korean'],
        ['southIndian', 'South Indian Hits', 'SOUTH', '/southIndian'],
        ['anime', 'Anime Zone', 'ANIME', '/anime'],
        ['imdbTopRated', 'IMDb Top Rated', 'TOP RATED', '/type/movies'],
      ];
      for (const [k, label, badge, catPath] of curatedSpecs) {
        const list = arr(curatedObj, k);
        if (list.length > 0) {
          curatedSections.push({ title: label, badge, categoryPath: catPath, items: list });
        }
      }
    }

    const primarySections = arr(payload, 'sections').length
      ? arr(payload, 'sections')
      : arr(payload, 'mlbdSections').length
        ? arr(payload, 'mlbdSections')
        : arr(payload, 'rows').length
          ? arr(payload, 'rows')
          : arr(payload, 'shelves');

    const mlbdHomeItems = parseMlbdList(mlbdHomeRoot);
    const mlbdBanglaItems = parseMlbdList(mlbdBanglaRoot);
    const mlbdHindiItems = parseMlbdList(mlbdHindiRoot);
    const mlbdBollywoodItems = parseMlbdList(mlbdBollywoodRoot);
    const mlbdSeriesItems = parseMlbdList(mlbdSeriesRoot);
    const mlbdSouthItems = parseMlbdList(mlbdSouthRoot);
    const mlbdAnimeItems = parseMlbdList(mlbdAnimeRoot);
    const mlbdKoreanItems = parseMlbdList(mlbdKoreanRoot);
    const mlbdChineseItems = parseMlbdList(mlbdChineseRoot);
    const mlbdActionItems = parseMlbdList(mlbdActionRoot);
    const mlbdHorrorItems = parseMlbdList(mlbdHorrorRoot);
    const mlbdRomanceItems = parseMlbdList(mlbdRomanceRoot);
    const mlbdComedyItems = parseMlbdList(mlbdComedyRoot);

    const mlbdMoviesOnly = mlbdHomeItems.filter((i) => i.type === 'movie');
    const mlbdSeriesOnly = dedupeMedia([
      ...mlbdSeriesItems,
      ...mlbdHomeItems.filter((i) => i.type === 'series'),
    ]);
    const mlbdDramasOnly = dedupeMedia([
      ...mlbdKoreanItems,
      ...mlbdChineseItems,
      ...mlbdHomeItems.filter((i) => (i.typeBadge || '').toLowerCase() === 'drama'),
    ]);
    const mlbdLatestSorted = [...mlbdHomeItems].sort(
      (a, b) => mlbdFreshnessScore(b) - mlbdFreshnessScore(a)
    );
    const mlbdTrendingSorted = [...dedupeMedia([
      ...mlbdHomeItems,
      ...mlbdBollywoodItems,
      ...mlbdHindiItems,
      ...mlbdBanglaItems,
      ...mlbdSeriesItems,
    ])].sort((a, b) => (b.views || 0) - (a.views || 0));

    const getMlbdPoolForSection = (sectionTitle: string, catPath: string): MediaItem[] => {
      if (kidsMode) return [];
      const key = `${sectionTitle} ${catPath}`.toLowerCase();
      if (key.includes('18+') || key.includes('adult') || key.includes('midnight') || key.includes('bl story')) {
        return [];
      }
      if (catPath === '/mlbd') return mlbdHomeItems;
      if (/bangla|bengali/.test(key)) return mlbdBanglaItems;
      if (/hindi[- ]?dubbed|hindi web series|hindi series/.test(key)) return mlbdHindiItems;
      if (/bollywood|indian|hindi movie/.test(key)) return [...mlbdBollywoodItems, ...mlbdSouthItems];
      if (/south/.test(key)) return mlbdSouthItems;
      if (/k-?drama|korean/.test(key)) return mlbdKoreanItems;
      if (/c-?drama|chinese/.test(key)) return mlbdChineseItems;
      if (/anime/.test(key)) return mlbdAnimeItems;
      if (/popular series|web series|superhero series|\/type\/series|hot returning/.test(key)) {
        return mlbdSeriesOnly;
      }
      if (/short drama|drama/.test(key)) return mlbdDramasOnly;
      if (/horror/.test(key)) return mlbdHorrorItems;
      if (/romance|romantic/.test(key)) return mlbdRomanceItems;
      if (/comedy/.test(key)) return mlbdComedyItems;
      if (/action|thriller|gangster|crime/.test(key)) return mlbdActionItems;
      if (/popular movie|new release|imdb|hollywood|\/type\/movies/.test(key)) {
        return [...mlbdMoviesOnly, ...mlbdBollywoodItems];
      }
      if (/india.*bd|mostwatch/.test(key)) {
        return [...mlbdBanglaItems, ...mlbdBollywoodItems, ...mlbdTrendingSorted];
      }
      return [];
    };

    const mlbdAllPool = dedupeMedia([
      ...mlbdHomeItems,
      ...mlbdBanglaItems,
      ...mlbdBollywoodItems,
      ...mlbdHindiItems,
      ...mlbdSouthItems,
      ...mlbdSeriesItems,
      ...mlbdAnimeItems,
      ...mlbdKoreanItems,
      ...mlbdChineseItems,
      ...mlbdActionItems,
      ...mlbdHorrorItems,
      ...mlbdRomanceItems,
      ...mlbdComedyItems,
    ]);

    if (mlbdHomeItems.length > 0) {
      curatedSections.push({
        title: 'MovieStreamBD',
        badge: 'LIVE',
        categoryPath: '/mlbd',
        items: mlbdHomeItems.slice(0, 30),
      });
    }

    // Place primary & genre/language shelves BEFORE MovieStreamBD so MovieLinkBD titles blend into every shelf first.
    const rawSections = [
      ...primarySections,
      ...curatedSections.filter((s) => s.categoryPath !== '/mlbd'),
      ...curatedSections.filter((s) => s.categoryPath === '/mlbd'),
    ];

    const animItems = animRoot ? (parseCatalogPayload(animRoot, 1)?.items ?? []) : [];
    const animeItems = animeRoot ? (parseCatalogPayload(animeRoot, 1)?.items ?? []) : [];
    const kidsSeedPool = kidsMode ? [...animItems, ...animeItems] : [];

    const usedKeys = new Set<string>();
    const bannerBase = kidsMode && kidsSeedPool.length
      ? [...kidsSeedPool.slice(0, 8), ...banners]
      : banners.length
        ? banners
        : trending.slice(0, 8);
    const filteredBanners = dedupeMedia(
      filterItems(
        kidsMode ? bannerBase : interleaveMedia(bannerBase, mlbdTrendingSorted.slice(0, 6), 14),
        effectiveSafe,
        '',
        kidsMode
      ),
      usedKeys
    ).slice(0, 10);
    markKeys(filteredBanners, usedKeys);

    const updatesBase = kidsMode ? [...animItems, ...updates24h] : updates24h;
    const filteredUpdates = dedupeMedia(
      filterItems(
        kidsMode ? updatesBase : interleaveMedia(updatesBase, mlbdLatestSorted, 36),
        effectiveSafe,
        '',
        kidsMode
      ),
      usedKeys
    ).slice(0, 24);
    markKeys(filteredUpdates, usedKeys);

    const trendingBase = kidsMode ? [...kidsSeedPool, ...trending] : trending;
    const trendingCandidates = filterItems(
      kidsMode ? trendingBase : interleaveMedia(trendingBase, mlbdTrendingSorted, 18),
      effectiveSafe,
      '',
      kidsMode
    );
    const filteredTrending = dedupeMedia(trendingCandidates).slice(0, 10);
    markKeys(filteredTrending, usedKeys);

    const kidsExtraSections: Array<Record<string, any>> = kidsMode
      ? [
          ...(animItems.length > 0
            ? [{ title: 'Cartoons & Animated Movies', badge: 'KIDS', categoryPath: '/genre/animation', items: animItems }]
            : []),
          ...(animeItems.length > 0
            ? [{ title: 'Kids Anime & Fun Series', badge: 'ANIME', categoryPath: '/anime', items: animeItems }]
            : []),
        ]
      : [];

    const seenSectionTitles = new Set<string>();
    const sections: HomeSection[] = [...kidsExtraSections, ...rawSections]
      .map((s) => {
        if (!s || typeof s !== 'object') return null;
        const title = decodeHtmlEntities(str(s, 'title') || str(s, 'name')).trim();
        if (!title) return null;
        if (effectiveSafe && isAdultSectionTitle(title)) return null;
        const titleNorm = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        if (seenSectionTitles.has(titleNorm)) return null;
        const categoryPath = str(s, 'categoryPath') || str(s, 'seeAllPath') || str(s, 'path');
        const rawList = arr(s, 'items').length
          ? arr(s, 'items')
          : arr(s, 'movies').length
            ? arr(s, 'movies')
            : arr(s, 'list');
        const parsedPrimary = rawList.every(
          (el) => el && typeof el === 'object' && 'poster' in el && 'genre' in el && 'isAdult' in el
        )
          ? (rawList as MediaItem[])
          : rawList.map(parseMediaItem).filter((i): i is MediaItem => i !== null);
        const mlbdExtra = getMlbdPoolForSection(title, categoryPath).filter(
          (m) => !usedKeys.has(normalizeTitleKey(m.title)) && !usedKeys.has(m.path.toLowerCase())
        );
        const primaryFresh = parsedPrimary.filter(
          (m) => !usedKeys.has(normalizeTitleKey(m.title)) && !usedKeys.has(m.path.toLowerCase())
        );
        const blendedList =
          categoryPath === '/mlbd'
            ? parsedPrimary
            : interleaveMedia(primaryFresh, mlbdExtra, 36);
        const allFiltered = filterItems(blendedList, effectiveSafe, title, kidsMode);
        if (allFiltered.length === 0) return null;
        const isAdultSec = title.toLowerCase().includes('18+') || title.toLowerCase().includes('adult');
        const finalItems = dedupeMedia(allFiltered, usedKeys).slice(0, isAdultSec ? 50 : 24);
        if (finalItems.length === 0) return null;
        seenSectionTitles.add(titleNorm);
        markKeys(finalItems, usedKeys);
        return {
          title,
          badge: str(s, 'badge'),
          categoryPath,
          items: finalItems,
        };
      })
      .filter((s): s is HomeSection => s !== null);

    const filteredUpcoming = dedupeMedia(filterItems(upcoming, effectiveSafe, '', kidsMode), usedKeys).slice(0, 20);
    markKeys(filteredUpcoming, usedKeys);

    const latestGridPool = [
      ...(kidsMode ? kidsSeedPool.map((x) => x as Record<string, any>) : []),
      ...arr(payload, 'latestGrid'),
      ...(curatedObj ? arr(curatedObj, 'latestMovies') : []),
      ...(curatedObj ? arr(curatedObj, 'recentlyAdded') : []),
      ...arr(payload, 'mlbdBangla'),
      ...arr(payload, 'mlbdLatest'),
      ...arr(payload, 'recentlyUploaded'),
      ...arr(payload, 'trending'),
    ];
    const latestGridPrimary = latestGridPool
      .map(parseMediaItem)
      .filter((i): i is MediaItem => i !== null);
    const latestGridRaw = filterItems(
      kidsMode ? latestGridPrimary : interleaveMedia(latestGridPrimary, mlbdAllPool, 180),
      effectiveSafe,
      '',
      kidsMode
    );
    const combinedGrid = dedupeMedia(latestGridRaw, usedKeys).slice(0, 120);
    markKeys(combinedGrid, usedKeys);

    const reelsSeen = new Set<string>();
    const rawReels = kidsMode
      ? []
      : arr(payload, 'reels').length
        ? arr(payload, 'reels')
        : reelsRoot && reelsRoot.ok !== false
          ? arr(reelsRoot, 'items')
          : [];
    const reels = rawReels
      .map(parseReelItem)
      .filter((r): r is ReelItem => {
        if (!r) return false;
        const pKey = r.path.trim().toLowerCase();
        const tKey = normalizeTitleKey(r.title);
        if ((pKey && reelsSeen.has(pKey)) || (tKey && reelsSeen.has(tKey))) return false;
        if (pKey) reelsSeen.add(pKey);
        if (tKey) reelsSeen.add(tKey);
        return Boolean(pKey || tKey);
      })
      .slice(0, 12);

    let rawSports = kidsMode ? [] : arr(payload, 'sports');
    if (!kidsMode && rawSports.length === 0 && sportsRoot && sportsRoot.ok !== false) {
      for (const k of ['channels', 'matches', 'items', 'events', 'sports']) {
        const list = arr(sportsRoot, k);
        if (list.length > 0) {
          rawSports = list;
          break;
        }
      }
    }
    const sportsSeen = new Set<string>();
    const sports = rawSports
      .map(parseSportsMatch)
      .filter((m): m is SportsMatch => {
        if (!m) return false;
        const k = (m.id || m.name).trim().toLowerCase();
        const n = m.name.trim().toLowerCase();
        if (sportsSeen.has(k) || sportsSeen.has(n)) return false;
        sportsSeen.add(k);
        sportsSeen.add(n);
        return true;
      });

    if (filteredBanners.length === 0 && filteredTrending.length === 0 && sections.length === 0) {
      const { buildArchiveHomeFeed } = await loadArchiveMod();
      const archHome = await buildArchiveHomeFeed(effectiveSafe, undefined, kidsMode);
      if (archHome) {
        const mergedHome: HomeFeedData = {
          ...archHome,
          reelsPreview: kidsMode ? [] : reels.length > 0 ? reels : archHome.reelsPreview,
          sportsPreview: kidsMode ? [] : sports.length > 0 ? sports : archHome.sportsPreview,
        };
        homeFeedCache.set(cacheKey, { value: mergedHome, expiresAt: Date.now() + 90_000 });
        writeHomeStorage(cacheKey, mergedHome);
        return mergedHome;
      }
      const { LocalCatalogFallback } = await loadFallbackMod();
      return LocalCatalogFallback.homeFeed();
    }

    // Whenever live upstream returns fewer than 4 sections, merge into archive layout;
    // otherwise keep ALL live MovieBox sections and only top up combinedGrid if sparse.
    if (sections.length < 4) {
      const { buildArchiveHomeFeed } = await loadArchiveMod();
      const archHome = await buildArchiveHomeFeed(
        effectiveSafe,
        {
          banners: filteredBanners,
          updates24h: filteredUpdates,
          trending: filteredTrending,
          latestPool: [
            ...combinedGrid,
            ...sections.flatMap((s) => s.items),
          ],
        },
        kidsMode
      );
      if (archHome) {
        const mergedHome: HomeFeedData = {
          ...archHome,
          reelsPreview: kidsMode ? [] : reels.length > 0 ? reels : archHome.reelsPreview,
          sportsPreview: kidsMode ? [] : sports.length > 0 ? sports : archHome.sportsPreview,
        };
        homeFeedCache.set(cacheKey, { value: mergedHome, expiresAt: Date.now() + 90_000 });
        writeHomeStorage(cacheKey, mergedHome);
        return mergedHome;
      }
    }

    if (combinedGrid.length < 24) {
      const { buildArchiveHomeFeed } = await loadArchiveMod();
      const archHome = await buildArchiveHomeFeed(effectiveSafe, undefined, kidsMode);
      if (archHome?.latestGrid?.length) {
        const extra = dedupeMedia(archHome.latestGrid, usedKeys);
        const needed = Math.max(0, 48 - combinedGrid.length);
        const added = extra.slice(0, needed);
        markKeys(added, usedKeys);
        combinedGrid.push(...added);
      }
    }

    if (!effectiveSafe && !sections.some((s) => /18\+|adult\s*spotlight/i.test(s.title))) {
      const { buildArchiveHomeFeed } = await loadArchiveMod();
      const archForAdult = await buildArchiveHomeFeed(false);
      const adultSec = archForAdult?.sections.find((s) => /18\+|adult\s*spotlight/i.test(s.title));
      if (adultSec && adultSec.items.length > 0) {
        sections.push({ ...adultSec, categoryPath: '/midnight' });
      }
    }

    const orderedBanners = deprioritizeNollywood(filteredBanners);
    const orderedUpdates = deprioritizeNollywood(filteredUpdates);
    const orderedTrending = deprioritizeNollywood(filteredTrending);
    const orderedGrid = deprioritizeNollywood(combinedGrid);

    const strayNollywoodItems: MediaItem[] = [];
    const regularSections: HomeSection[] = [];
    const nollywoodSections: HomeSection[] = [];
    for (const sec of sections) {
      if (isNollywoodSection(sec)) {
        nollywoodSections.push(sec);
      } else {
        const nonNolly = sec.items.filter((it) => {
          if (isNollywoodItem(it)) {
            strayNollywoodItems.push(it);
            return false;
          }
          return true;
        });
        if (nonNolly.length > 0) {
          regularSections.push({ ...sec, items: nonNolly });
        }
      }
    }
    if (strayNollywoodItems.length > 0) {
      if (nollywoodSections.length > 0) {
        const lastIdx = nollywoodSections.length - 1;
        nollywoodSections[lastIdx] = {
          ...nollywoodSections[lastIdx],
          items: dedupeMedia([...nollywoodSections[lastIdx].items, ...strayNollywoodItems]),
        };
      } else {
        nollywoodSections.push({
          title: 'Nollywood Movies',
          badge: 'NOLLYWOOD',
          categoryPath: '/type/movies',
          items: dedupeMedia(strayNollywoodItems),
        });
      }
    }
    const orderedSections = [...regularSections, ...nollywoodSections];

    const built: HomeFeedData = {
      banners: orderedBanners,
      trending: orderedTrending,
      upcoming: deprioritizeNollywood(filteredUpcoming),
      updates24h: orderedUpdates,
      sections: orderedSections,
      latestGrid: orderedGrid,
      reelsPreview: kidsMode ? [] : reels.length ? reels : [],
      sportsPreview: kidsMode ? [] : sports,
      isFromFallback: false,
      isFromArchive: Boolean(root.isFromArchive),
      totalArchiveCount: num(root, 'totalArchiveCount') || undefined,
    };
    homeFeedCache.set(cacheKey, { value: built, expiresAt: Date.now() + 90_000 });
    writeHomeStorage(cacheKey, built);
    return built;
  },

  async getCatalog(category: string, page: number, lang: string, familySafe: boolean, kidsMode = false): Promise<CatalogPageData> {
    const isAdultCat = isAdultCategoryPath(category);
    if (kidsMode && isAdultCat) {
      return { items: [], page: 1, totalPages: 1, totalCount: 0, hasMore: false, isFromFallback: false };
    }
    const effectiveSafe = kidsMode ? true : isAdultCat ? false : familySafe;
    const effectiveCat = kidsMode && (category === '/all' || !category) ? '/genre/animation' : category || '/all';
    const cacheKey = `${category || '/all'}_${page}_${lang || 'en'}_${effectiveSafe ? '1' : '0'}_${kidsMode ? 'k' : 'a'}`;
    const cached = catalogPageCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    if (isMlbdItemPath(category)) {
      const mlbdTarget = stripMlbdItemPath(category);
      const mlbdRoot = await getJson(
        `/api/mlbd/catalog?category=${encodeURIComponent(mlbdTarget)}&page=${page}`,
        60_000
      );
      if (mlbdRoot && mlbdRoot.ok !== false) {
        const items = dedupeMedia(
          filterItems(
            arr(mlbdRoot, 'items')
              .map(parseMlbdCardItem)
              .filter((i): i is MediaItem => i !== null),
            effectiveSafe,
            '',
            kidsMode
          )
        );
        const totalPages = Math.max(1, Math.floor(num(mlbdRoot, 'maxPage') || 1));
        const result: CatalogPageData = {
          items,
          page,
          totalPages,
          totalCount: totalPages > 1 && items.length > 0 ? totalPages * items.length : items.length,
          hasMore: page < totalPages,
          isFromFallback: false,
        };
        catalogPageCache.set(cacheKey, { value: result, expiresAt: Date.now() + 60_000 });
        return result;
      }
      return { items: [], page, totalPages: 1, totalCount: 0, hasMore: false, isFromFallback: false };
    }

    const qs = new URLSearchParams({ category: effectiveCat, page: String(page) });
    if (lang && lang !== 'en') qs.set('lang', lang);
    if (effectiveSafe) qs.set('safe', '1');
    let root = await getJson(`/api/movie-api/catalog?${qs}`, 120_000);
    let parsed = root ? parseCatalogPayload(root, page) : null;
    if ((!parsed || parsed.items.length === 0) && (category || '').toLowerCase() === '/midnight') {
      const altQs = new URLSearchParams({ category: '/adult18plus', page: String(page) });
      if (lang && lang !== 'en') altQs.set('lang', lang);
      if (effectiveSafe) altQs.set('safe', '1');
      root = await getJson(`/api/movie-api/catalog?${altQs}`, 120_000);
      parsed = root ? parseCatalogPayload(root, page) : null;
    }

    const filteredLive = parsed ? filterItems(parsed.items, effectiveSafe, '', kidsMode) : [];
    if (!parsed || filteredLive.length === 0) {
      const { getArchiveCatalogPage } = await loadArchiveMod();
      const archCatalog = await getArchiveCatalogPage(category || '/all', page, effectiveSafe, [], kidsMode);
      if (archCatalog && archCatalog.items.length > 0) {
        catalogPageCache.set(cacheKey, { value: archCatalog, expiresAt: Date.now() + 120_000 });
        return archCatalog;
      }
    } else if (isAdultCat && page === 1 && isNativeBundledApp()) {
      const { getArchiveCatalogPage } = await loadArchiveMod();
      const archCatalog = await getArchiveCatalogPage(category || '/midnight', 1, false, parsed.items, false);
      if (archCatalog && archCatalog.items.length > 0) {
        parsed = {
          ...parsed,
          items: dedupeMedia([...parsed.items, ...archCatalog.items]),
          totalCount: Math.max(parsed.totalCount, parsed.items.length + archCatalog.totalCount),
        };
      }
    }

    const raw = parsed || (await loadFallbackMod()).LocalCatalogFallback.catalogByCategory(category, page);
    const keepNollyOrder = /nollywood|nigeria/i.test(category || '');
    const filteredCat = dedupeMedia(filterItems(raw.items, effectiveSafe, '', kidsMode));
    const result = {
      ...raw,
      items: keepNollyOrder ? filteredCat : deprioritizeNollywood(filteredCat),
    };
    catalogPageCache.set(cacheKey, { value: result, expiresAt: Date.now() + 120_000 });
    return result;
  },

  async getRanking(list: string, page: number, lang: string, familySafe: boolean, kidsMode = false): Promise<CatalogPageData> {
    const effectiveSafe = familySafe || kidsMode;
    const isLiveChart = (list === 'top' || list === 'trending') && page === 1;
    const qs = new URLSearchParams({ list, page: String(page) });
    if (lang && lang !== 'en') qs.set('lang', lang);
    if (effectiveSafe) qs.set('safe', '1');
    if (isLiveChart) qs.set('live', '1');
    const root = await getJson(`/api/movie-api/ranking?${qs}`, isLiveChart ? 0 : 30_000, isLiveChart);
    const parsed = root ? parseCatalogPayload(root, page) : null;
    const liveFiltered = parsed ? dedupeMedia(filterItems(parsed.items, effectiveSafe, '', kidsMode)) : [];
    if (kidsMode && liveFiltered.length === 0) {
      const arch = await (await loadArchiveMod()).getArchiveCatalogPage('/genre/animation', page, true, [], true);
      if (arch) return arch;
    }
    const raw =
      parsed ||
      (await (await loadArchiveMod()).getArchiveCatalogPage('/all', page, effectiveSafe, [], kidsMode)) ||
      (await loadFallbackMod()).LocalCatalogFallback.catalogByCategory('/all', page);
    return {
      ...raw,
      items: deprioritizeNollywood(dedupeMedia(filterItems(raw.items, effectiveSafe, '', kidsMode))),
    };
  },

  async getFilteredCatalog(opts: {
    source?: string;
    cat?: string;
    language?: string;
    genre?: string;
    year?: string;
    country?: string;
    sort?: string;
    page: number;
    lang: string;
    familySafe: boolean;
    kidsMode?: boolean;
  }): Promise<CatalogPageData> {
    const kidsMode = Boolean(opts.kidsMode);
    const effectiveSafe = opts.familySafe || kidsMode;
    const qs = new URLSearchParams({ page: String(opts.page) });
    if (opts.source) qs.set('source', opts.source);
    if (opts.cat) qs.set('cat', opts.cat);
    if (opts.language) qs.set('language', opts.language);
    if (opts.genre) qs.set('genre', opts.genre);
    if (opts.year) qs.set('year', opts.year);
    if (opts.country) qs.set('country', opts.country);
    if (opts.sort) qs.set('sort', opts.sort);
    if (opts.lang && opts.lang !== 'en') qs.set('lang', opts.lang);
    if (effectiveSafe) qs.set('safe', '1');
    const root = await getJson(`/api/movie-api/filter?${qs}`);
    const parsed = root ? parseCatalogPayload(root, opts.page) : null;
    const raw =
      parsed ||
      (await (await loadArchiveMod()).getArchiveCatalogPage(opts.cat || '/all', opts.page, effectiveSafe, [], kidsMode)) ||
      (await loadFallbackMod()).LocalCatalogFallback.catalogByCategory(opts.cat || '/all', opts.page);
    const explicitNolly = /nollywood|nigeria/i.test(`${opts.cat || ''} ${opts.country || ''} ${opts.genre || ''}`);
    const filteredList = dedupeMedia(filterItems(raw.items, effectiveSafe, '', kidsMode));
    return {
      ...raw,
      items: explicitNolly ? filteredList : deprioritizeNollywood(filteredList),
    };
  },

  async search(query: string, type: string, page: number, lang: string, familySafe: boolean, kidsMode = false): Promise<CatalogPageData> {
    const effectiveSafe = familySafe || kidsMode;
    const qs = new URLSearchParams({ q: query, page: String(page) });
    if (type && type !== '0') qs.set('type', type);
    if (effectiveSafe) qs.set('safe', '1');
    if (lang && lang !== 'en') qs.set('lang', lang);
    const shouldSearchMlbd = !kidsMode && query.trim().length >= 2 && page === 1;
    const [root, mlbdSearchRoot] = await Promise.all([
      getJson(`/api/movie-api/search?${qs}`, 120_000),
      shouldSearchMlbd
        ? getJson(`/api/mlbd/search?q=${encodeURIComponent(query.trim())}&page=1`, 60_000)
        : Promise.resolve(null),
    ]);
    const parsed = root ? parseCatalogPayload(root, page) : null;
    const mlbdItems =
      mlbdSearchRoot && mlbdSearchRoot.ok !== false
        ? filterItems(
            arr(mlbdSearchRoot, 'items')
              .map(parseMlbdCardItem)
              .filter((i): i is MediaItem => i !== null),
            effectiveSafe,
            '',
            kidsMode
          )
        : [];
    const liveFiltered = parsed ? filterItems(parsed.items, effectiveSafe, '', kidsMode) : [];
    const combinedLive = dedupeMedia([...liveFiltered, ...mlbdItems]);
    if (!parsed || (page === 1 && combinedLive.length < 12)) {
      const { getArchiveSearchResults } = await loadArchiveMod();
      const archSearch = await getArchiveSearchResults(query, type, page, effectiveSafe, combinedLive, kidsMode);
      if (!parsed || combinedLive.length === 0) {
        if (archSearch && archSearch.items.length > 0) return archSearch;
      } else if (archSearch && archSearch.items.length > 0) {
        const merged = dedupeMedia(filterItems([...combinedLive, ...archSearch.items], effectiveSafe, '', kidsMode));
        return {
          ...parsed,
          items: merged,
          totalCount: Math.max(parsed.totalCount, merged.length),
        };
      }
    }
    if (parsed) {
      return {
        ...parsed,
        items: combinedLive,
        totalCount: Math.max(parsed.totalCount, combinedLive.length),
      };
    }
    if (mlbdItems.length > 0) {
      return {
        items: dedupeMedia(mlbdItems),
        page: 1,
        totalPages: 1,
        totalCount: mlbdItems.length,
        hasMore: false,
        isFromFallback: false,
      };
    }
    const raw = (await loadFallbackMod()).LocalCatalogFallback.search(query);
    return { ...raw, items: dedupeMedia(filterItems(raw.items, effectiveSafe, '', kidsMode)) };
  },

  async getHotSearch(familySafe: boolean, kidsMode = false): Promise<HotSearchData> {
    const effectiveSafe = familySafe || kidsMode;
    const qs = effectiveSafe ? '?safe=1' : '';
    const root = await getJson(`/api/movie-api/hot-search${qs}`, 180_000);
    if (!root) return (await loadFallbackMod()).LocalCatalogFallback.hotSearch();
    const rawKeywords = [
      ...new Set(
        arr(root, 'items')
          .map((el) => decodeHtmlEntities(typeof el === 'string' ? el.trim() : str(el, 'title')))
          .filter(Boolean)
      ),
    ];
    const keywords = kidsMode
      ? ['Doraemon', 'Shinchan', 'Pokemon', 'Frozen', 'Moana', 'Kung Fu Panda', 'Tom and Jerry', 'Spider-Verse', 'Toy Story', 'Minions']
      : rawKeywords;
    const rk = root.rankings && typeof root.rankings === 'object' ? root.rankings : {};
    return {
      keywords,
      subjects: dedupeMedia(filterItems(arr(root, 'subjects').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', kidsMode)),
      movieRankings: dedupeMedia(filterItems(arr(rk, 'movie').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', kidsMode)),
      seriesRankings: dedupeMedia(filterItems(arr(rk, 'series').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', kidsMode)),
      animeRankings: dedupeMedia(filterItems(arr(rk, 'anime').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', kidsMode)),
      dramaRankings: dedupeMedia(filterItems(arr(rk, 'drama').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', kidsMode)),
    };
  },

  async getFilterOptions(): Promise<FilterOptionsData> {
    const root = await getJson('/api/movie-api/filter-options');
    if (!root) return (await loadFallbackMod()).LocalCatalogFallback.filterOptions();
    return {
      languages: arr(root, 'languages').map(String).filter(Boolean),
      types: arr(root, 'types').map(String).filter(Boolean),
      genres: arr(root, 'genres').map(String).filter(Boolean),
      years: arr(root, 'years').map(String).filter(Boolean),
      countries: arr(root, 'countries').map(String).filter(Boolean),
    };
  },

  async getPlatformCatalog(name: string, page: number, familySafe: boolean, kidsMode = false): Promise<CatalogPageData> {
    const effectiveSafe = familySafe || kidsMode;
    const qs = new URLSearchParams({ name, page: String(page) });
    if (effectiveSafe) qs.set('safe', '1');
    const root = await getJson(`/api/movie-api/platform?${qs}`);
    const parsed = root ? parseCatalogPayload(root, page) : null;
    const raw = parsed || (await loadFallbackMod()).LocalCatalogFallback.platform(name);
    return { ...raw, items: dedupeMedia(filterItems(raw.items, effectiveSafe, '', kidsMode)) };
  },

  async getDetails(path: string, title: string, bypassCache = false): Promise<TitleDetail> {
    if (!bypassCache && path) {
      const hit = this.peekDetails(path);
      if (hit) return hit;
    }
    if (isMlbdItemPath(path)) {
      const mlbdTarget = stripMlbdItemPath(path);
      const mlbdRoot = await getJson(
        `/api/mlbd/details?path=${encodeURIComponent(mlbdTarget)}`,
        180_000,
        bypassCache
      );
      if (mlbdRoot && mlbdRoot.ok !== false && mlbdRoot.detail && typeof mlbdRoot.detail === 'object') {
        const { detail, streamsByEp } = buildMlbdDetailPayload(mlbdRoot.detail, path);
        const hasAnyMedia =
          detail.episodes.length > 0 || (detail.packDownloads?.length || 0) > 0;
        if (hasAnyMedia) {
          detailCache.set(path, { value: detail, expiresAt: Date.now() + 5 * 60_000 });
          writeDetailSession(path, detail);
          for (const [epKey, streamData] of streamsByEp.entries()) {
            streamCache.set(`${path}::${epKey}`, { value: streamData, expiresAt: Date.now() + 5 * 60_000 });
          }
        }
        return detail;
      }
      return (await loadFallbackMod()).LocalCatalogFallback.details(path, title);
    }

    const qs = new URLSearchParams({ path, title });
    const root = await getJson(`/api/movie-api/details?${qs}`, 300_000, bypassCache);
    if (!root || root.ok === false) {
      const { getArchiveDetailByPath } = await loadArchiveMod();
      const archDet = await getArchiveDetailByPath(path, title);
      return archDet ? archDet.detail : (await loadFallbackMod()).LocalCatalogFallback.details(path, title);
    }
    const det = root.detail || root.data || root;
    const parsedTitle = decodeHtmlEntities(str(det, 'title')) || title;
    if (!parsedTitle) {
      const { getArchiveDetailByPath } = await loadArchiveMod();
      const archDet = await getArchiveDetailByPath(path, title);
      return archDet ? archDet.detail : (await loadFallbackMod()).LocalCatalogFallback.details(path, title);
    }

    const episodes = arr(det, 'episodes')
      .map((ep, idx) => {
        if (!ep || typeof ep !== 'object') return null;
        const epNum = Math.floor(num(ep, 'episodeNumber') || num(ep, 'ep') || num(ep, 'number') || idx + 1);
        const seNum = Math.floor(num(ep, 'seasonNumber') || num(ep, 'se'));
        const playableSources = expandPlayableSourcesForRuntime(
          arr(ep, 'sources')
            .map(parseStreamSource)
            .filter((s): s is StreamSource => s !== null && !isGatewaySource(s))
        );
        const downloadButtons = arr(ep, 'downloadButtons')
          .map(parseStreamSource)
          .filter((s): s is StreamSource => s !== null);
        return {
          label: str(ep, 'label') || `Episode ${epNum}`,
          number: Math.floor(num(ep, 'number')) || epNum,
          seasonNumber: seNum,
          episodeNumber: epNum,
          thumbnail: resolveApiUrl(str(ep, 'thumbnail')),
          kind: str(ep, 'kind'),
          sources: playableSources,
          downloadButtons,
        };
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);

    const parsedDubs = arr(det, 'dubs')
      .map((d) => {
        if (!d || typeof d !== 'object') return null;
        const language = decodeHtmlEntities(str(d, 'language') || str(d, 'label'));
        if (!language) return null;
        return {
          language,
          label: decodeHtmlEntities(str(d, 'label')) || language,
          path: str(d, 'path'),
        };
      })
      .filter((d): d is NonNullable<typeof d> => d !== null);

    let dubs = parsedDubs;
    if (dubs.length <= 1) {
      const { getArchiveDetailByPath } = await loadArchiveMod();
      const archDet = await getArchiveDetailByPath(path, parsedTitle);
      if (archDet?.detail?.dubs?.length) {
        const seenDubKeys = new Set<string>(
          dubs.map((d) => `${(d.path || '').toLowerCase()}::${d.language.toLowerCase()}`)
        );
        const mergedDubs = [...dubs];
        for (const ad of archDet.detail.dubs) {
          const dk = `${(ad.path || '').toLowerCase()}::${ad.language.toLowerCase()}`;
          const samePath = ad.path && mergedDubs.some((m) => m.path === ad.path);
          if (!seenDubKeys.has(dk) && !samePath) {
            seenDubKeys.add(dk);
            mergedDubs.push(ad);
          }
        }
        dubs = mergedDubs;
      }
    }

    const staff = arr(det, 'staff')
      .map((m) => {
        if (!m || typeof m !== 'object') return null;
        const name = str(m, 'name');
        if (!name) return null;
        return {
          staffId: str(m, 'staffId'),
          name,
          role: str(m, 'role'),
          avatar: resolveApiUrl(str(m, 'avatar')),
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);

    const poster = resolveApiUrl(extractImage(det, ['poster', 'posterUrl', 'previewImage', 'cover', 'rawPoster']));
    const type = str(det, 'type') || 'movie';
    const result: TitleDetail = {
      id: str(det, 'id'),
      subjectId: str(det, 'subjectId'),
      path: str(det, 'path') || path,
      title: parsedTitle,
      type,
      typeBadge: str(det, 'typeBadge') || type.charAt(0).toUpperCase() + type.slice(1),
      quality: str(det, 'quality') || 'HD',
      language: decodeHtmlEntities(str(det, 'language')),
      audioLanguage: decodeHtmlEntities(str(det, 'audioLanguage')),
      country: decodeHtmlEntities(str(det, 'country')),
      year: str(det, 'year'),
      releaseDate: str(det, 'releaseDate'),
      genre: decodeHtmlEntities(str(det, 'genre')),
      platform: decodeHtmlEntities(str(det, 'platform')),
      rating: str(det, 'rating'),
      storyline: decodeHtmlEntities(str(det, 'storyline') || str(det, 'description')),
      poster,
      rawPoster: resolveApiUrl(str(det, 'rawPoster')),
      previewImage: resolveApiUrl(str(det, 'previewImage')),
      episodes,
      dubs,
      staff,
      isUpcoming: Boolean(det.isUpcoming),
      hasResource: det.hasResource !== false,
      paletteColors: Array.isArray(det.paletteColors) ? det.paletteColors.map(String) : ['#B91C1C', '#18181B'],
    };
    const storeKey = path || result.path;
    if (storeKey) {
      detailCache.set(storeKey, { value: result, expiresAt: Date.now() + 5 * 60_000 });
      writeDetailSession(storeKey, result);
      if (result.path && result.path !== storeKey) {
        detailCache.set(result.path, { value: result, expiresAt: Date.now() + 5 * 60_000 });
        writeDetailSession(result.path, result);
      }
    }
    return result;
  },

  async getStreams(path: string, title: string, se: number, ep: number, bypassCache = false): Promise<StreamData> {
    const key = `${path}::${se}::${ep}`;
    if (!bypassCache && path) {
      const hit = streamCache.get(key);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
    }

    if (isMlbdItemPath(path)) {
      const mlbdTarget = stripMlbdItemPath(path);
      const mlbdRoot = await getJson(
        `/api/mlbd/details?path=${encodeURIComponent(mlbdTarget)}`,
        120_000,
        bypassCache
      );
      if (mlbdRoot && mlbdRoot.ok !== false && mlbdRoot.detail && typeof mlbdRoot.detail === 'object') {
        const { detail, streamsByEp } = buildMlbdDetailPayload(mlbdRoot.detail, path);
        detailCache.set(path, { value: detail, expiresAt: Date.now() + 5 * 60_000 });
        for (const [epKey, streamData] of streamsByEp.entries()) {
          streamCache.set(`${path}::${epKey}`, { value: streamData, expiresAt: Date.now() + 5 * 60_000 });
        }
        const exact =
          streamsByEp.get(`${se}::${ep}`) ||
          streamsByEp.get(`0::${ep}`) ||
          streamsByEp.get('0::0') ||
          streamsByEp.values().next().value;
        if (exact) return exact;
      }
      return { sources: [], downloads: [], subtitles: [] };
    }

    const extractStreamPayload = (root: Record<string, any> | null): StreamData => {
      if (!root) return { sources: [], downloads: [], subtitles: [] };
      const streamObj = root.stream && typeof root.stream === 'object' ? root.stream : root;
      const sourcesRaw = arr(streamObj, 'sources').length ? arr(streamObj, 'sources') : arr(root, 'sources');
      let sources = expandPlayableSourcesForRuntime(
        sourcesRaw
          .map(parseStreamSource)
          .filter((s): s is StreamSource => s !== null && !isGatewaySource(s))
      );

      const dlRaw = [
        ...arr(streamObj, 'downloads'),
        ...arr(streamObj, 'downloadLinks'),
        ...arr(streamObj, 'download_links'),
        ...arr(streamObj, 'downloadButtons'),
        ...arr(root, 'downloads'),
        ...arr(root, 'downloadLinks'),
        ...arr(root, 'downloadButtons'),
      ]
        .map(parseStreamSource)
        .filter((s): s is StreamSource => s !== null);

      const seenDl = new Set<string>();
      const downloads = dlRaw.filter((d) => {
        const k = `${getDownloadStreamUrl(d)}_${d.quality}`;
        if (seenDl.has(k)) return false;
        seenDl.add(k);
        return true;
      });

      // Promote direct playable MP4/M3U8 download links when upstream sources[] is empty
      if (sources.length === 0 && downloads.length > 0) {
        const promoted = downloads.filter(
          (d) =>
            !isGatewaySource(d) &&
            isPlayableMediaUrl(d.proxyUrl || d.directUrl || d.url || d.downloadUrl || '')
        );
        if (promoted.length > 0) {
          sources = expandPlayableSourcesForRuntime(promoted);
        }
      }

      const subtitles: SubtitleTrack[] = [...arr(streamObj, 'subtitles'), ...arr(root, 'subtitles')]
        .map((sub) => {
          if (!sub || typeof sub !== 'object') return null;
          const url = resolveApiUrl(str(sub, 'url'));
          if (!url) return null;
          return {
            url,
            label: str(sub, 'label') || str(sub, 'language') || 'Subtitle',
            language: str(sub, 'language') || str(sub, 'lang'),
          };
        })
        .filter((s): s is SubtitleTrack => s !== null);

      return { sources, downloads, subtitles };
    };

    const fetchSingleStream = async (p: string, t: string, season: number, episode: number): Promise<StreamData> => {
      const qs = new URLSearchParams({ path: p, title: t, se: String(season), ep: String(episode) });
      if (bypassCache) qs.set('retry', '1');
      const root = await getJson(`/api/movie-api/stream?${qs}`, 120_000, bypassCache);
      return extractStreamPayload(root);
    };

    let result = await fetchSingleStream(path, title, se, ep);

    // Retry alternate season (0 <-> 1) when first response has no playable streams
    if (result.sources.length === 0 && path && (se === 0 || se === 1)) {
      const altSe = se === 0 ? 1 : 0;
      const alt = await fetchSingleStream(path, title, altSe, ep);
      if (alt.sources.length > 0) {
        result = {
          sources: alt.sources,
          downloads: alt.downloads.length > 0 ? alt.downloads : result.downloads,
          subtitles: alt.subtitles.length > 0 ? alt.subtitles : result.subtitles,
        };
      }
    }

    // Live title search recovery if archive slug changed/expired on upstream
    if (result.sources.length === 0 && title.trim()) {
      const cleanQuery = title
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\(\d{4}\)/g, ' ')
        .replace(/\bS0*\d+(?:\s*E0*\d+)?\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const searchQ = cleanQuery || title.trim();
      if (searchQ.length >= 2) {
        const searchRoot = await getJson(
          `/api/movie-api/search?${new URLSearchParams({ q: searchQ, page: '1' })}`,
          60_000,
          bypassCache
        );
        const searchParsed = searchRoot ? parseCatalogPayload(searchRoot, 1) : null;
        if (searchParsed && searchParsed.items.length > 0) {
          const targetCanon = canonicalTitleKey(title);
          const candidates = searchParsed.items
            .filter((item) => item.path && item.path !== path)
            .sort((a, b) => {
              const aMatch = canonicalTitleKey(a.title) === targetCanon ? 1 : 0;
              const bMatch = canonicalTitleKey(b.title) === targetCanon ? 1 : 0;
              return bMatch - aMatch;
            })
            .slice(0, 2);

          for (const cand of candidates) {
            const recovered = await fetchSingleStream(cand.path, cand.title, se, ep);
            if (recovered.sources.length > 0) {
              result = recovered;
              break;
            }
            if (se === 0 || se === 1) {
              const recoveredAlt = await fetchSingleStream(cand.path, cand.title, se === 0 ? 1 : 0, ep);
              if (recoveredAlt.sources.length > 0) {
                result = recoveredAlt;
                break;
              }
            }
          }
        }
      }
    }

    if (path && (result.sources.length > 0 || result.downloads.length > 0)) {
      streamCache.set(key, { value: result, expiresAt: Date.now() + 2 * 60_000 });
    }
    return result;
  },

  async getRelated(
    path: string,
    familySafe: boolean,
    meta?: {
      title?: string;
      genre?: string;
      type?: string;
      language?: string;
      country?: string;
      platform?: string;
      isAdult?: boolean;
      isAnime?: boolean;
    },
    kidsMode = false
  ): Promise<MediaItem[]> {
    const effectiveSafe = kidsMode ? true : meta?.isAdult ? false : familySafe;
    const qs = new URLSearchParams({ path });
    if (meta?.title) qs.set('title', meta.title);
    if (meta?.genre) qs.set('genre', meta.genre);
    if (meta?.type) qs.set('type', meta.type);
    if (meta?.language) qs.set('language', meta.language);
    if (meta?.country) qs.set('country', meta.country);
    if (meta?.isAdult && !kidsMode) qs.set('adult', '1');
    if (effectiveSafe) qs.set('safe', '1');

    const root = await getJson(`/api/movie-api/related?${qs}`);
    const items = root ? arr(root, 'items').map(parseMediaItem).filter((i): i is MediaItem => i !== null) : [];
    const filtered = dedupeMedia(filterItems(items, effectiveSafe, '', kidsMode));
    if (filtered.length > 0) {
      return filtered;
    }
    const { findArchiveRelated } = await loadArchiveMod();
    const archRelated = await findArchiveRelated({ path, ...meta }, effectiveSafe, 16, kidsMode);
    if (archRelated.length > 0) {
      return dedupeMedia(filterItems(archRelated, effectiveSafe, '', kidsMode));
    }
    return dedupeMedia(filterItems((await loadFallbackMod()).LocalCatalogFallback.homeFeed().latestGrid.slice(0, 8), effectiveSafe, '', kidsMode));
  },

  async getComments(path: string): Promise<CommentItem[]> {
    const qs = new URLSearchParams({ path });
    const root = await getJson(`/api/movie-api/comments?${qs}`);
    const comments: CommentItem[] = root
      ? arr(root, 'comments')
          .map((c) => {
            if (!c || typeof c !== 'object') return null;
            const content = str(c, 'content');
            if (!content) return null;
            return {
              userName: str(c, 'userName') || 'Viewer',
              content,
              createdAt: str(c, 'createdAt'),
            };
          })
          .filter((c): c is CommentItem => c !== null)
      : [];
    return comments.length ? comments : (await loadFallbackMod()).LocalCatalogFallback.comments();
  },

  async getReels(type: string, page: number, lang: string, familySafe = true): Promise<{ items: ReelItem[]; hasMore: boolean }> {
    const qs = new URLSearchParams({ type, page: String(page), lang });
    if (familySafe) qs.set('safe', '1');
    const root = await getJson(`/api/movie-api/reels?${qs}`);
    const seenReel = new Set<string>();
    const items = root && root.ok !== false
      ? arr(root, 'items')
          .map(parseReelItem)
          .filter((r): r is ReelItem => {
            if (!r) return false;
            const pKey = r.path.trim().toLowerCase();
            const tKey = normalizeTitleKey(r.title);
            if ((pKey && seenReel.has(pKey)) || (tKey && seenReel.has(tKey))) return false;
            if (pKey) seenReel.add(pKey);
            if (tKey) seenReel.add(tKey);
            return Boolean(pKey || tKey);
          })
      : [];

    if (items.length > 0) {
      return { items, hasMore: Boolean(root?.hasMore) };
    }

    const { buildArchiveHomeFeed } = await loadArchiveMod();
    const archHome = await buildArchiveHomeFeed(true);
    const { fallbackReels } = await loadFallbackMod();
    const base = archHome?.reelsPreview?.length ? archHome.reelsPreview : fallbackReels;
    const filtered =
      type === 'trailers'
        ? base.filter((r) => r.reelType === 'trailer')
        : type === 'shorttv'
          ? base.filter((r) => r.reelType === 'shorttv')
          : base;
    return { items: filtered.length ? filtered : fallbackReels, hasMore: false };
  },

  async getSports(leagueId = ''): Promise<SportsMatch[]> {
    const cleanLeague = leagueId.trim();
    const isAll =
      !cleanLeague ||
      cleanLeague === '0' ||
      cleanLeague.toLowerCase() === 'all' ||
      cleanLeague.toLowerCase() === 'all leagues';

    const qs = !isAll ? `?leagueId=${encodeURIComponent(cleanLeague)}` : '';
    const root = await getJson(`/api/movie-api/sports${qs}`, 30_000);
    const seen = new Set<string>();
    const dedupeSports = (rawList: SportsMatch[]) =>
      rawList.filter((m) => {
        const idKey = (m.id || '').trim().toLowerCase();
        const nameKey = m.name.trim().toLowerCase();
        if ((idKey && seen.has(idKey)) || seen.has(nameKey)) return false;
        if (idKey) seen.add(idKey);
        seen.add(nameKey);
        return true;
      });

    if (root && root.ok !== false) {
      const keys = ['channels', 'matches', 'items', 'events', 'sports'];
      for (const k of keys) {
        const list = arr(root, k);
        if (list.length > 0) {
          const parsed = dedupeSports(
            list.map(parseSportsMatch).filter((m): m is SportsMatch => m !== null)
          );
          if (parsed.length > 0) return parsed;
        }
      }
    }
    return [];
  },

  async getSportsLeagues(): Promise<SportsLeagueOption[]> {
    const root = await getJson('/api/movie-api/sports/leagues', 120_000);
    const baseAll: SportsLeagueOption = { id: '0', name: 'All Leagues' };
    if (!root) return [baseAll];
    const parsed: SportsLeagueOption[] = arr(root, 'leagues')
      .map((el) => {
        if (typeof el === 'string') {
          const name = el.trim();
          return name ? { id: name, name } : null;
        }
        const name = str(el, 'name') || str(el, 'title');
        const id = str(el, 'id') || str(el, 'leagueId') || name;
        return name ? { id, name } : null;
      })
      .filter((opt): opt is SportsLeagueOption => {
        if (!opt) return false;
        const low = opt.name.toLowerCase();
        return Boolean(opt.name) && low !== 'all' && low !== 'all leagues';
      });
    const unique: SportsLeagueOption[] = [];
    const seen = new Set<string>();
    for (const lg of parsed) {
      const k = lg.name.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        unique.push(lg);
      }
    }
    return [baseAll, ...unique];
  },

  async getNotifications(opts?: {
    familySafe?: boolean;
    kidsMode?: boolean;
    lang?: string;
    bypassCache?: boolean;
  }): Promise<NotificationItem[]> {
    const kidsMode = Boolean(opts?.kidsMode);
    const effectiveSafe = Boolean(opts?.familySafe) || kidsMode;
    const qs = new URLSearchParams();
    if (effectiveSafe) qs.set('safe', '1');
    if (opts?.lang && opts.lang !== 'en') qs.set('lang', opts.lang);
    if (opts?.bypassCache) qs.set('refresh', '1');
    const url = `/api/notifications${qs.toString() ? `?${qs}` : ''}`;
    const root = await getJson(url, opts?.bypassCache ? 0 : 45_000, Boolean(opts?.bypassCache));
    if (!root) return [];
    const list: NotificationItem[] = arr(root, 'notifications')
      .map((n): NotificationItem | null => {
        if (!n || typeof n !== 'object') return null;
        const title = str(n, 'title');
        if (!title) return null;
        return {
          id: str(n, 'id') || title,
          type: str(n, 'type') || 'RELEASE',
          title,
          message: str(n, 'message'),
          path: str(n, 'path'),
          poster: resolveApiUrl(str(n, 'poster')),
          quality: str(n, 'quality') || 'HD',
          rating: str(n, 'rating'),
          createdAt: num(n, 'createdAt') || Date.now(),
          isNew: Boolean(n.isNew),
        };
      })
      .filter((n): n is NotificationItem => {
        if (!n) return false;
        if (!kidsMode) return true;
        return isKidsContent({
          id: n.id,
          subjectId: '',
          path: n.path,
          title: n.title,
          type: n.type,
          mediaType: n.type,
          typeBadge: n.type,
          quality: n.quality,
          language: '',
          audioLanguage: '',
          country: '',
          year: '',
          releaseDate: '',
          uploadedAtMs: n.createdAt,
          genre: n.message,
          platform: '',
          views: 0,
          rating: n.rating,
          status: '',
          totalEpisodes: 0,
          storyline: n.message,
          description: n.message,
          poster: n.poster,
          rawPoster: n.poster,
          previewImage: n.poster,
          bannerImage: n.poster,
          isAnime: /anime/i.test(`${n.title} ${n.message}`),
          isAdult: false,
          isHindiDubbed: false,
          isUpcoming: false,
          hasResource: true,
          paletteColors: [],
        });
      });
    return list;
  },

  async submitMovieRequest(title: string, type: string, language: string, notes: string): Promise<boolean> {
    try {
      const targetUrl = resolveEndpointUrl('/api/requests');
      const capHttp = getNativeCapacitorHttp();
      if (capHttp && /^https?:\/\//i.test(targetUrl)) {
        const origin = getApiOrigin() || 'https://moviestreambd.fun';
        const res = await capHttp.request({
          method: 'POST',
          url: targetUrl,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Referer: `${origin}/`,
          },
          data: { title, type, language, notes },
          connectTimeout: 12_000,
          readTimeout: 15_000,
        });
        if (res.status < 200 || res.status >= 300) return false;
        const parsed = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
        return Boolean((parsed as Record<string, unknown> | null)?.forwarded);
      }
      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ title, type, language, notes }),
      });
      if (!resp.ok) return false;
      const data = await resp.json();
      return Boolean(data?.forwarded);
    } catch {
      return false;
    }
  },

  async checkForAppUpdate(): Promise<AppUpdateInfo | null> {
    const nativeInfo = await getNativeCapacitorAppInfo().catch(() => null);
    const parseBuildNum = (tagOrVer: string): number => {
      const m = tagOrVer.match(/-r(\d+)$/) || tagOrVer.match(/\.(\d+)$/) || tagOrVer.match(/(\d+)$/);
      return m ? parseInt(m[1], 10) || 0 : 0;
    };
    const versionBuild = nativeInfo?.version ? parseBuildNum(nativeInfo.version) : 0;
    const currentBuild =
      nativeInfo?.build && nativeInfo.build > 0
        ? nativeInfo.build
        : versionBuild > 0
          ? versionBuild
          : APP_BUILD_NUMBER;

    const buildInfoFromTag = (
      tag: string,
      repoSlug: string,
      releaseNotes = '',
      explicitApkUrl = ''
    ): AppUpdateInfo | null => {
      const cleanTag = tag.trim();
      if (!cleanTag) return null;
      const buildNumber = parseBuildNum(cleanTag);
      const apkUrl =
        explicitApkUrl && explicitApkUrl.startsWith('https://')
          ? explicitApkUrl
          : `https://github.com/${repoSlug}/releases/download/${encodeURIComponent(cleanTag)}/MovieStreamBD-latest.apk`;
      return {
        latestTag: cleanTag,
        buildNumber,
        apkUrl: resolveApiUrl(apkUrl),
        releaseNotes: decodeHtmlText(releaseNotes.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 800),
        hasUpdate: buildNumber > currentBuild,
        githubRepo: repoSlug,
      };
    };

    const parseGithubRelease = (raw: unknown, repoSlug: string): AppUpdateInfo | null => {
      if (!raw || typeof raw !== 'object') return null;
      const rel = raw as Record<string, any>;
      if (rel.draft) return null;
      const tag = str(rel, 'tag_name');
      if (!tag) return null;
      const assets = arr(rel, 'assets');
      const apkAsset = assets.find(
        (a: any) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk')
      );
      const apkUrl =
        typeof apkAsset?.browser_download_url === 'string' &&
        apkAsset.browser_download_url.startsWith('https://')
          ? apkAsset.browser_download_url
          : '';
      return buildInfoFromTag(tag, repoSlug, str(rel, 'body'), apkUrl);
    };

    const parseReleasesAtom = (xml: string, repoSlug: string): AppUpdateInfo | null => {
      if (!xml || !xml.includes('<entry>')) return null;
      const entry = xml.split('<entry>')[1]?.split('</entry>')[0] || '';
      if (!entry) return null;
      const linkMatch = entry.match(/\/releases\/tag\/([^"'<\s/?#]+)/i);
      const idMatch = entry.match(/<id>[^<]*\/([^/<\s]+)<\/id>/i);
      const tag = decodeURIComponent((linkMatch?.[1] || idMatch?.[1] || '').trim());
      if (!tag) return null;
      const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
      const notes = contentMatch ? decodeHtmlText(contentMatch[1]) : '';
      return buildInfoFromTag(tag, repoSlug, notes);
    };

    const fetchTextSmart = async (
      url: string,
      accept: string,
      timeoutMs = 7_500
    ): Promise<{ ok: boolean; status: number; text: string; finalUrl: string } | null> => {
      const capHttp = getNativeCapacitorHttp();
      if (capHttp) {
        try {
          const res = await capHttp.request({
            method: 'GET',
            url,
            headers: {
              Accept: accept,
              'User-Agent': 'MovieStreamBD-Android/1.0',
            },
            responseType: 'text',
            connectTimeout: timeoutMs,
            readTimeout: timeoutMs + 2_000,
          });
          const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
          return {
            ok: res.status >= 200 && res.status < 300,
            status: res.status,
            text,
            finalUrl: String((res as { url?: string }).url || url),
          };
        } catch {
          // fall through to browser fetch
        }
      }
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const resp = await fetch(url, {
          headers: { Accept: accept },
          cache: 'no-store',
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));
        const text = await resp.text();
        return { ok: resp.ok, status: resp.status, text, finalUrl: resp.url || url };
      } catch {
        return null;
      }
    };

    const fetchRepoLatest = async (repoSlug: string): Promise<AppUpdateInfo | null> => {
      // 1) GitHub REST API (gives full release notes & exact asset URL when not rate-limited)
      const apiRes = await fetchTextSmart(
        `https://api.github.com/repos/${repoSlug}/releases/latest`,
        'application/vnd.github+json',
        6_500
      );
      if (apiRes?.ok && apiRes.text) {
        try {
          const parsed = parseGithubRelease(JSON.parse(apiRes.text), repoSlug);
          if (parsed) return parsed;
        } catch {
          // fall through to Atom feed
        }
      }

      // 2) Zero-rate-limit GitHub Releases Atom feed (works reliably on mobile CGNAT IPs)
      const atomRes = await fetchTextSmart(
        `https://github.com/${repoSlug}/releases.atom`,
        'application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
        7_500
      );
      if (atomRes?.ok && atomRes.text) {
        const parsedAtom = parseReleasesAtom(atomRes.text, repoSlug);
        if (parsedAtom) return parsedAtom;
      }

      // 3) Zero-rate-limit releases/latest redirect/HTML fallback
      const latestPage = await fetchTextSmart(
        `https://github.com/${repoSlug}/releases/latest`,
        'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        7_500
      );
      if (latestPage?.ok) {
        const urlTag = latestPage.finalUrl.match(/\/releases\/tag\/([^/?#]+)/i)?.[1];
        const htmlTag =
          latestPage.text.match(/property=["']og:url["'][^>]*content=["'][^"']*\/releases\/tag\/([^"'/?#]+)/i)?.[1] ||
          latestPage.text.match(/\/releases\/tag\/(v\d+\.\d+\.\d+(?:-r\d+)?)/i)?.[1];
        const tag = decodeURIComponent((urlTag || htmlTag || '').trim());
        if (tag) {
          const parsedPage = buildInfoFromTag(tag, repoSlug);
          if (parsedPage) return parsedPage;
        }
      }

      return null;
    };

    const candidates: AppUpdateInfo[] = [];
    for (const repoSlug of GITHUB_APK_REPOS) {
      const found = await fetchRepoLatest(repoSlug);
      if (found) {
        candidates.push(found);
        if (found.hasUpdate) break;
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.buildNumber - a.buildNumber);
      return candidates[0];
    }

    const root = await getJson('/api/app-update', 0, true);
    if (!root || !root.update) return null;
    const u = root.update;
    const buildNumber = Math.floor(num(u, 'buildNumber'));
    const breakdownRaw = Array.isArray(u.releaseBreakdown) ? u.releaseBreakdown : [];
    return {
      latestTag: str(u, 'latestTag'),
      buildNumber,
      apkUrl: resolveApiUrl(str(u, 'apkUrl')),
      releaseNotes: str(u, 'releaseNotes'),
      hasUpdate: buildNumber > currentBuild,
      githubRepo: str(u, 'githubRepo') || undefined,
      totalApkDownloads: Number.isFinite(Number(u.totalApkDownloads)) ? Number(u.totalApkDownloads) : undefined,
      latestApkDownloads: Number.isFinite(Number(u.latestApkDownloads)) ? Number(u.latestApkDownloads) : undefined,
      releaseBreakdown: breakdownRaw
        .filter((r: any) => r && typeof r === 'object' && r.tag)
        .map((r: any) => ({
          tag: str(r, 'tag'),
          downloads: Math.max(0, Math.floor(Number(r.downloads || 0))),
          publishedAt: str(r, 'publishedAt'),
        })),
    };
  },

  async getAppReleaseStats(): Promise<{
    ok: boolean;
    githubRepo: string;
    totalApkDownloads: number;
    latestApkDownloads: number;
    latestTag: string;
    releaseBreakdown: Array<{ tag: string; downloads: number; publishedAt: string }>;
  } | null> {
    const root = await getJson('/api/app-stats', 0, true);
    if (!root) return null;
    const breakdownRaw = Array.isArray(root.releaseBreakdown) ? root.releaseBreakdown : [];
    return {
      ok: Boolean(root.ok),
      githubRepo: str(root, 'githubRepo'),
      totalApkDownloads: Math.max(0, Math.floor(Number(root.totalApkDownloads || 0))),
      latestApkDownloads: Math.max(0, Math.floor(Number(root.latestApkDownloads || 0))),
      latestTag: str(root, 'latestTag'),
      releaseBreakdown: breakdownRaw
        .filter((r: any) => r && typeof r === 'object' && r.tag)
        .map((r: any) => ({
          tag: str(r, 'tag'),
          downloads: Math.max(0, Math.floor(Number(r.downloads || 0))),
          publishedAt: str(r, 'publishedAt'),
        })),
    };
  },

  async getRealtimeTrendingTop10(
    lang: string,
    familySafe: boolean,
    kidsMode = false,
    forceLive = true
  ): Promise<{ items: MediaItem[]; updatedAtMs: number }> {
    const effectiveSafe = familySafe || kidsMode;
    const qs = new URLSearchParams();
    if (lang && lang !== 'en') qs.set('lang', lang);
    if (effectiveSafe) qs.set('safe', '1');
    if (forceLive) qs.set('live', '1');

    if (kidsMode) {
      const [animCat, animeCat] = await Promise.all([
        this.getCatalog('/genre/animation', 1, lang, true, true),
        this.getCatalog('/anime', 1, lang, true, true),
      ]);
      const combined = dedupeMedia(
        filterItems([...animCat.items, ...animeCat.items], true, '', true)
      ).slice(0, 10);
      return { items: combined, updatedAtMs: Date.now() };
    }

    const root = await getJson(`/api/movie-api/trending-top10?${qs}`, 0, true);
    const items = root
      ? dedupeMedia(filterItems(arr(root, 'items').map(parseMediaItem).filter((i): i is MediaItem => i !== null), effectiveSafe, '', false)).slice(0, 10)
      : [];
    return {
      items,
      updatedAtMs: num(root || undefined, 'updatedAtMs') || Date.now(),
    };
  },

  subscribeRealtimeTrendingTop10(
    lang: string,
    familySafe: boolean,
    kidsMode: boolean,
    onUpdate: (snap: { items: MediaItem[]; updatedAtMs: number }) => void
  ): () => void {
    const effectiveSafe = familySafe || kidsMode;
    let closed = false;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const runFetch = (liveRefresh = true) => {
      if (closed) return;
      void this.getRealtimeTrendingTop10(lang, familySafe, kidsMode, liveRefresh).then((snap) => {
        if (!closed && snap.items.length > 0) {
          onUpdate(snap);
        }
      });
    };

    const startPolling = () => {
      if (pollTimer || closed) return;
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        runFetch(true);
      }, 25_000);
    };

    const connectSse = () => {
      if (closed || kidsMode || isNativeBundledApp() || typeof EventSource === 'undefined') {
        startPolling();
        return;
      }
      const qs = new URLSearchParams();
      if (lang && lang !== 'en') qs.set('lang', lang);
      if (effectiveSafe) qs.set('safe', '1');
      const url = resolveEndpointUrl(`/api/movie-api/trending-top10/stream?${qs}`);
      try {
        es = new EventSource(url);
        es.addEventListener('top10', (ev: MessageEvent) => {
          if (closed) return;
          try {
            const data = JSON.parse(String(ev.data || '{}'));
            const parsed = dedupeMedia(
              filterItems(
                arr(data, 'items').map(parseMediaItem).filter((i): i is MediaItem => i !== null),
                effectiveSafe,
                '',
                false
              )
            ).slice(0, 10);
            if (parsed.length > 0) {
              onUpdate({
                items: parsed,
                updatedAtMs: num(data, 'updatedAtMs') || Date.now(),
              });
            }
          } catch {
            // ignore malformed SSE packet
          }
        });
        es.onerror = () => {
          if (es) {
            es.close();
            es = null;
          }
          startPolling();
          if (!closed && !reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              connectSse();
            }, 15_000);
          }
        };
      } catch {
        startPolling();
      }
    };

    runFetch(true);
    connectSse();

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        runFetch(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      closed = true;
      if (es) es.close();
      if (pollTimer) clearInterval(pollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  },

  reportTrendingActivity(
    hint: {
      path?: string;
      title?: string;
      subjectId?: string;
      id?: string;
      type?: string;
      mediaType?: string;
      typeBadge?: string;
      quality?: string;
      language?: string;
      audioLanguage?: string;
      country?: string;
      year?: string;
      releaseDate?: string;
      genre?: string;
      platform?: string;
      rating?: string;
      poster?: string;
      isAdult?: boolean;
      isAnime?: boolean;
      isHindiDubbed?: boolean;
    },
    kind: 'view' | 'play' = 'view'
  ): void {
    const cleanPath = (hint.path || '').trim();
    const cleanTitle = (hint.title || '').trim();
    if (!cleanPath && !cleanTitle) return;
    const throttleMap = (globalThis as unknown as { __cvHitSent?: Map<string, number> });
    if (!throttleMap.__cvHitSent) throttleMap.__cvHitSent = new Map();
    const tKey = `${cleanPath || cleanTitle}:${kind}`;
    const now = Date.now();
    const last = throttleMap.__cvHitSent.get(tKey) || 0;
    if (now - last < 12_000) return;
    throttleMap.__cvHitSent.set(tKey, now);

    const url = resolveEndpointUrl('/api/movie-api/trending-top10/hit');
    const payload = JSON.stringify({
      kind,
      path: cleanPath,
      title: cleanTitle,
      subjectId: hint.subjectId || hint.id || '',
      item: hint,
    });

    const capHttp = getNativeCapacitorHttp();
    if (capHttp && /^https?:\/\//i.test(url)) {
      void capHttp
        .request({
          method: 'POST',
          url,
          headers: { 'Content-Type': 'application/json' },
          data: payload,
          connectTimeout: 5000,
          readTimeout: 5000,
        })
        .catch(() => {});
      return;
    }

    if (typeof fetch === 'function') {
      void fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  },
};
