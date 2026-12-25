import {
  canonicalTitleKey,
  decodeHtmlText,
  deprioritizeNollywood,
  exactTitleKey,
  getNativeCapacitorHttp,
  isNollywoodItem,
  isNollywoodSection,
  type NativeCapacitorHttpPlugin,
} from './contentRules';

const MOVIEBOX_HOSTS = [
  'https://h5-api.aoneroom.com',
  'https://moviebox01.com',
  'https://movie-box.co',
];
const SPORT_HOSTS = [
  'https://h5-sport-api.aoneroom.com',
  'https://h5-api.aoneroom.com',
];

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const REFERER_HOME = 'https://moviebox01.com/';
const REFERER_PLAYER = 'https://movie-box.co/';
const LOCAL_PROXY_BASE = 'http://127.0.0.1:47821';

let cachedBearerToken = '';
let bearerTokenFetchedAt = 0;
let bearerTokenInflight: Promise<string> | null = null;
const TOKEN_TTL_MS = 10 * 60_000;
let localProxyReady = false;
let localProxyProbePromise: Promise<boolean> | null = null;

async function isLocalRefererProxyReady(): Promise<boolean> {
  if (localProxyReady) return true;
  if (localProxyProbePromise) return localProxyProbePromise;

  localProxyProbePromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 700);
      const resp = await fetch(`${LOCAL_PROXY_BASE}/ping`, { signal: ctrl.signal }).finally(() =>
        clearTimeout(timer)
      );
      if (resp.ok) {
        localProxyReady = true;
      }
    } catch {
      // Keep localProxyReady = false so future playback attempts can retry after LocalMediaProxy finishes binding
    } finally {
      localProxyProbePromise = null;
    }
    return localProxyReady;
  })();

  return localProxyProbePromise;
}

function md5Hex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const words: number[] = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | (utf8[i] << ((i % 4) * 8));
  }
  const bitLen = utf8.length * 8;
  words[bitLen >> 5] = (words[bitLen >> 5] || 0) | (0x80 << (bitLen % 32));
  const lenWords = (((bitLen + 64) >>> 9) << 4) + 16;
  while (words.length < lenWords) words.push(0);
  words[lenWords - 2] = bitLen & 0xffffffff;
  words[lenWords - 1] = 0;

  const add = (x: number, y: number) => (x + y) | 0;
  const rotl = (x: number, c: number) => (x << c) | (x >>> (32 - c));
  const cmn = (q: number, a: number, b: number, x: number, s: number, t: number) =>
    add(rotl(add(add(a, q), add(x, t)), s), b);
  const ff = (a: number, b: number, c: number, d: number, x: number, s: number, t: number) =>
    cmn((b & c) | (~b & d), a, b, x, s, t);
  const gg = (a: number, b: number, c: number, d: number, x: number, s: number, t: number) =>
    cmn((b & d) | (c & ~d), a, b, x, s, t);
  const hh = (a: number, b: number, c: number, d: number, x: number, s: number, t: number) =>
    cmn(b ^ c ^ d, a, b, x, s, t);
  const ii = (a: number, b: number, c: number, d: number, x: number, s: number, t: number) =>
    cmn(c ^ (b | ~d), a, b, x, s, t);

  let a = 1732584193;
  let b = -271733879;
  let c = -1732584194;
  let d = 271733878;

  for (let i = 0; i < words.length; i += 16) {
    const oa = a;
    const ob = b;
    const oc = c;
    const od = d;

    a = ff(a, b, c, d, words[i + 0], 7, -680876936);
    d = ff(d, a, b, c, words[i + 1], 12, -389564586);
    c = ff(c, d, a, b, words[i + 2], 17, 606105819);
    b = ff(b, c, d, a, words[i + 3], 22, -1044525330);
    a = ff(a, b, c, d, words[i + 4], 7, -176418897);
    d = ff(d, a, b, c, words[i + 5], 12, 1200080426);
    c = ff(c, d, a, b, words[i + 6], 17, -1473231341);
    b = ff(b, c, d, a, words[i + 7], 22, -45705983);
    a = ff(a, b, c, d, words[i + 8], 7, 1770035416);
    d = ff(d, a, b, c, words[i + 9], 12, -1958414417);
    c = ff(c, d, a, b, words[i + 10], 17, -42063);
    b = ff(b, c, d, a, words[i + 11], 22, -1990404162);
    a = ff(a, b, c, d, words[i + 12], 7, 1804603682);
    d = ff(d, a, b, c, words[i + 13], 12, -40341101);
    c = ff(c, d, a, b, words[i + 14], 17, -1502002290);
    b = ff(b, c, d, a, words[i + 15], 22, 1236535329);

    a = gg(a, b, c, d, words[i + 1], 5, -165796510);
    d = gg(d, a, b, c, words[i + 6], 9, -1069501632);
    c = gg(c, d, a, b, words[i + 11], 14, 643717713);
    b = gg(b, c, d, a, words[i + 0], 20, -373897302);
    a = gg(a, b, c, d, words[i + 5], 5, -701558691);
    d = gg(d, a, b, c, words[i + 10], 9, 38016083);
    c = gg(c, d, a, b, words[i + 15], 14, -660478335);
    b = gg(b, c, d, a, words[i + 4], 20, -405537848);
    a = gg(a, b, c, d, words[i + 9], 5, 568446438);
    d = gg(d, a, b, c, words[i + 14], 9, -1019803690);
    c = gg(c, d, a, b, words[i + 3], 14, -187363961);
    b = gg(b, c, d, a, words[i + 8], 20, 1163531501);
    a = gg(a, b, c, d, words[i + 13], 5, -1444681467);
    d = gg(d, a, b, c, words[i + 2], 9, -51403784);
    c = gg(c, d, a, b, words[i + 7], 14, 1735328473);
    b = gg(b, c, d, a, words[i + 12], 20, -1926607734);

    a = hh(a, b, c, d, words[i + 5], 4, -378558);
    d = hh(d, a, b, c, words[i + 8], 11, -2022574463);
    c = hh(c, d, a, b, words[i + 11], 16, 1839030562);
    b = hh(b, c, d, a, words[i + 14], 23, -35309556);
    a = hh(a, b, c, d, words[i + 1], 4, -1530992060);
    d = hh(d, a, b, c, words[i + 4], 11, 1272893353);
    c = hh(c, d, a, b, words[i + 7], 16, -155497632);
    b = hh(b, c, d, a, words[i + 10], 23, -1094730640);
    a = hh(a, b, c, d, words[i + 13], 4, 681279174);
    d = hh(d, a, b, c, words[i + 0], 11, -358537222);
    c = hh(c, d, a, b, words[i + 3], 16, -722521979);
    b = hh(b, c, d, a, words[i + 6], 23, 76029189);
    a = hh(a, b, c, d, words[i + 9], 4, -640364487);
    d = hh(d, a, b, c, words[i + 12], 11, -421815835);
    c = hh(c, d, a, b, words[i + 15], 16, 530742520);
    b = hh(b, c, d, a, words[i + 2], 23, -995338651);

    a = ii(a, b, c, d, words[i + 0], 6, -198630844);
    d = ii(d, a, b, c, words[i + 7], 10, 1126891415);
    c = ii(c, d, a, b, words[i + 14], 15, -1416354905);
    b = ii(b, c, d, a, words[i + 5], 21, -57434055);
    a = ii(a, b, c, d, words[i + 12], 6, 1700485571);
    d = ii(d, a, b, c, words[i + 3], 10, -1894986606);
    c = ii(c, d, a, b, words[i + 10], 15, -1051523);
    b = ii(b, c, d, a, words[i + 1], 21, -2054922799);
    a = ii(a, b, c, d, words[i + 8], 6, 1873313359);
    d = ii(d, a, b, c, words[i + 15], 10, -30611744);
    c = ii(c, d, a, b, words[i + 6], 15, -1560198380);
    b = ii(b, c, d, a, words[i + 13], 21, 1309151649);
    a = ii(a, b, c, d, words[i + 4], 6, -145523070);
    d = ii(d, a, b, c, words[i + 11], 10, -1120210379);
    c = ii(c, d, a, b, words[i + 2], 15, 718787259);
    b = ii(b, c, d, a, words[i + 9], 21, -343485551);

    a = add(a, oa);
    b = add(b, ob);
    c = add(c, oc);
    d = add(d, od);
  }

  const hex = (n: number) => {
    let out = '';
    for (let j = 0; j < 4; j++) {
      out += ((n >> (j * 8 + 4)) & 0xf).toString(16) + ((n >> (j * 8)) & 0xf).toString(16);
    }
    return out;
  };
  return hex(a) + hex(b) + hex(c) + hex(d);
}

function buildClientToken(): string {
  const ts = Math.floor(Date.now() / 1000);
  const rev = String(ts).split('').reverse().join('');
  return `${ts},${md5Hex(rev)}`;
}

function captureToken(headers?: Record<string, string>) {
  if (!headers) return;
  for (const [k, v] of Object.entries(headers)) {
    const low = k.toLowerCase();
    if (low === 'x-user' && v) {
      try {
        const parsed = JSON.parse(v) as { token?: string };
        if (parsed?.token) {
          cachedBearerToken = parsed.token.trim();
          bearerTokenFetchedAt = Date.now();
        }
      } catch {
        // ignore
      }
    } else if (low === 'set-cookie' && v) {
      const m = v.match(/(?:^|[,;\s])token=([^;\s]+)/i);
      if (m?.[1]) {
        cachedBearerToken = m[1].trim();
        bearerTokenFetchedAt = Date.now();
      }
    }
  }
}

