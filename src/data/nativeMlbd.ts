import { decodeHtmlText, getNativeCapacitorHttp } from './contentRules';

const MIRROR_PORTALS = ['https://movielinkbd.com', 'https://movielinkbd.org'];
const MIRROR_ORIGINS = [
  'https://72skbh.movielinkbd.cx',
  'https://movielinkbd.cx',
  'https://movielinkbd.tv',
  'https://h5esed.movielinkbd.at',
  'https://movielinkbd.at',
  'https://cmyyhb.movielinkbd.at',
];

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LOCAL_PROXY_BASE = 'http://127.0.0.1:47821';

const discoveredOrigins = new Set<string>();
let lastDiscoveryAt = 0;
let latestOrigin = MIRROR_ORIGINS[0];
let localProxyReady = false;
let localProxyProbePromise: Promise<boolean> | null = null;

async function isLocalProxyReady(): Promise<boolean> {
  if (localProxyReady) return true;
  if (localProxyProbePromise) return localProxyProbePromise;
  localProxyProbePromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 700);
      const resp = await fetch(`${LOCAL_PROXY_BASE}/ping`, { signal: ctrl.signal }).finally(() =>
        clearTimeout(timer)
      );
      if (resp.ok) localProxyReady = true;
    } catch {
      localProxyReady = false;
    } finally {
      localProxyProbePromise = null;
    }
    return localProxyReady;
  })();
  return localProxyProbePromise;
}

function normalizeCdnUrl(value: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (/^(?:www\.)?fsldownload\.com$/i.test(parsed.hostname)) {
      parsed.hostname = 'fsl.movielink.tv';
      parsed.protocol = 'https:';
    }
    return parsed.toString();
  } catch {
    return raw.replace(/^https?:\/\/(?:www\.)?fsldownload\.com/i, 'https://fsl.movielink.tv');
  }
}

function decodeHtml(str: string): string {
  return decodeHtmlText(
    String(str || '')
      .replace(/&#8211;/g, '–')
      .replace(/&#8212;/g, '—')
      .replace(/&#039;|&#8217;/g, "'")
      .replace(/&#8220;|&#8221;/g, '"')
      .replace(/&#038;/g, '&')
      .replace(/&bull;|&#8226;/g, '•')
      .replace(/&#8230;|&hellip;/g, '')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const norm = b64.trim().replace(/\s+/g, '');
  const bin = atob(norm);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function decodeMlbdCipher(base64Str: string, hexSeed: string, rounds: number): string {
  try {
    let x = parseInt(hexSeed, 16) >>> 0;
    for (let i = 0; i < rounds; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    }
    const raw = decodeBase64ToBytes(base64Str);
    const out = new Uint8Array(raw.length);
    for (let j = 0; j < raw.length; j++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      out[j] = raw[j] ^ ((x >>> 16) & 255);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(out);
  } catch {
    return '';
  }
}

function isValidMlbdHtml(html: string): boolean {
  if (!html || html.length < 1200) return false;
  if (/<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(html) || html.includes('_cf_chl_opt')) {
    return false;
  }
  return (
    html.includes('movie-card') ||
    html.includes('mlbdHdFrame') ||
    html.includes('mlbdInlinePlayerData') ||
    html.includes('image-container-view') ||
    html.includes('data-dl=')
  );
}

async function fetchHtml(url: string, referer: string, timeoutMs = 8_000): Promise<{ html: string; status: number; finalUrl: string } | null> {
  const capHttp = getNativeCapacitorHttp();
  if (!capHttp) return null;
  try {
    const res = await capHttp.request({
      method: 'GET',
      url,
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
        Cookie: 'mlbd_show18=1; hide18On=false',
        Referer: referer,
      },
      responseType: 'text',
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    const html = typeof res.data === 'string' ? res.data : '';
    const finalUrl = String((res as { url?: string }).url || url);
    return { html, status: res.status || 0, finalUrl };
  } catch {
    return null;
  }
}

async function discoverMirrorsFromPortal(force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && now - lastDiscoveryAt < 5 * 60_000 && discoveredOrigins.size > 0) {
    return Array.from(discoveredOrigins);
  }
  lastDiscoveryAt = now;
  const found = new Set<string>();
  const skipTlds = new Set(['com', 'org', 'app']);

  for (const portal of MIRROR_PORTALS) {
    const res = await fetchHtml(`${portal}/`, `${portal}/`, 5_500);
    if (!res || res.status < 200 || res.status >= 400 || !res.html) continue;
    const matches = res.html.matchAll(/https:\/\/((?:[a-z0-9-]+\.)?movielinkbd\.([a-z]{2,10}))/gi);
    for (const m of matches) {
      const host = m[1].toLowerCase();
      const tld = m[2].toLowerCase();
      if (skipTlds.has(tld)) continue;
      const origin = `https://${host}`;
      found.add(origin);
      discoveredOrigins.add(origin);
    }
    if (found.size > 0) break;
  }

  return Array.from(found).sort((a, b) => {
    const aSub = /^https:\/\/[a-z0-9-]+\.movielinkbd\./i.test(a) ? 0 : 1;
    const bSub = /^https:\/\/[a-z0-9-]+\.movielinkbd\./i.test(b) ? 0 : 1;
    return aSub - bSub;
  });
}

function sanitizeMirrorPath(rawPath: string): string | null {
  const cleaned = String(rawPath || '').trim();
  if (!cleaned || cleaned.length > 500 || /[\r\n\0\\]/.test(cleaned)) return null;
  if (cleaned.startsWith('//') || /^https?:\/\//i.test(cleaned)) return null;
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

async function fetchFromMirrors(targetPath: string): Promise<{ html: string; finalOrigin: string } | null> {
  const cleanPath = sanitizeMirrorPath(targetPath);
  if (!cleanPath) return null;

  const knownOrigins = Array.from(new Set([latestOrigin, ...discoveredOrigins, ...MIRROR_ORIGINS]));

  const tryOrigin = async (origin: string, timeoutMs: number): Promise<{ html: string; finalOrigin: string }> => {
    const res = await fetchHtml(`${origin}${cleanPath}`, `${origin}/`, timeoutMs);
    if (!res) throw new Error('Network error');
    if ((res.status < 200 || res.status >= 300) && res.status !== 404) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!isValidMlbdHtml(res.html)) throw new Error('Invalid HTML');
    let finalOrigin = origin;
    try {
      const parsed = new URL(res.finalUrl);
      if (/^https:\/\/(?:[a-z0-9-]+\.)?movielinkbd\.[a-z]{2,10}$/i.test(parsed.origin)) {
        finalOrigin = parsed.origin;
        latestOrigin = finalOrigin;
        discoveredOrigins.add(finalOrigin);
      }
    } catch {
      // keep origin
    }
    return { html: res.html, finalOrigin };
  };

  try {
    return await Promise.any(knownOrigins.slice(0, 2).map((o) => tryOrigin(o, 6_000)));
  } catch {
    for (const origin of knownOrigins.slice(2)) {
      try {
        return await tryOrigin(origin, 6_500);
      } catch {
        // try next
      }
    }
  }

  const discovered = await discoverMirrorsFromPortal(true);
  const tried = new Set(knownOrigins);
  for (const origin of discovered) {
    if (tried.has(origin)) continue;
    try {
      return await tryOrigin(origin, 6_500);
    } catch {
      // try next
    }
  }

  return null;
}

function parseMovieCards(html: string): { items: Record<string, unknown>[]; maxPage: number } {
  const bodyIdx = html.indexOf('<body');
  const body = bodyIdx >= 0 ? html.slice(bodyIdx) : html;
  const blocks = body.split(/<div class="movie-card"/i).slice(1);
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const chunk = block.slice(0, 3200);
    if (chunk.includes("'+esc(") || chunk.includes('${')) continue;

    const titleMatch =
      chunk.match(/class=["']title["'][^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/alt=["']([^"']+)["']/i);
    const hrefMatch = chunk.match(/<a[^>]+href=["']([^"']+)["']/i);
    if (!titleMatch || !hrefMatch) continue;

    const rawHref = hrefMatch[1].trim();
    if (!rawHref || rawHref.includes("'+") || rawHref === '#') continue;

    let itemPath = '';
    try {
      itemPath = rawHref.startsWith('http')
        ? new URL(rawHref).pathname
        : rawHref.startsWith('/')
          ? rawHref
          : `/${rawHref}`;
    } catch {
      continue;
    }

    if (seen.has(itemPath)) continue;
    seen.add(itemPath);

    const title = decodeHtml(titleMatch[1]);
    if (!title) continue;

    const posterMatch =
      chunk.match(/data-src=["'](https?:\/\/[^"']+)["']/i) ||
      chunk.match(/src=["'](https?:\/\/[^"']+)["']/i);
    const poster = posterMatch ? posterMatch[1].trim().replace(/^http:\/\//i, 'https://') : '';

    const quality =
      decodeHtml((chunk.match(/<span class=["']quality["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || '') ||
      'WEB-DL';
    const language =
      decodeHtml((chunk.match(/<span class=["']language["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || '') ||
      'MULTI';
    const views =
      decodeHtml(
        (chunk.match(/<span class=["']views-badge-top["'][^>]*>[\s\S]*?<\/i>\s*([^<]+)<\/span>/i) ||
          [])[1] || ''
      ) || '2.4K';
    const timeAgo =
      decodeHtml((chunk.match(/<div class=["']upload-time["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '') ||
      'Recently added';
    const episodePill = decodeHtml(
      (chunk.match(/<span class=["']badge ep-badge[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || ''
    );
    const isAdult =
      chunk.includes('data-18="1"') ||
      itemPath.includes('18plus') ||
      episodePill.toUpperCase().includes('18+');

    let typeBadge: 'MOVIE' | 'SERIES' | 'ANIME' | 'DRAMA' = 'MOVIE';
    if (itemPath.includes('/anime/')) typeBadge = 'ANIME';
    else if (itemPath.includes('/drama/')) typeBadge = 'DRAMA';
    else if (itemPath.includes('/series/') || Boolean(episodePill)) typeBadge = 'SERIES';

    items.push({
      id: itemPath.replace(/[^a-zA-Z0-9_-]/g, '_'),
      title,
      path: itemPath,
      poster,
      quality,
      language,
      views,
      timeAgo,
      episodePill,
      typeBadge,
      isAdult,
    });
  }

  const pageMatches = [...body.matchAll(/\/page\/(\d+)/g)]
    .map((m) => Number(m[1]))
    .filter((n) => !Number.isNaN(n) && n > 0 && n <= 2000);
  const maxPage = pageMatches.length > 0 ? Math.max(...pageMatches) : 1;

  return { items, maxPage };
}

function wrapForLocalProxy(rawUrl: string, isHls: boolean, proxyReady: boolean): string {
  if (!rawUrl || !proxyReady) return rawUrl;
  const route = isHls ? '/hls' : '/proxy';
  return `${LOCAL_PROXY_BASE}${route}?u=${encodeURIComponent(rawUrl)}`;
}

async function parseAndEnrichDetail(
  html: string,
  itemPath: string,
  origin: string
): Promise<Record<string, any>> {
  const proxyReady = await isLocalProxyReady();

  let inlineData: any = null;
  const playerMatch = html.match(
    /<script[^>]*id=["']mlbdInlinePlayerData["'][^>]*data-s=["']([^"']+)["'][^>]*data-r=["'](\d+)["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (playerMatch) {
    const decoded = decodeMlbdCipher(
      playerMatch[3],
      playerMatch[1],
      parseInt(playerMatch[2], 10) || 600
    );
    try {
      inlineData = JSON.parse(decoded);
    } catch {
      inlineData = null;
    }
  }

  const epCardMarkers: {
    index: number;
    episode: number | null;
    season: number | null;
    episodeLabel: string;
    isBatch: boolean;
  }[] = [];
  const epCardRegex = /<div\b[^>]*\bclass=["'][^"']*\bep-card\b[^"']*["'][^>]*>/gi;
  for (const cardMatch of html.matchAll(epCardRegex)) {
    const tag = cardMatch[0];
    const startIdx = cardMatch.index ?? 0;
    const rawSeason = (tag.match(/data-season-number=["']([^"']*)["']/i) || [])[1]?.trim() || '';
    const rawEp = (tag.match(/data-episode-number=["']([^"']*)["']/i) || [])[1]?.trim() || '';
    const rawStart = (tag.match(/data-range-start=["']([^"']*)["']/i) || [])[1]?.trim() || '';
    const rawEnd = (tag.match(/data-range-end=["']([^"']*)["']/i) || [])[1]?.trim() || '';
    const rawDataEp = (tag.match(/data-ep=["']([^"']*)["']/i) || [])[1]?.trim() || '';
    const headingMatch = html
      .slice(startIdx, Math.min(html.length, startIdx + 600))
      .match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const headingText = decodeHtml(headingMatch ? headingMatch[1] : '')
      .replace(/\bNEW\b/gi, '')
      .trim();

    let season = /^\d+$/.test(rawSeason) ? Number(rawSeason) : null;
    let episode = /^\d+$/.test(rawEp) ? Number(rawEp) : null;
    const rangeStart = /^\d+$/.test(rawStart) ? Number(rawStart) : null;
    const rangeEnd = /^\d+$/.test(rawEnd) ? Number(rawEnd) : null;
    const isRangePack =
      rangeStart !== null && rangeEnd !== null && rangeEnd > rangeStart;
    const labelSample = `${headingText} ${rawDataEp}`;
    const isBatch =
      isRangePack ||
      /\b(?:zip|batch|complete|full\s*season|all\s*episodes?|pack|episodes?\s*\d+\s*[-–to]+\s*\d+)\b/i.test(
        labelSample
      );
    if (season === null) {
      const seM = labelSample.match(/\b(?:season|s)\s*0*(\d{1,2})\b/i);
      if (seM) season = Number(seM[1]);
    }
    if (episode === null && !isBatch) {
      const epM = labelSample.match(/\b(?:episode|ep|e)\s*0*(\d{1,4})\b/i);
      if (epM) episode = Number(epM[1]);
    }
    epCardMarkers.push({
      index: startIdx,
      episode: isBatch ? null : episode,
      season,
      episodeLabel: headingText || (episode !== null ? `Episode ${episode}` : ''),
      isBatch,
    });
  }

  const downloadButtons: Record<string, any>[] = [];
  const seenDlUrls = new Set<string>();
  const seenDlKeys = new Set<string>();
  const dlRegex =
    /<a[^>]*data-dl=["']([^"']+)["'][^>]*data-ds=["']([^"']+)["'][^>]*data-dr=["'](\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(dlRegex)) {
    const decodedHref = decodeMlbdCipher(m[1], m[2], parseInt(m[3], 10) || 300);
    const label = decodeHtml(m[4]);
    if (!decodedHref) continue;
    const fullUrl = decodedHref.startsWith('http')
      ? decodedHref
      : `${origin}${decodedHref.startsWith('/') ? '' : '/'}${decodedHref}`;
    const btnIdx = m.index ?? 0;
    let owner: (typeof epCardMarkers)[number] | null = null;
    for (let i = epCardMarkers.length - 1; i >= 0; i--) {
      if (epCardMarkers[i].index <= btnIdx) {
        owner = epCardMarkers[i];
        break;
      }
    }
    const bracketMatch = label.match(/\[(.*?)\]/);
    const parts = bracketMatch ? bracketMatch[1].split('•').map((s) => s.trim()) : [];
    const cleanLabel = (label || 'Direct Download')
      .replace(/movielink\s*bd(?:\.[a-z]{2,10})?/gi, 'MovieStream BD')
      .trim();
    const quality = parts[0] || 'HD';
    const size = parts[1] || '';

    const PACK_RE =
      /\b(?:complete\s*series|complete\s*season|full\s*season|season\s*pack|zip\s*file|zip\s*pack|combined|all\s*episodes?|batch|zip)\b/i;
    const SINGLE_EP_RE = /\b(?:episode|ep|e)\s*0*\d{1,4}\b/i;
    const ownerBoundary = owner ? owner.index : 0;
    const rawBefore = html.slice(Math.max(ownerBoundary, btnIdx - 800), btnIdx);
    const afterLastAnchor = rawBefore.split(/<\/a>/i).pop() || '';
    const immediateChunk = afterLastAnchor.replace(/<script[\s\S]*?<\/script>/gi, '');
    const immediateHeadings = [...immediateChunk.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi)];
    const immediateHeading =
      immediateHeadings.length > 0
        ? decodeHtml(immediateHeadings[immediateHeadings.length - 1][1]).trim()
        : '';

    const labelSaysPack = PACK_RE.test(cleanLabel);
    const labelSaysSingleEp =
      SINGLE_EP_RE.test(cleanLabel) && !/\b(?:zip|batch|pack|combined|episodes?\s*\d+\s*[-–to]+\s*\d+)\b/i.test(cleanLabel);
    const headingSaysPack = !labelSaysSingleEp && immediateHeading !== '' && PACK_RE.test(immediateHeading);

    const isPackButton = labelSaysPack || headingSaysPack || Boolean(owner?.isBatch && !labelSaysSingleEp);
    const packLabel = isPackButton
      ? /complete\s*series/i.test(`${cleanLabel} ${immediateHeading}`)
        ? 'Complete Series ZIP'
        : /combined/i.test(`${cleanLabel} ${immediateHeading}`)
          ? 'Combined Pack'
          : /full\s*season|complete\s*season/i.test(`${cleanLabel} ${immediateHeading}`)
            ? 'Full Season ZIP'
            : owner?.isBatch && owner.episodeLabel
              ? owner.episodeLabel
              : 'Season Pack / ZIP'
      : '';

    const effectiveOwner = isPackButton ? null : owner;
    const normHref = fullUrl.replace(/\/+$/, '');
    const sigKey = `${effectiveOwner?.season ?? ''}|${effectiveOwner?.episode ?? ''}|${isPackButton ? 'b' : 's'}|${quality.toLowerCase()}|${size.toLowerCase()}`;
    if (seenDlUrls.has(normHref) || (size && seenDlKeys.has(sigKey))) continue;
    seenDlUrls.add(normHref);
    if (size) seenDlKeys.add(sigKey);

    downloadButtons.push({
      label: cleanLabel || 'Direct Download',
      url: fullUrl,
      quality,
      size,
      ...(isPackButton
        ? {
            episode: null,
            season: null,
            episodeLabel: packLabel || 'Complete Pack / ZIP',
            isBatch: true,
          }
        : effectiveOwner
          ? {
              episode: effectiveOwner.episode,
              season: effectiveOwner.season,
              episodeLabel: effectiveOwner.episodeLabel || undefined,
              isBatch: undefined,
            }
          : {}),
    });
  }

  const title =
    inlineData?.title ||
    decodeHtml((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || 'Movie Title');
  const poster =
    inlineData?.poster ||
    (html.match(
      /<div class=["']image-container-view["'][\s\S]*?<img[^>]+src=["'](https?:\/\/[^"']+)["']/i
    ) || [])[1] ||
    '';

  const extractInfo = (kw: string) => {
    const m = html.match(
      new RegExp(`<p class=["']info-line["'][^>]*>[\\s\\S]*?${kw}:?<\\/b>([\\s\\S]*?)<\\/p>`, 'i')
    );
    return m ? decodeHtml(m[1]) : '';
  };

  const cast: Record<string, string>[] = [];
  const castRegex =
    /<a class=["']mlbd-cast__p["'][^>]+href=["']([^"']+)["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["'][^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<small>([\s\S]*?)<\/small>/gi;
  for (const m of html.matchAll(castRegex)) {
    const name = decodeHtml(m[3]);
    if (name) cast.push({ url: m[1], photo: m[2], name, role: decodeHtml(m[4]) });
  }

  let episodes: Record<string, any>[] = Array.isArray(inlineData?.episodes)
    ? inlineData.episodes
        .map((ep: any, idx: number) => {
          const sources = Array.isArray(ep.sources)
            ? ep.sources
                .filter((s: any) => s && (s.url || s.download_url))
                .map((s: any, sIdx: number) => {
                  const rawUrl = normalizeCdnUrl(String(s.url || ''));
                  const streamUrl = rawUrl.startsWith('http')
                    ? rawUrl
                    : `${origin}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
                  const dlRaw = normalizeCdnUrl(String(s.download_url || s.url || ''));
                  const fullDl = dlRaw.startsWith('http')
                    ? dlRaw
                    : `${origin}${dlRaw.startsWith('/') ? '' : '/'}${dlRaw}`;
                  const q = Number(s.quality) || 720;
                  const typeStr = String(s.type || 'mp4').toLowerCase();
                  const isHls = typeStr === 'hls' || streamUrl.toLowerCase().includes('.m3u8');
                  return {
                    id: String(s.id || `src-${idx}-${q}-${sIdx}`),
                    quality: q,
                    qualityLabel: String(s.quality_label || `${q}p`),
                    audio: String(s.audio || 'Multi Audio'),
                    audioLanguages: Array.isArray(s.audio_languages)
                      ? s.audio_languages.map(String)
                      : [String(s.audio || 'Original')],
                    url: wrapForLocalProxy(streamUrl, isHls, proxyReady),
                    downloadUrl: fullDl,
                    type: isHls ? 'hls' : 'mp4',
                    name: String(s.name || `${title} - ${q}p`),
                  };
                })
            : [];
          return {
            id: String(ep.id || `ep-${idx + 1}`),
            label: String(ep.label || (ep.number ? `Episode ${ep.number}` : 'Full Movie')),
            number: ep.number !== undefined && ep.number !== null ? Number(ep.number) : null,
            season: ep.season !== undefined && ep.season !== null ? Number(ep.season) : null,
            kind: String(ep.kind || (ep.number ? 'episode' : 'movie')),
            sources,
          };
        })
        .filter((e: Record<string, any>) => Array.isArray(e.sources) && e.sources.length > 0)
    : [];

  let language = extractInfo('Language') || 'Multi Audio';
  let typeBadge: 'MOVIE' | 'SERIES' =
    inlineData?.content_type === 'series' || episodes.length > 1 ? 'SERIES' : 'MOVIE';
  let finalTitle = title;
  let finalPoster = poster;

  // Enrich with `/p/<token>` (`window.__PD2`) direct MP4 + 1080p multi-audio HLS streams
  const iframeMatch =
    html.match(/<iframe[^>]*id=["']mlbdHdFrame["'][^>]*src=["']([^"']+)["']/i) ||
    html.match(/<iframe[^>]*src=["']([^"']+)["'][^>]*id=["']mlbdHdFrame["']/i) ||
    html.match(/src=["'](\/p\/[A-Za-z0-9_-]{12,})["']/i);
  if (iframeMatch?.[1]) {
    const playerUrl = iframeMatch[1].startsWith('http')
      ? iframeMatch[1]
      : `${origin}${iframeMatch[1].startsWith('/') ? '' : '/'}${iframeMatch[1]}`;
    const pRes = await fetchHtml(
      playerUrl,
      `${origin}${itemPath.startsWith('/') ? itemPath : `/${itemPath}`}`,
      7_500
    );
    if (pRes && pRes.status >= 200 && pRes.status < 300 && pRes.html) {
      const pdMatch = pRes.html.match(/window\.__PD2\s*=\s*(\{[\s\S]*?\})\s*;/);
      if (pdMatch?.[1]) {
        try {
          const pd2 = JSON.parse(pdMatch[1]) as any;
          const pdLang = String(pd2.langs || language || 'Multi Audio');
          const pdTitle = String(pd2.title || finalTitle);
          const rawEpisodes: any[] =
            Array.isArray(pd2.episodes) && pd2.episodes.length > 0
              ? pd2.episodes
              : pd2.master || pd2.mp4
                ? [
                    {
                      label: 'Full Movie',
                      number: 1,
                      season: null,
                      master: pd2.master || '',
                      mp4: pd2.mp4 || '',
                      audio: pd2.audio || [],
                    },
                  ]
                : [];
          const mapped: Record<string, any>[] = [];
          for (let idx = 0; idx < rawEpisodes.length; idx++) {
            const ep = rawEpisodes[idx];
            const epNum = Number(ep.number) || idx + 1;
            const epSeason = ep.season ? Number(ep.season) : null;
            const epLabel = String(
              ep.label || (rawEpisodes.length === 1 && !epSeason ? 'Full Movie' : `Episode ${epNum}`)
            );
            const audioLabels =
              Array.isArray(ep.audio) && ep.audio.length > 0
                ? ep.audio.map((a: any) => String(a?.label || a?.name || a || '')).filter(Boolean)
                : [pdLang];
            const sources: Record<string, any>[] = [];
            const epMp4 = normalizeCdnUrl(String(ep.mp4 || '').trim());
            const epMaster = String(ep.master || '').trim();
            if (epMp4.startsWith('http')) {
              sources.push({
                id: `mlbd-mp4-${epSeason || 0}-${epNum}-${idx}`,
                quality: 720,
                qualityLabel: 'HD Direct MP4',
                audio: pdLang,
                audioLanguages: audioLabels,
                url: wrapForLocalProxy(epMp4, false, proxyReady),
                downloadUrl: epMp4,
                type: 'mp4',
                name: `${pdTitle} - ${epLabel} (MP4)`,
              });
            }
            if (epMaster.startsWith('http')) {
              sources.push({
                id: `mlbd-hls-${epSeason || 0}-${epNum}-${idx}`,
                quality: 1080,
                qualityLabel: '1080p Multi-Audio HLS',
                audio: pdLang,
                audioLanguages: audioLabels,
                url: wrapForLocalProxy(epMaster, true, proxyReady),
                downloadUrl: '',
                type: 'hls',
                name: `${pdTitle} - ${epLabel} (1080p HLS)`,
              });
            }
            if (sources.length > 0) {
              mapped.push({
                id: `mlbd-ep-${epSeason || 0}-${epNum}-${idx}`,
                label: epSeason
                  ? `S${String(epSeason).padStart(2, '0')}E${String(epNum).padStart(2, '0')} • ${epLabel}`
                  : epLabel,
                number: epNum,
                season: epSeason,
                kind: rawEpisodes.length === 1 && !epSeason ? 'movie' : 'episode',
                sources,
              });
            }
          }
          if (mapped.length > 0) {
            episodes = mapped;
            finalTitle = pdTitle || finalTitle;
            finalPoster = String(pd2.poster || finalPoster || '');
            language = pdLang;
            typeBadge = mapped.length > 1 || mapped[0].season ? 'SERIES' : typeBadge;
          }
        } catch {
          // keep inline player data
        }
      }
    }
  }

  return {
    title: finalTitle,
    path: itemPath,
    poster: finalPoster,
    qualityNote: decodeHtml(
      (html.match(/<div class=["']movie-info-view["'][\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || ''
    ),
    typeBadge,
    language,
    quality: extractInfo('Quality') || 'WEB-DL',
    genre: extractInfo('Genre') || 'Cinema',
    resolution: extractInfo('Resolution') || '1080p | 720p | 480p',
    releaseDate: extractInfo('Released') || '',
    storyline: decodeHtml(
      (html.match(/<p class=["']story-text["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] ||
        (html.match(/<meta name=["']description["'] content=["']([^"']+)["']/i) || [])[1] ||
        ''
    ),
    youtubeTrailerId:
      (html.match(/data-mlbd-trailer=["']([a-zA-Z0-9_-]{6,20})["']/i) || [])[1] || '',
    screenshots: Array.isArray(inlineData?.screenshots)
      ? inlineData.screenshots.map((s: any) => s?.url).filter(Boolean)
      : [],
    episodes,
    downloadButtons,
    cast: cast.slice(0, 12),
  };
}

export async function handleNativeMlbdFallback(
  pathAndQuery: string
): Promise<Record<string, any> | null> {
  if (!getNativeCapacitorHttp()) return null;

  try {
    const u = new URL(pathAndQuery, 'https://localhost');
    const route = u.pathname;

    if (route === '/api/mlbd/catalog') {
      const category = (u.searchParams.get('category') || '/').trim() || '/';
      const safeCat = sanitizeMirrorPath(category);
      if (!safeCat) return null;
      const page = Math.max(1, Math.min(2000, Math.floor(Number(u.searchParams.get('page') || 1)) || 1));
      const targetPath = page > 1 ? `${safeCat.replace(/\/+$/, '')}/page/${page}` : safeCat;
      const res = await fetchFromMirrors(targetPath);
      if (!res) return null;
      const parsed = parseMovieCards(res.html);
      return { ok: true, page, maxPage: parsed.maxPage, items: parsed.items };
    }

    if (route === '/api/mlbd/search') {
      const q = (u.searchParams.get('q') || '').trim().slice(0, 160);
      const page = Math.max(1, Math.min(2000, Math.floor(Number(u.searchParams.get('page') || 1)) || 1));
      if (!q) return { ok: true, items: [], maxPage: 1 };
      const targetPath = `/search?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`;
      const res = await fetchFromMirrors(targetPath);
      if (!res) return null;
      const parsed = parseMovieCards(res.html);
      return { ok: true, query: q, page, maxPage: parsed.maxPage, items: parsed.items };
    }

    if (route === '/api/mlbd/details') {
      const rawPath = (u.searchParams.get('path') || '').trim();
      const safePath = sanitizeMirrorPath(rawPath);
      if (!safePath) return null;
      const res = await fetchFromMirrors(safePath);
      if (!res) return null;
      const detail = await parseAndEnrichDetail(res.html, safePath, res.finalOrigin);
      return { ok: true, detail };
    }
  } catch {
    return null;
  }

  return null;
}