async function ensureNativeBearerToken(
  capHttp: NativeCapacitorHttpPlugin,
  forceRefresh = false
): Promise<string> {
  if (!forceRefresh && cachedBearerToken && Date.now() - bearerTokenFetchedAt < TOKEN_TTL_MS) {
    return cachedBearerToken;
  }
  if (forceRefresh) {
    cachedBearerToken = '';
    bearerTokenFetchedAt = 0;
  }
  if (bearerTokenInflight) return bearerTokenInflight;

  bearerTokenInflight = (async () => {
    for (const host of MOVIEBOX_HOSTS) {
      try {
        const res = await capHttp.request({
          method: 'GET',
          url: `${host}/wefeed-h5api-bff/home?host=movie-box.co`,
          headers: {
            'User-Agent': UA,
            Accept: 'application/json',
            Referer: REFERER_HOME,
            'X-Client-Info': '{"timezone":"Asia/Dhaka"}',
            'X-Client-Token': buildClientToken(),
            'X-Vip-Restrict': '0',
            'X-No-High-Risk-Restrict': '1',
            'X-Request-Lang': 'en',
          },
          connectTimeout: 7_000,
          readTimeout: 9_000,
        });
        captureToken(res.headers);
        if (cachedBearerToken) return cachedBearerToken;
      } catch {
        // try next host
      }
    }
    return cachedBearerToken;
  })().finally(() => {
    bearerTokenInflight = null;
  });

  return bearerTokenInflight;
}

async function mbNativeCall(
  capHttp: NativeCapacitorHttpPlugin,
  endpoint: string,
  opts?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; lang?: string; referer?: string }
): Promise<any | null> {
  const method = opts?.method || 'GET';
  const isHomeEndpoint = endpoint.startsWith('/wefeed-h5api-bff/home');

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!isHomeEndpoint) {
      await ensureNativeBearerToken(capHttp, attempt > 0);
    }
    let needTokenRetry = false;
    for (const host of MOVIEBOX_HOSTS) {
      try {
        const headers: Record<string, string> = {
          'User-Agent': UA,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Referer: opts?.referer || REFERER_HOME,
          'X-Client-Info': '{"timezone":"Asia/Dhaka"}',
          'X-Vip-Restrict': '0',
          'X-No-High-Risk-Restrict': '1',
          'X-Request-Lang': opts?.lang || 'en',
          'x-fetc-url': 'h5sec\u00a0',
          'x-fetch-thief': 'everyday\u00a0',
        };
        if (!isHomeEndpoint && cachedBearerToken) {
          headers.Authorization = `Bearer ${cachedBearerToken}`;
        } else {
          headers['X-Client-Token'] = buildClientToken();
        }
        const res = await capHttp.request({
          method,
          url: `${host}${endpoint}`,
          headers,
          data: method === 'POST' ? opts?.body || {} : undefined,
          connectTimeout: 8_000,
          readTimeout: 10_000,
        });
        captureToken(res.headers);

        if (res.status < 200 || (res.status >= 300 && res.status !== 400 && res.status !== 401)) {
          continue;
        }
        const json = (typeof res.data === 'string' ? JSON.parse(res.data) : res.data) as any;
        const invalidToken =
          res.status === 401 ||
          (json?.code === 400 && /invalid\s*token/i.test(String(json?.message || '')));
        if (invalidToken) {
          cachedBearerToken = '';
          bearerTokenFetchedAt = 0;
          if (attempt === 0) {
            needTokenRetry = true;
            break;
          }
          continue;
        }
        if (res.status >= 200 && res.status < 300 && json?.code === 0 && json.data !== undefined) {
          return json.data;
        }
      } catch {
        // try next host
      }
    }
    if (!needTokenRetry) break;
  }
  return null;
}

function parseMbPath(rawPath: string): { subjectId: string; detailPath: string } | null {
  const p = String(rawPath || '').trim();
  const m1 = p.match(/^\/mb\/([^/?#]+)--(\d{5,})$/i);
  if (m1) return { detailPath: m1[1], subjectId: m1[2] };
  const m2 = p.match(/(\d{10,})$/);
  if (m2) {
    const slug = p.replace(/^\/(?:mb|movies|detail)\//, '').replace(/--\d+$/, '').split('?')[0];
    return { detailPath: slug || 'title', subjectId: m2[1] };
  }
  return null;
}

const nativeCoverUploadMsByPath = new Map<string, number>();

function rankNativeUpdatesByRealRecency(items: any[], limit = 24): any[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const now = Date.now();
  const dayMs = 24 * 3600_000;
  const maxFutureMs = now + dayMs;
  const freshCutoffMs = now - 72 * 3600_000;
  const currentYear = new Date(now).getUTCFullYear();

  const scored: Array<{
    item: any;
    effectiveMs: number;
    clampedReleaseMs: number;
    recentYear: number;
    isMovie: boolean;
  }> = [];

  for (const item of items) {
    if (!item || !item.title || item.hasResource === false || item.isUpcoming) continue;
    const rawCoverMs = nativeCoverUploadMsByPath.get(String(item.path || '')) || 0;
    const coverMs = rawCoverMs > 0 && rawCoverMs <= maxFutureMs ? Math.min(rawCoverMs, now) : 0;
    const releaseTs = item.releaseDate ? Date.parse(String(item.releaseDate)) : NaN;
    const isFutureRelease = Number.isFinite(releaseTs) && releaseTs > maxFutureMs;
    if (isFutureRelease && coverMs < freshCutoffMs) continue;

    const clampedReleaseMs = Number.isFinite(releaseTs) && !isFutureRelease ? Math.min(releaseTs, now) : 0;
    const effectiveMs = Math.max(coverMs, clampedReleaseMs);
    const numericYear = Number(item.year || 0);
    const recentYear = !isFutureRelease && Number.isFinite(numericYear) && numericYear >= currentYear - 1 ? 1 : 0;

    scored.push({
      item: effectiveMs > 0 && (isFutureRelease || effectiveMs > Number(item.uploadedAtMs || 0))
        ? { ...item, uploadedAtMs: effectiveMs }
        : item,
      effectiveMs,
      clampedReleaseMs,
      recentYear,
      isMovie: item.type === 'movie',
    });
  }

  scored.sort(
    (a, b) =>
      Math.floor(b.effectiveMs / dayMs) - Math.floor(a.effectiveMs / dayMs) ||
      b.recentYear - a.recentYear ||
      b.clampedReleaseMs - a.clampedReleaseMs ||
      b.effectiveMs - a.effectiveMs
  );

  const movies = scored.filter((s) => s.isMovie).map((s) => s.item);
  const others = scored.filter((s) => !s.isMovie).map((s) => s.item);
  const mixed: any[] = [];
  let mi = 0;
  let oi = 0;
  while (mixed.length < limit && (mi < movies.length || oi < others.length)) {
    if (mi < movies.length) mixed.push(movies[mi++]);
    if (mixed.length < limit && oi < others.length) mixed.push(others[oi++]);
  }
  return mixed.length > 0 ? mixed : items.slice(0, limit);
}

function normalizeSubject(sub: any, bannerOverride = ''): Record<string, any> | null {
  if (!sub || typeof sub !== 'object') return null;
  const subjectId = String(sub.subjectId || sub.id || '').trim();
  const title = decodeHtmlText(String(sub.title || sub.name || '')).trim();
  if (!title || !subjectId || subjectId === '0' || !/^\d{4,}$/.test(subjectId)) return null;
  const detailPath = String(sub.detailPath || '').trim() || `title-${subjectId}`;
  const path = `/mb/${detailPath}--${subjectId}`;
  const sType = Number(sub.subjectType || 1);
  const genre = String(sub.genre || '').trim();
  const isAnime = sType === 6 || /\banime\b/i.test(`${title} ${genre}`);
  const isSeries = !isAnime && (sType === 2 || sType === 7 || Number(sub.season || 0) > 0);
  const type = isAnime ? 'anime' : isSeries ? 'series' : 'movie';
  const coverUrl = String(sub.cover?.url || sub.cover?.thumbnail || sub.image?.url || bannerOverride || '')
    .trim()
    .replace(/^http:\/\//i, 'https://');
  const coverDateMatch = coverUrl.match(/\/(?:image|media\/vone)\/(20\d{2})\/(\d{2})\/(\d{2})\//);
  if (coverDateMatch) {
    const coverTs = Date.UTC(Number(coverDateMatch[1]), Number(coverDateMatch[2]) - 1, Number(coverDateMatch[3]), 0, 0, 0);
    if (Number.isFinite(coverTs) && coverTs > 0) {
      nativeCoverUploadMsByPath.set(path, coverTs);
      if (nativeCoverUploadMsByPath.size > 4000) {
        const oldest = nativeCoverUploadMsByPath.keys().next().value;
        if (oldest !== undefined) nativeCoverUploadMsByPath.delete(oldest);
      }
    }
  }
  const releaseDate = String(sub.releaseDate || '').trim();
  const yearMatch = releaseDate.match(/(19\d{2}|20\d{2})/) || title.match(/\((19\d{2}|20\d{2})\)/);
  const country = String(sub.countryName || '').trim() || 'International';
  const dubs = Array.isArray(sub.dubs) ? sub.dubs : [];
  const isHindiDubbed =
    /\bhindi\b/i.test(title) || dubs.some((d: any) => /\bhindi\b/i.test(String(d?.lanName || '')));
  const isAdult =
    Boolean(sub.isPornographic) ||
    /(?:\b(?:adult|erotic|xxx|porn|softcore|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|uncut|unrated|nymphomaniac|obscene|lust\s+stories|gabriel'?s\s+inferno)\b|\b(?:sex|sexy)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i.test(
      `${title} ${genre}`
    );
  return {
    id: subjectId,
    subjectId,
    path,
    title,
    type,
    mediaType: type,
    typeBadge: sType === 7 ? 'Short Drama' : isAnime ? 'Anime' : isSeries ? 'Series' : 'Movie',
    quality: '1080p',
    language: dubs.find((d: any) => !d?.original && d?.lanName)?.lanName || (isHindiDubbed ? 'Hindi' : 'English'),
    audioLanguage: isHindiDubbed ? 'Hindi' : 'Original',
    country: country === 'Korea' ? 'South Korea' : country,
    year: yearMatch ? yearMatch[1] : '2026',
    releaseDate,
    uploadedAtMs: releaseDate ? Date.parse(releaseDate) || 0 : 0,
    genre: genre || (isSeries ? 'Drama' : 'Action'),
    platform: isAnime ? 'Crunchyroll' : country === 'Bangladesh' ? 'Chorki' : country === 'India' ? 'Zee5' : 'MovieStreamBD',
    views: Number(sub.imdbRatingCount || 0) * 100 || 50_000,
    rating: sub.imdbRatingValue && String(sub.imdbRatingValue) !== '0' ? String(sub.imdbRatingValue).trim() : '',
    status: isSeries ? 'Series' : 'Released',
    totalEpisodes: Number(sub.season || 0) > 0 ? 12 : 0,
    storyline: decodeHtmlText(String(sub.description || sub.postTitle || '')).trim(),
    poster: coverUrl,
    rawPoster: coverUrl,
    previewImage: coverUrl,
    bannerImage: String(bannerOverride || sub.stills?.[0]?.url || coverUrl).replace(/^http:\/\//i, 'https://'),
    isAnime,
    isAdult,
    isHindiDubbed,
    hasResource: sub.hasResource !== false,
  };
}

async function resolveTargetNative(
  capHttp: NativeCapacitorHttpPlugin,
  path: string,
  title: string
): Promise<{ subjectId: string; detailPath: string } | null> {
  const direct = parseMbPath(path);
  if (direct) return direct;
  const cleanTitle = decodeHtmlText(String(title || ''))
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ')
    .replace(/\b(?:s|season)\s*0*\d+(?:\s*(?:ep|episode)\s*0*\d+)?\b/gi, ' ')
    .replace(/\b(?:hindi\s*dubbed?|bangla\s*dubbed?|dual\s*audio|uncut|unrated|full\s*hd|hdrip|web-?dl|18\+)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanTitle.length < 2) return null;
  const data = await mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/search', {
    method: 'POST',
    body: { keyword: cleanTitle, page: 1, perPage: 10, subjectType: 0 },
  });
  const items = Array.isArray(data?.items) ? data.items : [];
  if (items.length === 0) return null;
  const targetExact = exactTitleKey(cleanTitle);
  const targetCanon = canonicalTitleKey(cleanTitle);
  const targetYearMatch = String(title || '').match(/\b(19\d{2}|20\d{2})\b/);
  const targetYear = targetYearMatch ? targetYearMatch[1] : '';
  const targetTokens = new Set(
    targetCanon
      .replace(/\|[sp]\d+/g, ' ')
      .replace(/\|\d{4}/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );

  const scored = items
    .map((cand: any) => {
      const cTitle = String(cand?.title || cand?.name || '');
      if (!cTitle) return null;
      const cExact = exactTitleKey(cTitle);
      const cCanon = canonicalTitleKey(cTitle);
      const cYearMatch = `${cand?.releaseDate || ''} ${cTitle}`.match(/\b(19\d{2}|20\d{2})\b/);
      const cYear = cYearMatch ? cYearMatch[1] : '';

      const isExact = cExact === targetExact && Boolean(targetExact);
      const isCanon = cCanon === targetCanon && Boolean(targetCanon);
      const yearMismatch = Boolean(targetYear && cYear && Math.abs(Number(targetYear) - Number(cYear)) > 1);
      if (yearMismatch && !isExact) return null;

      const cTokens = new Set(
        cCanon
          .replace(/\|[sp]\d+/g, ' ')
          .replace(/\|\d{4}/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 2)
      );
      let shared = 0;
      for (const tok of targetTokens) {
        if (cTokens.has(tok)) shared += 1;
      }
      const overlap = targetTokens.size > 0 ? shared / Math.max(targetTokens.size, cTokens.size) : 0;

      if (!isExact && !isCanon && (overlap < 0.85 || shared < 2)) {
        return null;
      }
      const score =
        (isExact ? 100 : 0) +
        (isCanon ? 80 : 0) +
        (targetYear && cYear === targetYear ? 20 : 0) +
        Math.round(overlap * 40) +
        (cand?.hasResource !== false ? 5 : 0);
      return { cand, score };
    })
    .filter((entry: { cand: any; score: number } | null): entry is { cand: any; score: number } => entry !== null)
    .sort((a: { score: number }, b: { score: number }) => b.score - a.score);

  const best = scored[0]?.cand;
  if (!best?.subjectId) return null;
  return {
    subjectId: String(best.subjectId),
    detailPath: String(best.detailPath || `title-${best.subjectId}`),
  };
}

async function wrapPlayableMediaUrl(rawUrl: string, kind: 'proxy' | 'hls' = 'proxy'): Promise<string> {
  const clean = String(rawUrl || '').trim().replace(/^http:\/\//i, 'https://');
  if (!clean) return '';
  if (
    /hakunaymatata\.com|aoneroom\.com|moviebox\d*\.com|movie-box\.co|aisports\.(?:cc|mobi)/i.test(clean) &&
    (await isLocalRefererProxyReady())
  ) {
    return `${LOCAL_PROXY_BASE}/${kind}?u=${encodeURIComponent(clean)}`;
  }
  return clean;
}

export async function handleNativeMovieApiFallback(
  pathAndQuery: string
): Promise<Record<string, any> | null> {
  const capHttp = getNativeCapacitorHttp();
  if (!capHttp) return null;

  const u = new URL(pathAndQuery, 'https://localhost');
  const pathname = u.pathname;
  const sp = u.searchParams;

  if (pathname === '/api/movie-api/details') {
    const target = await resolveTargetNative(capHttp, sp.get('path') || '', sp.get('title') || '');
    if (!target) return null;
    const data = await mbNativeCall(
      capHttp,
      `/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(target.detailPath)}&subjectId=${encodeURIComponent(target.subjectId)}`
    );
    if (!data?.subject) return null;
    const norm = normalizeSubject(data.subject);
    if (!norm) return null;

    const seasonsRaw = Array.isArray(data.resource?.seasons) ? data.resource.seasons : [];
    const episodes: any[] = [];
    if (seasonsRaw.length > 0) {
      for (const seObj of seasonsRaw) {
        const seNum = Number(seObj?.se ?? 0);
        const maxEp = Math.max(1, Math.min(200, Number(seObj?.maxEp ?? 1)));
        if (seNum === 0) {
          episodes.push({
            label: `${norm.title} (HD)`,
            number: 1,
            seasonNumber: 0,
            episodeNumber: 0,
            thumbnail: norm.poster,
            kind: 'Feature Film',
            sources: [],
          });
        } else {
          for (let ep = 1; ep <= maxEp; ep++) {
            episodes.push({
              label: seasonsRaw.length > 1 ? `S${seNum} · Ep ${ep}` : `Episode ${ep}`,
              number: episodes.length + 1,
              seasonNumber: seNum,
              episodeNumber: ep,
              thumbnail: norm.poster,
              kind: `Season ${seNum} · Episode ${ep}`,
              sources: [],
            });
          }
        }
      }
    } else if (norm.type === 'movie') {
      episodes.push({
        label: `${norm.title} (HD)`,
        number: 1,
        seasonNumber: 0,
        episodeNumber: 0,
        thumbnail: norm.poster,
        kind: 'Feature Film',
        sources: [],
      });
    }

    const dubs = (Array.isArray(data.subject.dubs) ? data.subject.dubs : [])
      .filter((d: any) => d?.subjectId && d?.lanName)
      .map((d: any) => ({
        language: decodeHtmlText(String(d.lanName)),
        label: decodeHtmlText(String(d.lanName)),
        path: `/mb/${String(d.detailPath || target.detailPath)}--${String(d.subjectId)}`,
      }));

    const stars = (Array.isArray(data.stars) ? data.stars : [])
      .filter((s: any) => s?.name)
      .map((s: any) => ({
        staffId: String(s.staffId || ''),
        name: decodeHtmlText(String(s.name)),
        role: decodeHtmlText(String(s.character || (s.staffType === 2 ? 'Director' : 'Cast'))),
        avatar: String(s.avatarUrl || '').replace(/^http:\/\//i, 'https://'),
      }));

    return { ok: true, detail: { ...norm, episodes, dubs, staff: stars } };
  }

  if (pathname === '/api/movie-api/stream') {
    const target = await resolveTargetNative(capHttp, sp.get('path') || '', sp.get('title') || '');
    if (!target) return null;
    const se = Number(sp.get('se') || '0') || 0;
    const ep = Number(sp.get('ep') || '0') || 0;
    const referer = `${REFERER_PLAYER}movies/${encodeURIComponent(target.detailPath)}?id=${encodeURIComponent(target.subjectId)}`;

    const tryDownload = (sIdx: number, eIdx: number) =>
      mbNativeCall(
        capHttp,
        `/wefeed-h5api-bff/subject/download?subjectId=${encodeURIComponent(target.subjectId)}&se=${sIdx}&ep=${eIdx}&detailPath=${encodeURIComponent(target.detailPath)}`,
        { referer }
      );

    const tryPlay = (sIdx: number, eIdx: number) =>
      mbNativeCall(
        capHttp,
        `/wefeed-h5api-bff/subject/play?subjectId=${encodeURIComponent(target.subjectId)}&se=${sIdx}&ep=${eIdx}&detailPath=${encodeURIComponent(target.detailPath)}&streamSignType=1`,
        { referer }
      );

    const isDeprecationClip = (st: any): boolean => {
      const u = String(st?.url || '').trim();
      if (!u) return false;
      if (/80da52722ee7de7a4303290af6783424/i.test(u)) return true;
      if (
        /macdn\.aoneroom\.com\/other\//i.test(u) &&
        Number(st?.size || 0) <= 2_000_000 &&
        Number(st?.duration || 0) > 0 &&
        Number(st?.duration || 0) <= 30 &&
        (!st?.resolution || Number(st?.resolution) === 0)
      ) {
        return true;
      }
      return false;
    };

    const extractPlayable = (d: any) =>
      (Array.isArray(d?.downloads) ? d.downloads : []).filter((st: any) => {
        const u = String(st?.url || '').trim();
        return /^https?:\/\//i.test(u) && !isDeprecationClip(st);
      });

    let dlData = await tryDownload(se, se === 0 ? 0 : ep);
    let rawStreams = extractPlayable(dlData);
    if (rawStreams.length === 0 && se === 0) {
      const altDl = await tryDownload(1, 1);
      const altPlayable = extractPlayable(altDl);
      if (altPlayable.length > 0 || !dlData) {
        dlData = altDl;
        rawStreams = altPlayable;
      }
    } else if (rawStreams.length === 0 && se === 1 && ep === 1) {
      const altDl = await tryDownload(0, 0);
      const altPlayable = extractPlayable(altDl);
      if (altPlayable.length > 0 || !dlData) {
        dlData = altDl;
        rawStreams = altPlayable;
      }
    }

    let rawCaptions: any[] = Array.isArray(dlData?.captions) ? dlData.captions : [];

    if (rawStreams.length === 0) {
      let playData = await tryPlay(se, se === 0 ? 0 : ep);
      if ((!playData?.streams || playData.streams.length === 0) && se === 0) {
        playData = await tryPlay(1, 1);
      } else if ((!playData?.streams || playData.streams.length === 0) && se === 1 && ep === 1) {
        playData = await tryPlay(0, 0);
      }
      rawStreams = (Array.isArray(playData?.streams) ? playData.streams : []).filter(
        (st: any) => /^https?:\/\//i.test(String(st?.url || '').trim()) && !isDeprecationClip(st)
      );
    }

    if (rawStreams.length === 0) return null;

    const sources = await Promise.all(
      rawStreams.map(async (st: any) => {
        const directUrl = String(st?.url || '').trim().replace(/^http:\/\//i, 'https://');
        if (!directUrl) return null;
        const isHls =
          String(st?.format || '').toLowerCase() === 'hls' ||
          directUrl.toLowerCase().includes('.m3u8');
        const playable = await wrapPlayableMediaUrl(directUrl, isHls ? 'hls' : 'proxy');
        const resStr = String(st.resolutions || st.resolution || '720').trim();
        const qLabel = /^\d+$/.test(resStr) ? `${resStr}p` : resStr;
        return {
          id: String(st.id || qLabel),
          url: playable,
          proxyUrl: playable,
          directUrl,
          downloadUrl: isHls ? '' : playable,
          quality: qLabel,
          provider: `MovieStreamBD CDN (${qLabel})`,
          type: isHls ? 'application/x-mpegURL' : 'video/mp4',
          format: String(st.format || (isHls ? 'HLS' : 'MP4')),
          mime: isHls ? 'application/x-mpegURL' : 'video/mp4',
          sizeBytes: Number(st.size || 0) || 0,
          serverOk: true,
          autoFast: true,
        };
      })
    );
    const validSources = sources
      .filter((s): s is NonNullable<typeof s> => s !== null)
      .sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0));

    if (rawCaptions.length === 0) {
      const firstId = String(rawStreams[0]?.id || '');
      if (firstId) {
        const capData = await mbNativeCall(
          capHttp,
          `/wefeed-h5api-bff/subject/caption?format=MP4&id=${encodeURIComponent(firstId)}&subjectId=${encodeURIComponent(target.subjectId)}&detailPath=${encodeURIComponent(target.detailPath)}`,
          { referer }
        );
        rawCaptions = Array.isArray(capData?.captions) ? capData.captions : [];
      }
    }

    const subtitles: any[] = [];
    for (const c of rawCaptions) {
      const subUrl = String(c?.url || '').trim();
      if (!subUrl) continue;
      subtitles.push({
        url: await wrapPlayableMediaUrl(subUrl, 'proxy'),
        label: decodeHtmlText(String(c.lanName || c.lan || 'Subtitle')),
        language: String(c.lan || 'en'),
      });
    }
    return { ok: true, sources: validSources, downloads: validSources, subtitles };
  }

  const dedupeNorm = (items: Record<string, any>[]) => {
    const seen = new Set<string>();
    return items.filter((it) => {
      const k = String(it?.subjectId || it?.path || '').trim();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  const mbFilterList = async (body: Record<string, unknown>, lang = 'en') => {
    const data = await mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/filter', {
      method: 'POST',
      body,
      lang,
    });
    const raw = Array.isArray(data?.items) ? data.items : [];
    const items = dedupeNorm(raw.map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
    const totalCount = Number(data?.pager?.totalCount || items.length);
    const hasMore = Boolean(data?.pager?.hasMore);
    return { items, totalCount, hasMore };
  };

  const mbSearchList = async (keyword: string, page: number, perPage: number, subjectType: number, lang = 'en') => {
    const data = await mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/search', {
      method: 'POST',
      body: { keyword, page, perPage, subjectType },
      lang,
    });
    const raw = Array.isArray(data?.items) ? data.items : [];
    const items = dedupeNorm(raw.map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
    const totalCount = Number(data?.pager?.totalCount || items.length);
    const hasMore = Boolean(data?.pager?.hasMore);
    return { items, totalCount, hasMore };
  };

  const isMidnightCat = (cat: string) =>
    ['/midnight', '/web/midnight', '/adult18plus', '/adult', '/18+', '/hot', '/genre/adult', '/genre/erotic', '/genre/hot'].includes(
      cat.toLowerCase()
    );

  const mbMidnightCatalog = async (
    catLower: string,
    page: number,
    mbSort = 'Latest',
    lang = 'en',
    extraFilter?: { country?: string; year?: string; classify?: string }
  ) => {
    const baseBody: Record<string, unknown> = { page, channelId: 0, sort: mbSort };
    if (extraFilter?.country) baseBody.country = extraFilter.country;
    if (extraFilter?.year) baseBody.year = extraFilter.year;
    if (extraFilter?.classify) baseBody.classify = extraFilter.classify;

    if (catLower === '/genre/hot' || catLower === '/hot') {
      const r = await mbFilterList({ ...baseBody, perPage: 36, genre: 'Hot' }, lang);
      return {
        items: dedupeNorm(r.items.map((i) => ({ ...i, isAdult: true }))),
        totalCount: r.hasMore ? Math.max(480, page * 36 + 36) : Math.max(r.items.length, (page - 1) * 36 + r.items.length),
        hasMore: r.hasMore,
      };
    }
    if (catLower === '/genre/erotic') {
      const r = await mbFilterList({ ...baseBody, perPage: 36, genre: 'Erotic' }, lang);
      return {
        items: dedupeNorm(r.items.map((i) => ({ ...i, isAdult: true }))),
        totalCount: r.hasMore ? Math.max(540, page * 36 + 36) : Math.max(r.items.length, (page - 1) * 36 + r.items.length),
        hasMore: r.hasMore,
      };
    }

    const calls = [
      mbFilterList({ ...baseBody, perPage: 24, genre: 'Erotic' }, lang),
      mbFilterList({ ...baseBody, perPage: 24, genre: 'Hot' }, lang),
      mbFilterList({ ...baseBody, perPage: 24, genre: 'Adult' }, lang),
    ];
    if (page === 1 && !extraFilter?.country && !extraFilter?.year && !extraFilter?.classify) {
      calls.push(mbFilterList({ page: 1, perPage: 24, channelId: 0, genre: 'Adult', sort: 'ForYou' }, lang));
    }
    const [eroticRes, hotRes, adultRes, adultForYouRes] = await Promise.all(calls);
    const mergedRaw: Record<string, any>[] = [];
    const maxLen = Math.max(
      eroticRes?.items.length || 0,
      hotRes?.items.length || 0,
      adultRes?.items.length || 0,
      adultForYouRes?.items.length || 0
    );
    for (let idx = 0; idx < maxLen; idx++) {
      if (eroticRes?.items[idx]) mergedRaw.push({ ...eroticRes.items[idx], isAdult: true });
      if (hotRes?.items[idx]) mergedRaw.push({ ...hotRes.items[idx], isAdult: true });
      if (adultRes?.items[idx]) mergedRaw.push({ ...adultRes.items[idx], isAdult: true });
      if (adultForYouRes?.items[idx]) mergedRaw.push({ ...adultForYouRes.items[idx], isAdult: true });
    }
    const items = dedupeNorm(mergedRaw);
    const hasMore = Boolean(eroticRes?.hasMore || hotRes?.hasMore || adultRes?.hasMore);
    const totalCount = hasMore ? Math.max(1200, page * 48 + 48) : Math.max(items.length, (page - 1) * 48 + items.length);
    return { items, totalCount, hasMore };
  };

  const mapSectionCategoryPath = (secTitle: string): string => {
    const low = secTitle.toLowerCase();
    if (low.includes('k-drama')) return '/language/korean';
    if (low.includes('c-drama')) return '/language/chinese';
    if (low.includes('anime')) return '/anime';
    if (low.includes('short drama')) return '/short-drama';
    if (low.includes('horror')) return '/genre/horror';
    if (low.includes('comedy')) return '/genre/comedy';
    if (low.includes('fantasy')) return '/genre/fantasy';
    if (low.includes('romance') || low.includes('romantic')) return '/genre/romance';
    if (low.includes('action') || low.includes('thriller')) return '/genre/action';
    if (low.includes('gangster') || low.includes('crime')) return '/genre/crime';
    if (low.includes('sci-fi')) return '/genre/sci-fi';
    if (low.includes('animation')) return '/genre/animation';
    if (low.includes('series') || low.includes('show')) return '/type/series';
    if (low.includes('movie')) return '/type/movies';
    if (low.includes('new release')) return '/new';
    return '/all';
  };

  const mapFilterSort = (sort: string): string => {
    if (sort === 'popular') return 'Hottest';
    if (sort === 'rating') return 'Rating';
    if (sort === 'latest' || sort === 'year') return 'Latest';
    return 'ForYou';
  };

  const buildFilterBody = (opts: {
    source?: string;
    cat?: string;
    genre?: string;
    year?: string;
    country?: string;
    sort?: string;
    language?: string;
    page: number;
  }): Record<string, unknown> => {
    let channelId = 1;
    const srcLow = `${opts.source || ''} ${opts.cat || ''}`.toLowerCase();
    if (srcLow.includes('series') || srcLow.includes('drama') || srcLow.includes('korean') || srcLow.includes('chinese')) {
      channelId = 2;
    } else if (srcLow.includes('short')) {
      channelId = 7;
    }
    const body: Record<string, unknown> = {
      page: opts.page,
      perPage: 24,
      channelId,
      sort: mapFilterSort(opts.sort || ''),
    };
    if (opts.genre && opts.genre.toLowerCase() !== 'all') body.genre = opts.genre;
    if (opts.year && opts.year.toLowerCase() !== 'all') body.year = opts.year;
    if (opts.country && opts.country.toLowerCase() !== 'all') {
      body.country = opts.country === 'South Korea' ? 'Korea' : opts.country;
    }
    const language = opts.language || '';
    if (language && language.toLowerCase() !== 'all') {
      if (/dub/i.test(language)) body.classify = language;
      else if (/hindi/i.test(language)) body.classify = 'Hindi dub';
      else if (/bengali|bangla/i.test(language)) body.classify = 'Bengali dub';
      else if (/english/i.test(language)) body.classify = 'English dub';
      else if (/tamil/i.test(language)) body.classify = 'Tamil dub';
      else if (/telugu/i.test(language)) body.classify = 'Telugu dub';
      else if (/urdu/i.test(language)) body.classify = 'Urdu dub';
      else if (/korean/i.test(language)) body.country = 'Korea';
      else if (/chinese/i.test(language)) body.country = 'China';
      else if (/japanese/i.test(language)) body.country = 'Japan';
      else if (/turkish/i.test(language)) body.country = 'Turkey';
    }
    const cat = opts.cat || '';
    if (cat === '/anime') body.genre = body.genre || 'Animation';
    else if (cat === '/bollywood' || cat === '/southIndian') body.country = body.country || 'India';
    else if (cat === '/language/bangla') body.country = body.country || 'Bangladesh';
    else if (cat === '/language/hindi-dubbed') body.classify = body.classify || 'Hindi dub';
    else if (cat === '/language/korean') body.country = body.country || 'Korea';
    else if (cat === '/language/english') body.country = body.country || 'United States';
    return body;
  };

  const PLAT_MAP: Record<string, string> = {
    netflix: 'Netflix',
    'prime-video': 'PrimeVideo',
    'prime video': 'PrimeVideo',
    primevideo: 'PrimeVideo',
    'disney+': 'Disney',
    disney: 'Disney',
    'disney-plus': 'Disney',
    'apple-tv': 'AppleTV',
    'apple tv+': 'AppleTV',
    appletv: 'AppleTV',
    viu: 'Viu',
    hulu: 'Hulu',
    zee5: 'Zee5',
    vivamax: 'Vivamax',
    hoichoi: 'Hoichoi',
    showmax: 'Showmax',
  };

  if (pathname === '/api/movie-api/search') {
    const keyword = (sp.get('q') || '').trim();
    const page = Number(sp.get('page') || '1') || 1;
    const typeStr = sp.get('type') || '0';
    const subjectType = Number(typeStr.split(',')[0]) || 0;
    const res = await mbSearchList(keyword, page, 24, subjectType, sp.get('lang') || 'en');
    const totalCount = Math.max(res.totalCount, res.items.length);
    const totalPages = Math.max(page + (res.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
    return {
      ok: true,
      items: res.items,
      page,
      totalPages,
      totalCount,
      hasMore: res.hasMore || page < totalPages,
    };
  }

  if (pathname === '/api/movie-api/home') {
    const lang = sp.get('lang') || 'en';
    const safe = sp.get('safe') === '1';
    const [mbHome, mbTrending, mbUpcoming, mbBangla, mbHindiDub, mbIndia, mbLatestM, mbLatestS, mbLatestM2, mbLatestS2, mbEroticH, mbHotH] =
      await Promise.all([
        mbNativeCall(capHttp, '/wefeed-h5api-bff/home?host=movie-box.co', { lang }),
        mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/trending?page=1&perPage=28', { lang }),
        mbNativeCall(capHttp, '/wefeed-h5api-bff/upcoming-subject-list?page=1&perPage=24', { lang }),
        mbFilterList({ page: 1, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }, lang),
        mbFilterList({ page: 1, perPage: 24, channelId: 1, classify: 'Hindi dub', sort: 'Latest' }, lang),
        mbFilterList({ page: 1, perPage: 24, channelId: 1, country: 'India', sort: 'Latest' }, lang),
        mbFilterList({ page: 1, perPage: 24, channelId: 1, sort: 'Latest' }, lang),
        mbFilterList({ page: 1, perPage: 24, channelId: 2, sort: 'Latest' }, lang),
        mbFilterList({ page: 2, perPage: 24, channelId: 1, sort: 'Latest' }, lang),
        mbFilterList({ page: 2, perPage: 24, channelId: 2, sort: 'Latest' }, lang),
        safe ? Promise.resolve({ items: [], totalCount: 0, hasMore: false }) : mbFilterList({ page: 1, perPage: 20, channelId: 0, genre: 'Erotic', sort: 'Latest' }, lang),
        safe ? Promise.resolve({ items: [], totalCount: 0, hasMore: false }) : mbFilterList({ page: 1, perPage: 20, channelId: 0, genre: 'Hot', sort: 'Latest' }, lang),
      ]);
    if (!mbHome?.operatingList) return null;
    const opList = mbHome.operatingList as any[];
    const banners: any[] = [];
    const sections: any[] = [];
    const reels: any[] = [];

    if (mbBangla.items.length) {
      sections.push({ title: 'Bangla Movies & Series', badge: 'BANGLADESH', categoryPath: '/language/bangla', items: mbBangla.items });
    }
    if (mbHindiDub.items.length) {
      sections.push({ title: 'Hindi Dubbed Hits', badge: 'HINDI AUDIO', categoryPath: '/language/hindi-dubbed', items: mbHindiDub.items });
    }
    if (mbIndia.items.length) {
      sections.push({ title: 'Indian & Bollywood Hits', badge: 'INDIA', categoryPath: '/bollywood', items: mbIndia.items });
    }

    for (const op of opList) {
      if (op?.type === 'BANNER' && Array.isArray(op?.banner?.items)) {
        for (const b of op.banner.items) {
          const norm = normalizeSubject(b?.subject || b, String(b?.image?.url || ''));
          if (norm && norm.hasResource) banners.push(norm);
        }
      }
      if (Array.isArray(op?.subjects) && op.subjects.length > 0 && op.type !== 'APPOINTMENT_LIST') {
        const items = dedupeNorm(op.subjects.map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
        if (items.length > 0 && op.title) {
          const secTitle = decodeHtmlText(String(op.title)).trim();
          if (secTitle) {
            sections.push({
              title: secTitle,
              badge: op.type === 'SUBJECTS_MOVIE' ? 'LIVE' : '',
              categoryPath: mapSectionCategoryPath(secTitle),
              items,
            });
          }
        }
        for (const s of op.subjects) {
          if (s?.trailer?.videoAddress?.url && reels.length < 12) {
            const rn = normalizeSubject(s);
            if (rn) {
              reels.push({
                id: `reel-${rn.subjectId}`,
                subjectId: rn.subjectId,
                path: rn.path,
                title: `${rn.title} — Trailer`,
                reelType: 'trailer',
                playUrl: await wrapPlayableMediaUrl(String(s.trailer.videoAddress.url), 'proxy'),
                poster: String(s.trailer.cover?.url || rn.poster),
                durationSec: Number(s.trailer.videoAddress.duration || 30),
                year: rn.year,
                rating: rn.rating || '8.0',
                genre: rn.genre,
                season: rn.type === 'series' ? 1 : 0,
                episode: 1,
                description: `Official Trailer · ${rn.genre}`,
              });
            }
          }
        }
      }
    }

    const trending = dedupeNorm(
      (Array.isArray(mbTrending?.subjectList) ? mbTrending.subjectList : [])
        .map((s: any) => normalizeSubject(s))
        .filter(Boolean) as Record<string, any>[]
    );
    const appointmentSubs = opList
      .filter((op) => op?.type === 'APPOINTMENT_LIST' && Array.isArray(op?.subjects))
      .flatMap((op) => op.subjects);
    const upcoming = dedupeNorm(
      [...(Array.isArray(mbUpcoming?.subjects) ? mbUpcoming.subjects : []), ...appointmentSubs]
        .map((s: any) => normalizeSubject(s))
        .filter(Boolean)
        .map((x: any) => ({ ...x, isUpcoming: true }))
    );

    if (!safe) {
      const adultSpotlight = dedupeNorm([...mbEroticH.items, ...mbHotH.items]).map((i) => ({ ...i, isAdult: true })).slice(0, 36);
      if (adultSpotlight.length > 0) {
        sections.push({
          title: '18+ Adult Spotlight',
          badge: '18+',
          categoryPath: '/midnight',
          items: adultSpotlight,
        });
      }
    }

    const regularSections: any[] = [];
    const nollywoodSections: any[] = [];
    const strayNolly: any[] = [];
    for (const sec of sections) {
      if (isNollywoodSection(sec)) {
        nollywoodSections.push(sec);
      } else {
        const nonNolly = (sec.items || []).filter((it: any) => {
          if (isNollywoodItem(it)) {
            strayNolly.push(it);
            return false;
          }
          return true;
        });
        if (nonNolly.length > 0) {
          regularSections.push({ ...sec, items: nonNolly });
        }
      }
    }
    const rawUpdates = dedupeNorm([
      ...mbLatestM.items,
      ...mbLatestS.items,
      ...mbBangla.items,
      ...mbHindiDub.items,
      ...mbIndia.items,
    ]);
    const nonNollyUpdates = rawUpdates.filter((it: any) => {
      if (isNollywoodItem(it)) {
        strayNolly.push(it);
        return false;
      }
      return true;
    });
    const finalUpdates = rankNativeUpdatesByRealRecency(
      nonNollyUpdates.length >= 12 ? nonNollyUpdates : deprioritizeNollywood(rawUpdates),
      24
    );
    if (strayNolly.length > 0) {
      if (nollywoodSections.length > 0) {
        nollywoodSections[0].items = dedupeNorm([...nollywoodSections[0].items, ...strayNolly]).slice(0, 36);
      } else {
        nollywoodSections.push({
          title: 'Nollywood Movies',
          badge: 'NOLLYWOOD',
          categoryPath: '/type/movies',
          items: dedupeNorm(strayNolly).slice(0, 24),
        });
      }
    }
    const orderedSections = [...regularSections, ...nollywoodSections];

    return {
      ok: true,
      banners: deprioritizeNollywood(dedupeNorm(banners)).slice(0, 10),
      trending: deprioritizeNollywood(trending),
      upcoming: deprioritizeNollywood(upcoming).slice(0, 20),
      updates24h: finalUpdates,
      sections: orderedSections,
      latestGrid: deprioritizeNollywood(dedupeNorm([
        ...mbLatestM2.items,
        ...mbLatestS2.items,
        ...mbLatestM.items,
        ...mbLatestS.items,
        ...mbIndia.items,
        ...mbHindiDub.items,
        ...mbBangla.items,
        ...trending,
      ])),
      reels,
    };
  }

  if (pathname === '/api/movie-api/catalog') {
    const rawCat = (sp.get('category') || '/all').trim();
    const catLower = (rawCat.toLowerCase() === '/web/midnight' ? '/midnight' : rawCat).toLowerCase();
    const page = Math.max(1, Number(sp.get('page') || '1') || 1);
    const lang = sp.get('lang') || 'en';
    if (catLower === '/archive') {
      return null;
    }

    let mbRes: { items: Record<string, any>[]; totalCount: number; hasMore: boolean } | null = null;
    if (isMidnightCat(catLower)) {
      mbRes = await mbMidnightCatalog(catLower, page, 'Latest', lang);
    } else if (catLower === '/mostwatch/7d') {
      const tr = await mbNativeCall(capHttp, `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=28`, { lang });
      const items = dedupeNorm((Array.isArray(tr?.subjectList) ? tr.subjectList : []).map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
      if (items.length > 0) {
        mbRes = { items, totalCount: Number(tr?.pager?.totalCount || items.length * 10), hasMore: Boolean(tr?.pager?.hasMore ?? items.length >= 20) };
      }
    } else if (catLower === '/upcoming') {
      const up = await mbNativeCall(capHttp, `/wefeed-h5api-bff/upcoming-subject-list?page=${page}&perPage=24`, { lang });
      let raw = Array.isArray(up?.subjects) ? up.subjects : [];
      if (raw.length === 0 && page === 1) {
        const mbHome = await mbNativeCall(capHttp, '/wefeed-h5api-bff/home?host=movie-box.co', { lang });
        raw = (Array.isArray(mbHome?.operatingList) ? mbHome.operatingList : [])
          .filter((op: any) => op?.type === 'APPOINTMENT_LIST' && Array.isArray(op?.subjects))
          .flatMap((op: any) => op.subjects);
      }
      const items = dedupeNorm(raw.map((s: any) => normalizeSubject(s)).filter(Boolean).map((x: any) => ({ ...x, isUpcoming: true })));
      if (items.length > 0) {
        mbRes = { items, totalCount: Number(up?.pager?.totalCount || items.length), hasMore: Boolean(up?.pager?.hasMore) };
      }
    } else if (catLower.includes('mcu') || catLower.includes('marvel')) {
      mbRes = await mbSearchList('Marvel', page, 24, 0, lang);
    } else if (catLower.includes('dc-universe')) {
      mbRes = await mbSearchList('Batman', page, 24, 0, lang);
    } else if (catLower === '/category/wwe') {
      mbRes = await mbSearchList('WWE', page, 24, 0, lang);
    } else if (catLower.startsWith('/ott/')) {
      const ottSlug = catLower.replace('/ott/', '').trim();
      const mbPlat = PLAT_MAP[ottSlug];
      if (mbPlat) {
        const plData = await mbNativeCall(
          capHttp,
          `/wefeed-h5api-bff/platform/play-list?page=${page}&perPage=6&platform=${encodeURIComponent(mbPlat)}`,
          { lang }
        );
        const months = Array.isArray(plData?.monthList) ? plData.monthList : [];
        const subs = months.flatMap((m: any) => (Array.isArray(m?.subjects) ? m.subjects : []));
        const items = dedupeNorm(subs.map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
        if (items.length > 0) {
          const hasMore = Boolean(plData?.pager?.hasMore ?? months.length >= 6);
          mbRes = { items, totalCount: Math.max(Number(plData?.pager?.totalCount || 0), items.length * (hasMore ? page + 1 : page)), hasMore };
        }
      }
      if (!mbRes || mbRes.items.length === 0) {
        const ottFilter: Record<string, unknown> =
          ottSlug === 'chorki' || ottSlug === 'bongo' || ottSlug === 'bioscope' || ottSlug === 'deepto'
            ? { page, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }
            : ottSlug === 'crunchyroll'
              ? { page, perPage: 24, channelId: 1, genre: 'Animation', sort: 'Hottest' }
              : ['hoichoi', 'zee5', 'sonyliv', 'jiocinema', 'hotstar'].includes(ottSlug)
                ? { page, perPage: 24, channelId: 1, country: 'India', sort: 'Latest' }
                : { page, perPage: 24, channelId: 1, country: 'United States', sort: 'Hottest' };
        mbRes = await mbFilterList(ottFilter, lang);
      }
    } else {
      const body: Record<string, unknown> = { page, perPage: 24, channelId: 1, sort: 'Latest' };
      if (catLower === '/type/movies' || catLower === '/movies') {
        body.channelId = 1; body.sort = 'Hottest';
      } else if (catLower === '/type/series' || catLower === '/series' || catLower === '/drama') {
        body.channelId = 2; body.sort = 'Hottest';
      } else if (catLower === '/ongoing') {
        body.channelId = 2; body.sort = 'Latest';
      } else if (catLower === '/short-drama' || catLower === '/shorttv') {
        body.channelId = 7; body.sort = 'Hottest';
      } else if (catLower === '/anime' || catLower === '/genre/animation') {
        body.channelId = 1; body.genre = 'Animation'; body.sort = 'Hottest';
      } else if (catLower === '/language/bangla' || catLower === '/language/bengali') {
        body.channelId = 1; body.country = 'Bangladesh';
      } else if (catLower === '/language/bangla-dubbed') {
        body.channelId = 1; body.classify = 'Bengali dub';
      } else if (catLower === '/language/hindi-dubbed' || catLower === '/language/dual-audio') {
        body.channelId = 1; body.classify = 'Hindi dub';
      } else if (catLower === '/bollywood' || catLower === '/southindian') {
        body.channelId = 1; body.country = 'India';
      } else if (catLower === '/language/english') {
        body.channelId = 1; body.country = 'United States';
      } else if (catLower === '/language/korean') {
        body.channelId = 2; body.country = 'Korea';
      } else if (catLower === '/language/chinese') {
        body.channelId = 2; body.country = 'China';
      } else if (catLower === '/language/japanese-drama') {
        body.channelId = 2; body.country = 'Japan';
      } else if (catLower === '/language/turkish') {
        body.channelId = 2; body.country = 'Turkey';
      } else if (catLower.startsWith('/genre/')) {
        const g = catLower.replace('/genre/', '').replace(/-/g, ' ').trim();
        body.genre = g === 'sci fi' ? 'Sci-Fi' : g.replace(/\b\w/g, (c) => c.toUpperCase());
        body.sort = 'Hottest';
      }

      mbRes = await mbFilterList(body, lang);
      if (catLower === '/all' || catLower === '/new' || catLower === '/updates-24h') {
        const s2 = await mbFilterList({ page, perPage: 16, channelId: 2, sort: 'Latest' }, lang);
        const combined = dedupeNorm([...mbRes.items, ...s2.items]);
        mbRes = {
          items: catLower === '/updates-24h' ? rankNativeUpdatesByRealRecency(combined, combined.length) : combined,
          totalCount: Math.max(mbRes.totalCount, s2.totalCount),
          hasMore: mbRes.hasMore || s2.hasMore,
        };
      } else if (catLower === '/anime' && mbRes.items.length < 18) {
        const as2 = await mbFilterList({ page, perPage: 24, channelId: 2, genre: 'Animation', sort: 'Hottest' }, lang);
        mbRes = {
          items: dedupeNorm([...mbRes.items, ...as2.items]),
          totalCount: mbRes.totalCount + as2.totalCount,
          hasMore: mbRes.hasMore || as2.hasMore,
        };
      } else if ((catLower === '/language/bangla' || catLower === '/language/bengali') && mbRes.items.length < 12 && page === 1) {
        const bd2 = await mbFilterList({ page: 1, perPage: 24, channelId: 2, country: 'Bangladesh', sort: 'Latest' }, lang);
        mbRes = {
          items: dedupeNorm([...mbRes.items, ...bd2.items]),
          totalCount: mbRes.totalCount + bd2.totalCount,
          hasMore: mbRes.hasMore || bd2.hasMore,
        };
      }
    }

    if (!mbRes || mbRes.items.length === 0) return null;
    const orderedCatItems = /nollywood|nigeria/i.test(catLower) ? mbRes.items : deprioritizeNollywood(mbRes.items);
    const totalCount = Math.max(mbRes.totalCount, orderedCatItems.length);
    const totalPages = Math.max(page + (mbRes.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
    return {
      ok: true,
      items: orderedCatItems,
      page,
      totalPages,
      totalCount,
      hasMore: mbRes.hasMore || page < totalPages,
    };
  }

  if (pathname === '/api/movie-api/ranking') {
    const list = sp.get('list') || 'top';
    const page = Math.max(1, Number(sp.get('page') || '1') || 1);
    const lang = sp.get('lang') || 'en';
    let items: Record<string, any>[] = [];
    let totalCount = 0;
    let hasMore = false;

    if (list === 'top' || list === 'popular') {
      const rk = await mbNativeCall(capHttp, `/wefeed-h5api-bff/ranking-list/content?id=872031290915189720&page=${page}&perPage=20`, { lang });
      items = dedupeNorm((Array.isArray(rk?.subjectList) ? rk.subjectList : []).map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
      totalCount = Number(rk?.pager?.totalCount || items.length);
      hasMore = Boolean(rk?.pager?.hasMore);
      if (list === 'top' && page === 1) {
        items = items.slice(0, 10);
        hasMore = false;
      }
    } else if (list === 'trending') {
      const tr = await mbNativeCall(capHttp, `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=28`, { lang });
      items = dedupeNorm((Array.isArray(tr?.subjectList) ? tr.subjectList : []).map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
      totalCount = Number(tr?.pager?.totalCount || items.length);
      hasMore = Boolean(tr?.pager?.hasMore);
    } else {
      const fl = await mbFilterList({ page, perPage: 24, channelId: 1, sort: list === 'top-rated' ? 'Rating' : 'Latest' }, lang);
      items = fl.items;
      totalCount = fl.totalCount;
      hasMore = fl.hasMore;
    }
    if (items.length === 0) return null;
    const orderedRankItems = deprioritizeNollywood(items);
    const totalPages = Math.max(page + (hasMore ? 1 : 0), Math.ceil(Math.max(totalCount, orderedRankItems.length) / 20));
    return { ok: true, items: orderedRankItems, page, totalPages, totalCount: Math.max(totalCount, orderedRankItems.length), hasMore };
  }

  if (pathname === '/api/movie-api/filter') {
    const page = Math.max(1, Number(sp.get('page') || '1') || 1);
    const cat = sp.get('cat') || '';
    const sort = sp.get('sort') || '';
    const source = sp.get('source') || '';
    const genre = sp.get('genre') || '';
    const year = sp.get('year') || '';
    const country = sp.get('country') || '';
    const language = sp.get('language') || '';
    const lang = sp.get('lang') || 'en';
    if (isMidnightCat(cat)) {
      const extra: { country?: string; year?: string; classify?: string } = {};
      if (year && year.toLowerCase() !== 'all') extra.year = year;
      if (country && country.toLowerCase() !== 'all') extra.country = country === 'South Korea' ? 'Korea' : country;
      if (language && language.toLowerCase() !== 'all') {
        if (/dub/i.test(language)) extra.classify = language;
        else if (/hindi/i.test(language)) extra.classify = 'Hindi dub';
        else if (/bengali|bangla/i.test(language)) extra.classify = 'Bengali dub';
        else if (/english/i.test(language)) extra.classify = 'English dub';
      }
      const mid = await mbMidnightCatalog(cat.toLowerCase(), page, mapFilterSort(sort), lang, extra);
      if (mid.items.length === 0) return null;
      let items = mid.items;
      if (source) {
        const s = source.toLowerCase();
        items = items.filter((i) => String(i.type || '').toLowerCase() === s || String(i.typeBadge || '').toLowerCase().includes(s));
      }
      if (genre && !['all', 'adult', 'erotic', 'hot'].includes(genre.toLowerCase())) {
        const g = genre.toLowerCase();
        items = items.filter((i) => String(i.genre || '').toLowerCase().includes(g));
      }
      if (sort === 'title') items = [...items].sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
      const totalCount = Math.max(mid.totalCount, items.length);
      const totalPages = Math.max(page + (mid.hasMore ? 1 : 0), Math.ceil(totalCount / 48));
      return { ok: true, items, page, totalPages, totalCount, hasMore: mid.hasMore || page < totalPages };
    }
    const body = buildFilterBody({
      source,
      cat,
      genre,
      year,
      country,
      sort,
      language,
      page,
    });
    const fl = await mbFilterList(body, lang);
    if (fl.items.length === 0) return null;
    const explicitNolly = /nollywood|nigeria/i.test(`${cat} ${country} ${genre}`);
    const orderedFilterItems = explicitNolly ? fl.items : deprioritizeNollywood(fl.items);
    const totalCount = Math.max(fl.totalCount, orderedFilterItems.length);
    const totalPages = Math.max(page + (fl.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
    return { ok: true, items: orderedFilterItems, page, totalPages, totalCount, hasMore: fl.hasMore || page < totalPages };
  }

  if (pathname === '/api/movie-api/filter-options') {
    const mbFilter = await mbNativeCall(capHttp, '/wefeed-h5api-bff/filter?channelId=1');
    const groups = mbFilter?.filterItemsData?.typeList?.[0]?.items;
    if (!Array.isArray(groups) || groups.length === 0) return null;
    const getVals = (ft: string) => {
      const g = groups.find((x: any) => x?.filterType === ft);
      return (Array.isArray(g?.filterVals) ? g.filterVals : [])
        .map((v: any) => String(v?.name || v?.id || '').trim())
        .filter((n: string) => n && n.toLowerCase() !== 'all');
    };
    return {
      ok: true,
      languages: getVals('classify'),
      types: ['Movie', 'Series', 'Anime', 'Short Drama'],
      genres: getVals('genre'),
      years: getVals('year'),
      countries: getVals('country'),
    };
  }

  if (pathname === '/api/movie-api/hot-search') {
    const [everyone, trending, mRes, sRes, aRes, dRes] = await Promise.all([
      mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/everyone-search'),
      mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/trending?page=1&perPage=18'),
      mbFilterList({ page: 1, perPage: 10, channelId: 1, sort: 'Hottest' }),
      mbFilterList({ page: 1, perPage: 10, channelId: 2, sort: 'Hottest' }),
      mbFilterList({ page: 1, perPage: 10, channelId: 1, genre: 'Animation', sort: 'Hottest' }),
      mbFilterList({ page: 1, perPage: 10, channelId: 7, sort: 'Hottest' }),
    ]);
    const keywords = (Array.isArray(everyone?.everyoneSearch) ? everyone.everyoneSearch : [])
      .map((e: any) => decodeHtmlText(String(e?.title || '')).trim())
      .filter(Boolean)
      .slice(0, 12);
    const subjects = dedupeNorm(
      (Array.isArray(trending?.subjectList) ? trending.subjectList : []).map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]
    ).slice(0, 10);
    if (keywords.length === 0 && subjects.length === 0) return null;
    return {
      ok: true,
      items: keywords,
      subjects,
      rankings: {
        movie: mRes.items.slice(0, 10),
        series: sRes.items.slice(0, 10),
        anime: aRes.items.slice(0, 10),
        drama: dRes.items.slice(0, 10),
      },
    };
  }

  if (pathname === '/api/movie-api/platform') {
    const name = (sp.get('platform') || sp.get('name') || 'Netflix').trim();
    const page = Math.max(1, Number(sp.get('page') || '1') || 1);
    const low = name.toLowerCase();
    const mbPlat = PLAT_MAP[low];
    if (mbPlat) {
      const plData = await mbNativeCall(
        capHttp,
        `/wefeed-h5api-bff/platform/play-list?page=${page}&perPage=6&platform=${encodeURIComponent(mbPlat)}`
      );
      const months = Array.isArray(plData?.monthList) ? plData.monthList : [];
      const subs = months.flatMap((m: any) => (Array.isArray(m?.subjects) ? m.subjects : []));
      const items = dedupeNorm(subs.map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
      if (items.length > 0) {
        const hasMore = Boolean(plData?.pager?.hasMore ?? months.length >= 6);
        const totalCount = Math.max(Number(plData?.pager?.totalCount || 0), items.length * (hasMore ? page + 1 : page));
        const totalPages = Math.max(page + (hasMore ? 1 : 0), Math.ceil(totalCount / Math.max(1, items.length)));
        return { ok: true, items, page, totalPages, totalCount, hasMore };
      }
    }
    const fbBody: Record<string, unknown> =
      low === 'chorki' || low === 'bongo' || low === 'bioscope' || low === 'deepto'
        ? { page, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }
        : low === 'crunchyroll'
          ? { page, perPage: 24, channelId: 1, genre: 'Animation', sort: 'Hottest' }
          : ['hoichoi', 'zee5', 'sonyliv', 'jiocinema', 'hotstar'].includes(low)
            ? { page, perPage: 24, channelId: 1, country: 'India', sort: 'Latest' }
            : { page, perPage: 24, channelId: 1, country: 'United States', sort: 'Hottest' };
    const fl = await mbFilterList(fbBody);
    if (fl.items.length === 0) return null;
    const totalPages = Math.max(page + (fl.hasMore ? 1 : 0), Math.ceil(fl.totalCount / 24));
    return { ok: true, items: fl.items, page, totalPages, totalCount: fl.totalCount, hasMore: fl.hasMore };
  }

  if (pathname === '/api/movie-api/related') {
    const target = await resolveTargetNative(capHttp, sp.get('path') || '', sp.get('title') || '');
    if (target) {
      const rec = await mbNativeCall(
        capHttp,
        `/wefeed-h5api-bff/subject/detail-rec?subjectId=${encodeURIComponent(target.subjectId)}&page=1&perPage=18`
      );
      const items = dedupeNorm((Array.isArray(rec?.items) ? rec.items : []).map((s: any) => normalizeSubject(s)).filter(Boolean) as Record<string, any>[]);
      if (items.length > 0) return { ok: true, items: items.slice(0, 14) };
    }
    return null;
  }

  if (pathname === '/api/movie-api/comments') {
    const target = await resolveTargetNative(capHttp, sp.get('path') || '', sp.get('title') || '');
    if (target) {
      const postData = await mbNativeCall(
        capHttp,
        `/wefeed-h5api-bff/post/list/subject?id=${encodeURIComponent(target.subjectId)}&page=0&perPage=20`
      );
      const comments = (Array.isArray(postData?.items) ? postData.items : [])
        .filter((p: any) => p && (p.content || p.title))
        .map((p: any) => ({
          userName: decodeHtmlText(String(p.user?.nickname || p.userName || 'Viewer')),
          content: decodeHtmlText(String(p.content || p.title || '')).trim(),
          createdAt: p.createdAt ? new Date(Number(p.createdAt)).toLocaleDateString() : 'Recently',
        }));
      if (comments.length > 0) return { ok: true, comments };
    }
    return null;
  }

  if (pathname === '/api/movie-api/reels') {
    const type = sp.get('type') || 'all';
    const page = Number(sp.get('page') || '1') || 1;
    const lang = sp.get('lang') || 'en';
    const items: any[] = [];
    if (type !== 'shorttv') {
      const tr = await mbNativeCall(capHttp, `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=20`, { lang });
      for (const s of Array.isArray(tr?.subjectList) ? tr.subjectList : []) {
        if (!s?.trailer?.videoAddress?.url) continue;
        const rn = normalizeSubject(s);
        if (!rn) continue;
        items.push({
          id: `reel-${rn.subjectId}`,
          subjectId: rn.subjectId,
          path: rn.path,
          title: `${rn.title} — Trailer`,
          reelType: 'trailer',
          playUrl: await wrapPlayableMediaUrl(String(s.trailer.videoAddress.url), 'proxy'),
          poster: String(s.trailer.cover?.url || rn.poster),
          durationSec: Number(s.trailer.videoAddress.duration || 30),
          year: rn.year,
          rating: rn.rating || '8.0',
          genre: rn.genre,
          season: rn.type === 'series' ? 1 : 0,
          episode: 1,
          description: `Official Trailer · ${rn.genre}`,
        });
      }
    }
    if (type !== 'trailers') {
      const stv = await mbNativeCall(capHttp, '/wefeed-h5api-bff/subject/filter', {
        method: 'POST',
        body: { page, perPage: 12, channelId: 7, sort: 'Hottest' },
        lang,
      });
      for (const s of Array.isArray(stv?.items) ? stv.items : []) {
        const rn = normalizeSubject(s);
        if (!rn || !rn.hasResource || !rn.poster) continue;
        items.push({
          id: `stv-${rn.subjectId}`,
          subjectId: rn.subjectId,
          path: rn.path,
          title: `${rn.title} — Short Drama`,
          reelType: 'shorttv',
          playUrl: '',
          poster: rn.poster,
          durationSec: 60,
          year: rn.year,
          rating: rn.rating || '8.2',
          genre: rn.genre,
          season: 1,
          episode: 1,
          description: `ShortTV · ${rn.genre}`,
        });
      }
    }
    return items.length ? { ok: true, items: items.slice(0, 16), hasMore: page < 5 } : null;
  }

  if (pathname === '/api/movie-api/sports' || pathname === '/api/movie-api/sports/leagues') {
    const isLeagues = pathname.endsWith('/leagues');
    const qs = sp.get('leagueId') ? `?leagueId=${encodeURIComponent(sp.get('leagueId')!)}` : '';
    const epPath = isLeagues ? '/wefeed-h5api-bff/live/league-tab' : `/wefeed-h5api-bff/live/match-list-v5${qs}`;
    for (const host of SPORT_HOSTS) {
      try {
        const res = await capHttp.request({
          method: 'GET',
          url: `${host}${epPath}`,
          headers: { Accept: 'application/json', 'User-Agent': UA },
          connectTimeout: 7_000,
          readTimeout: 8_000,
        });
        if (res.status < 200 || res.status >= 300) continue;
        const json = (typeof res.data === 'string' ? JSON.parse(res.data) : res.data) as any;
        const list = Array.isArray(json?.data?.list) ? json.data.list : [];
        if (isLeagues) {
          const leagues = list
            .map((l: any) => ({
              id: String(l?.id ?? l?.leagueId ?? ''),
              name: String(l?.localName || l?.name || l?.leagueName || ''),
            }))
            .filter((l: any) => l.id && l.name);
          return { ok: true, leagues: [{ id: '0', name: 'All' }, ...leagues] };
        }
        const extractInnerSportM3u8 = (rawUrl: string): string => {
          try {
            const parsed = new URL(rawUrl);
            const inner =
              parsed.searchParams.get('url') ||
              parsed.searchParams.get('src') ||
              parsed.searchParams.get('m3u8');
            if (inner && /^https?:\/\/.+\.m3u8/i.test(inner.trim())) return inner.trim();
          } catch {
            // ignore
          }
          return '';
        };
        const matches = await Promise.all(
          list.map(async (m: any) => {
            const rawSources = [
              ...(m.playPath ? [{ title: 'Server 1 (HD HLS)', url: m.playPath }] : []),
              ...(Array.isArray(m.playSource) ? m.playSource : []),
            ];
            const channels: any[] = [];
            const seenUrls = new Set<string>();
            for (let i = 0; i < rawSources.length; i++) {
              const s = rawSources[i];
              const rawInput = typeof s === 'string' ? s : String(s?.path || s?.url || s?.playUrl || s?.streamUrl || '').trim();
              if (!rawInput) continue;
              const inner = extractInnerSportM3u8(rawInput);
              const candidateUrl = (inner || rawInput).replace(/^http:\/\//i, 'https://');
              const lower = candidateUrl.toLowerCase();
              const pathOnly = lower.split(/[?#]/)[0];
              const isHls =
                pathOnly.endsWith('.m3u8') ||
                lower.includes('/hls?') ||
                lower.includes('sports-hls') ||
                pathOnly.endsWith('/hls');
              const isMp4 = /\.(mp4|webm|mkv)$/i.test(pathOnly);
              const isEmbed = !isHls && !isMp4 && (/\/play\/|\.html?$/i.test(pathOnly) || /sportsteam/i.test(lower));
              const playable = await wrapPlayableMediaUrl(candidateUrl, isHls ? 'hls' : 'proxy');
              if (!playable || seenUrls.has(playable)) continue;
              seenUrls.add(playable);
              channels.push({
                name: (typeof s === 'object' && String(s.title || s.name || s.label || '').trim()) || `Channel ${channels.length + 1}`,
                url: playable,
                quality: 'LIVE',
                isHls,
                isEmbed,
              });
            }
            channels.sort((a, b) => {
              const score = (c: any) =>
                (c.isHls ? 100 : c.isEmbed ? 0 : 60) + (String(c.url || '').startsWith('http://') ? -20 : 10);
              return score(b) - score(a);
            });
            const t1 = String(m.team1?.name || m.team1Name || 'Team A');
            const t2 = String(m.team2?.name || m.team2Name || 'Team B');
            const s1 = m.team1?.score != null ? String(m.team1.score).trim() : '';
            const s2 = m.team2?.score != null ? String(m.team2.score).trim() : '';
            const scoreText = s1 !== '' && s2 !== '' ? ` (${s1} - ${s2})` : '';
            return {
              id: String(m.id || `${t1}_${t2}`),
              name: `${t1} vs ${t2}${scoreText}`,
              team1Name: t1,
              team2Name: t2,
              team1Score: s1,
              team2Score: s2,
              team1Avatar: String(m.team1?.avatar || ''),
              team2Avatar: String(m.team2?.avatar || ''),
              category: String(m.team1?.type || m.type || 'Sports'),
              leagueId: String(m.leagueId || ''),
              leagueName: String(m.league || m.matchRound || m.type || 'Sports'),
              league: String(m.league || m.matchRound || 'Sports'),
              startTime: Number(m.startTime || 0),
              timeDesc: String(m.timeDesc || ''),
              quality: m.status === 'MatchIng' ? 'LIVE HD' : 'SOON',
              live: m.status === 'MatchIng' || Boolean(m.live),
              status: String(m.status || ''),
              logo: String(m.team1?.avatar || m.team2?.avatar || ''),
              streamUrl: channels[0]?.url || '',
              channels,
            };
          })
        );
        return { ok: true, matches, channels: matches };
      } catch {
        // try next host
      }
    }
  }

  return null;
}
