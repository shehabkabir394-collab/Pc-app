import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

export interface MlbdCardItem {
  id: string;
  title: string;
  path: string;
  poster: string;
  quality: string;
  language: string;
  views: string;
  timeAgo: string;
  episodePill: string;
  typeBadge: 'MOVIE' | 'SERIES' | 'ANIME' | 'DRAMA';
  isAdult: boolean;
}

export interface MlbdStreamSource {
  id: string;
  quality: number;
  qualityLabel: string;
  audio: string;
  audioLanguages: string[];
  url: string;
  downloadUrl: string;
  type: string;
  name: string;
}

export interface MlbdEpisodeItem {
  id: string;
  label: string;
  number: number | null;
  season: number | null;
  kind: string;
  sources: MlbdStreamSource[];
}

export interface MlbdDownloadButton {
  label: string;
  url: string;
  quality: string;
  size: string;
  episode?: number | null;
  season?: number | null;
  episodeLabel?: string;
  isBatch?: boolean;
}

export interface MlbdMovieDetail {
  title: string;
  path: string;
  poster: string;
  qualityNote: string;
  typeBadge: 'MOVIE' | 'SERIES';
  language: string;
  quality: string;
  genre: string;
  resolution: string;
  releaseDate: string;
  storyline: string;
  youtubeTrailerId: string;
  screenshots: string[];
  episodes: MlbdEpisodeItem[];
  downloadButtons: MlbdDownloadButton[];
  cast: { name: string; role: string; photo: string; url: string }[];
}

const MIRROR_PORTALS = ['https://movielinkbd.com', 'https://movielinkbd.org'];

const MIRROR_NODES = [
  { id: 'alpha', origin: 'https://72skbh.movielinkbd.cx' },
  { id: 'beta', origin: 'https://movielinkbd.cx' },
  { id: 'gamma', origin: 'https://movielinkbd.tv' },
  { id: 'delta', origin: 'https://h5esed.movielinkbd.at' },
  { id: 'epsilon', origin: 'https://movielinkbd.at' },
  { id: 'zeta', origin: 'https://cmyyhb.movielinkbd.at' },
];

const discoveredMirrorOrigins = new Set<string>();
let lastPortalDiscoveryAt = 0;
let latestMlbdOrigin = MIRROR_NODES[0].origin;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function loadStableTokenSecret(): string {
  const fromEnv = (process.env.MEDIA_PROXY_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  const secretFile = path.join(os.tmpdir(), '.msbd-mlbd-token-secret');
  try {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(existing)) return existing;
  } catch {
    // generate below
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  } catch {
    // best-effort persistence
  }
  return generated;
}

const MLBD_TOKEN_SECRET = loadStableTokenSecret();

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !h ||
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (h.includes(':') || h.startsWith('[')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^(?:0x[\da-f]+|\d+)$/i.test(h)) return true;
  if (!h.includes('.')) return true;
  return false;
}

function isSafePublicUrl(raw: string): URL | null {
  try {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.length > 12_000) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443' && parsed.port !== '80') return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function signTokenPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', MLBD_TOKEN_SECRET)
    .update(`mlbd:${payloadB64}`)
    .digest('base64url')
    .slice(0, 32);
}

function encodeToken(rawUrl: string): string {
  const safe = isSafePublicUrl(rawUrl);
  if (!safe) return '';
  const payload = Buffer.from(safe.toString(), 'utf8').toString('base64url');
  const sig = signTokenPayload(payload);
  return `${payload}.${sig}`;
}

function decodeSignedToken(token: string): string {
  const trimmed = String(token || '').trim();
  if (!trimmed || trimmed.length > 12_000) return '';
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return '';
  const payload = trimmed.slice(0, dotIdx);
  const sig = trimmed.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]{8,}$/.test(payload) || !/^[A-Za-z0-9_-]{20,}$/.test(sig)) {
    return '';
  }
  const expectedSig = signTokenPayload(payload);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return '';
  }
  try {
    const decoded = Buffer.from(payload, 'base64url').toString('utf8');
    const safe = isSafePublicUrl(decoded);
    return safe ? safe.toString() : '';
  } catch {
    return '';
  }
}

function sanitizeRelativeMirrorPath(rawPath: string): string | null {
  const cleaned = String(rawPath || '').trim();
  if (!cleaned || cleaned.length > 500) return null;
  if (/[\r\n\0\\]/.test(cleaned)) return null;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      const allowedHost =
        MIRROR_NODES.some((n) => new URL(n.origin).hostname === parsed.hostname) ||
        discoveredMirrorOrigins.has(parsed.origin);
      if (!allowedHost && parsed.origin !== latestMlbdOrigin) return null;
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }
  if (cleaned.startsWith('//')) return null;
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function sanitizeRangeHeader(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  return /^bytes=\d*-\d*$/i.test(trimmed) ? trimmed : '';
}

async function fetchWithSafeRedirects(
  startUrl: string,
  opts: { method: 'GET' | 'HEAD'; headers: Record<string, string>; signal?: AbortSignal },
  maxHops = 6
): Promise<globalThis.Response> {
  let current = startUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    const safe = isSafePublicUrl(current);
    if (!safe) throw new Error('Blocked unsafe URL');
    const resp = await fetch(safe.toString(), {
      method: opts.method,
      headers: opts.headers,
      redirect: 'manual',
      signal: opts.signal,
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc || hop === maxHops) return resp;
      const nextParsed = isSafePublicUrl(new URL(loc, safe).toString());
      if (!nextParsed) throw new Error('Blocked unsafe redirect');
      current = nextParsed.toString();
      continue;
    }
    return resp;
  }
  throw new Error('Too many redirects');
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

function decodeHtmlEntities(str: string): string {
  return (str || '')
    .replace(/&ndash;|&#8211;/g, '–')
    .replace(/&mdash;|&#8212;/g, '—')
    .replace(/&#039;|&#8217;/g, "'")
    .replace(/&quot;|&#8220;|&#8221;/g, '"')
    .replace(/&amp;|&#038;/g, '&')
    .replace(/&bull;|&#8226;/g, '•')
    .replace(/&#8230;|&hellip;/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// LCG XOR Cipher Decoder (mlbdInlinePlayerData + data-dl decode)
function decodeMlbdCipher(base64Str: string, hexSeed: string, rounds: number): string {
  try {
    let x = parseInt(hexSeed, 16) >>> 0;
    for (let i = 0; i < rounds; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    }
    const raw = Buffer.from(base64Str.trim(), 'base64');
    const out = Buffer.alloc(raw.length);
    for (let j = 0; j < raw.length; j++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      out[j] = raw[j] ^ ((x >>> 16) & 255);
    }
    return out.toString('utf8');
  } catch {
    return '';
  }
}

async function discoverMirrorsFromPortal(force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && now - lastPortalDiscoveryAt < 5 * 60_000 && discoveredMirrorOrigins.size > 0) {
    return Array.from(discoveredMirrorOrigins);
  }
  lastPortalDiscoveryAt = now;
  const found = new Set<string>();
  const skipTlds = new Set(['com', 'org', 'app']);

  for (const portal of MIRROR_PORTALS) {
    try {
      const res = await fetch(`${portal}/`, {
        redirect: 'follow',
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
        },
      });
      if (!res.ok) continue;
      const html = await res.text();
      const matches = html.matchAll(/https:\/\/((?:[a-z0-9-]+\.)?movielinkbd\.([a-z]{2,10}))/gi);
      for (const m of matches) {
        const host = m[1].toLowerCase();
        const tld = m[2].toLowerCase();
        if (skipTlds.has(tld)) continue;
        const origin = `https://${host}`;
        found.add(origin);
        discoveredMirrorOrigins.add(origin);
      }
      if (found.size > 0) break;
    } catch {
      // try next portal
    }
  }

  // Prefer subdomain mirrors (e.g. https://72skbh.movielinkbd.cx) ahead of apex domains
  return Array.from(found).sort((a, b) => {
    const aSub = /^https:\/\/[a-z0-9-]+\.movielinkbd\./i.test(a) ? 0 : 1;
    const bSub = /^https:\/\/[a-z0-9-]+\.movielinkbd\./i.test(b) ? 0 : 1;
    return aSub - bSub;
  });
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

async function fetchFromMirrors(targetPath: string): Promise<{ html: string; finalOrigin: string }> {
  const cleanPath = sanitizeRelativeMirrorPath(targetPath);
  if (!cleanPath) {
    throw new Error('Invalid mirror path');
  }

  const knownOrigins = Array.from(
    new Set([latestMlbdOrigin, ...discoveredMirrorOrigins, ...MIRROR_NODES.map((n) => n.origin)])
  );

  const attempt = async (origin: string, timeoutMs: number) => {
    const res = await fetch(`${origin}${cleanPath}`, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
        Cookie: 'mlbd_show18=1; hide18On=false',
        Referer: `${origin}/`,
      },
    });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    if (!isValidMlbdHtml(html)) throw new Error('Incomplete or challenged HTML');
    const finalOrigin = new URL(res.url || `${origin}${cleanPath}`).origin;
    if (/^https:\/\/(?:[a-z0-9-]+\.)?movielinkbd\.[a-z]{2,10}$/i.test(finalOrigin)) {
      latestMlbdOrigin = finalOrigin;
      discoveredMirrorOrigins.add(finalOrigin);
    }
    return { html, finalOrigin };
  };

  try {
    return await Promise.any(knownOrigins.slice(0, 2).map((o) => attempt(o, 5500)));
  } catch {
    for (const o of knownOrigins.slice(2)) {
      try {
        return await attempt(o, 6500);
      } catch {
        // try next mirror
      }
    }
  }

  const discovered = await discoverMirrorsFromPortal(true);
  const tried = new Set(knownOrigins);
  const freshOrigins = discovered.filter((o) => !tried.has(o));
  for (const o of freshOrigins) {
    try {
      return await attempt(o, 6500);
    } catch {
      // try next discovered mirror
    }
  }

  throw new Error('All MovieStream BD mirrors unreachable');
}

export function parseMovieCards(html: string): { items: MlbdCardItem[]; maxPage: number } {
  const bodyIdx = html.indexOf('<body');
  const body = bodyIdx >= 0 ? html.slice(bodyIdx) : html;
  const blocks = body.split(/<div class="movie-card"/i).slice(1);
  const items: MlbdCardItem[] = [];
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

    const title = decodeHtmlEntities(titleMatch[1]);
    if (!title) continue;

    const posterMatch =
      chunk.match(/data-src=["'](https?:\/\/[^"']+)["']/i) ||
      chunk.match(/src=["'](https?:\/\/[^"']+)["']/i);
    const poster = posterMatch ? posterMatch[1].trim() : '';

    const quality = decodeHtmlEntities(
      (chunk.match(/<span class=["']quality["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || 'WEB-DL'
    );
    const language = decodeHtmlEntities(
      (chunk.match(/<span class=["']language["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || 'MULTI'
    );
    const views = decodeHtmlEntities(
      (chunk.match(/<span class=["']views-badge-top["'][^>]*>[\s\S]*?<\/i>\s*([^<]+)<\/span>/i) ||
        [])[1] || '2.4K'
    );
    const timeAgo = decodeHtmlEntities(
      (chunk.match(/<div class=["']upload-time["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] ||
        'Recently added'
    );
    const episodePill = decodeHtmlEntities(
      (chunk.match(/<span class=["']badge ep-badge[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ||
        [])[1] || ''
    );
    const isAdult =
      chunk.includes('data-18="1"') ||
      itemPath.toLowerCase().includes('18plus') ||
      episodePill.toUpperCase().includes('18+') ||
      /(?:\b(?:adult|erotic|erotica|xxx|porn|softcore|hentai|nsfw|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|uncut|unrated|charmsukh|gandi\s*baat|lust\s+stories|rasleela|kamasutra)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i.test(
        `${title} ${itemPath} ${episodePill}`
      );

    let typeBadge: MlbdCardItem['typeBadge'] = 'MOVIE';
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
    .filter((n) => !isNaN(n) && n > 0 && n <= 2000);
  const maxPage = pageMatches.length > 0 ? Math.max(...pageMatches) : 1;

  return { items, maxPage };
}

export function parseMovieDetail(html: string, itemPath: string, origin: string): MlbdMovieDetail {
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

  interface EpCardMarker {
    index: number;
    episode: number | null;
    season: number | null;
    episodeLabel: string;
    isBatch: boolean;
  }

  const epCardMarkers: EpCardMarker[] = [];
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
    const headingText = decodeHtmlEntities(headingMatch ? headingMatch[1] : '')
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

  const downloadButtons: MlbdDownloadButton[] = [];
  const seenDlUrls = new Set<string>();
  const seenDlKeys = new Set<string>();
  const dlRegex =
    /<a[^>]*data-dl=["']([^"']+)["'][^>]*data-ds=["']([^"']+)["'][^>]*data-dr=["'](\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(dlRegex)) {
    const decodedHref = decodeMlbdCipher(m[1], m[2], parseInt(m[3], 10) || 300);
    const label = decodeHtmlEntities(m[4]);
    if (!decodedHref) continue;
    const fullUrl = decodedHref.startsWith('http')
      ? decodedHref
      : `${origin}${decodedHref.startsWith('/') ? '' : '/'}${decodedHref}`;
    const tok = encodeToken(fullUrl);
    if (!tok) continue;

    const btnIdx = m.index ?? 0;
    let owner: EpCardMarker | null = null;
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

    // Look only at the tight window immediately before this button (never across prior </a> or far-away episode cards)
    const ownerBoundary = owner ? owner.index : 0;
    const rawBefore = html.slice(Math.max(ownerBoundary, btnIdx - 800), btnIdx);
    const afterLastAnchor = rawBefore.split(/<\/a>/i).pop() || '';
    const immediateChunk = afterLastAnchor.replace(/<script[\s\S]*?<\/script>/gi, '');
    const immediateHeadings = [...immediateChunk.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi)];
    const immediateHeading =
      immediateHeadings.length > 0
        ? decodeHtmlEntities(immediateHeadings[immediateHeadings.length - 1][1]).trim()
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
    const normalizedHref = fullUrl.replace(/\/+$/, '');
    const sigKey = `${effectiveOwner?.season ?? ''}|${effectiveOwner?.episode ?? ''}|${isPackButton ? 'b' : 's'}|${quality.toLowerCase()}|${size.toLowerCase()}`;
    if (seenDlUrls.has(normalizedHref) || (size && seenDlKeys.has(sigKey))) {
      continue;
    }
    seenDlUrls.add(normalizedHref);
    if (size) seenDlKeys.add(sigKey);

    downloadButtons.push({
      label: cleanLabel || 'Direct Download',
      url: `/api/mlbd/go?t=${encodeURIComponent(tok)}`,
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

  if (downloadButtons.some((b) => b.episode !== undefined && b.episode !== null)) {
    downloadButtons.sort((a, b) => {
      const seDiff = (a.season ?? 0) - (b.season ?? 0);
      if (seDiff !== 0) return seDiff;
      const aEp = a.episode ?? 999999;
      const bEp = b.episode ?? 999999;
      return aEp - bEp;
    });
  }

  const title =
    inlineData?.title ||
    decodeHtmlEntities((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || 'Movie Title');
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
    return m ? decodeHtmlEntities(m[1]) : '';
  };

  const cast: MlbdMovieDetail['cast'] = [];
  const castRegex =
    /<a class=["']mlbd-cast__p["'][^>]+href=["']([^"']+)["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["'][^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<small>([\s\S]*?)<\/small>/gi;
  for (const m of html.matchAll(castRegex)) {
    const name = decodeHtmlEntities(m[3]);
    if (name) cast.push({ url: m[1], photo: m[2], name, role: decodeHtmlEntities(m[4]) });
  }

  const episodes: MlbdEpisodeItem[] = Array.isArray(inlineData?.episodes)
    ? inlineData.episodes
        .map((ep: any, idx: number): MlbdEpisodeItem => {
          const sources: MlbdStreamSource[] = Array.isArray(ep.sources)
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
                  const dlTok = encodeToken(fullDl);
                  const q = Number(s.quality) || 720;
                  return {
                    id: String(s.id || `src-${idx}-${q}-${sIdx}`),
                    quality: q,
                    qualityLabel: String(s.quality_label || `${q}p`),
                    audio: String(s.audio || 'Multi Audio'),
                    audioLanguages: Array.isArray(s.audio_languages)
                      ? s.audio_languages.map(String)
                      : [String(s.audio || 'Original')],
                    url: streamUrl,
                    downloadUrl: dlTok ? `/api/mlbd/go?t=${encodeURIComponent(dlTok)}` : '',
                    type: String(s.type || 'mp4').toLowerCase(),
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
        .filter((e: MlbdEpisodeItem) => e.sources.length > 0)
    : [];

  return {
    title,
    path: itemPath,
    poster,
    qualityNote: decodeHtmlEntities(
      (html.match(/<div class=["']movie-info-view["'][\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] ||
        ''
    ),
    typeBadge: inlineData?.content_type === 'series' || episodes.length > 1 ? 'SERIES' : 'MOVIE',
    language: extractInfo('Language') || 'Multi Audio',
    quality: extractInfo('Quality') || 'WEB-DL',
    genre: extractInfo('Genre') || 'Cinema',
    resolution: extractInfo('Resolution') || '1080p | 720p | 480p',
    releaseDate: extractInfo('Released') || '',
    storyline: decodeHtmlEntities(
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

// Upgraded `/p/<token>` (`window.__PD2`) -> Direct MP4 + 1080p Multi-Audio HLS Extractor
async function enrichWithPd2Player(
  html: string,
  itemPath: string,
  origin: string,
  detail: MlbdMovieDetail
): Promise<MlbdMovieDetail> {
  const iframeMatch =
    html.match(/<iframe[^>]*id=["']mlbdHdFrame["'][^>]*src=["']([^"']+)["']/i) ||
    html.match(/<iframe[^>]*src=["']([^"']+)["'][^>]*id=["']mlbdHdFrame["']/i) ||
    html.match(/src=["'](\/p\/[A-Za-z0-9_-]{12,})["']/i);
  if (!iframeMatch?.[1]) return detail;

  const playerUrl = iframeMatch[1].startsWith('http')
    ? iframeMatch[1]
    : `${origin}${iframeMatch[1].startsWith('/') ? '' : '/'}${iframeMatch[1]}`;
  if (!isSafePublicUrl(playerUrl)) return detail;

  try {
    let pRes: globalThis.Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resAttempt = await fetchWithSafeRedirects(playerUrl, {
          method: 'GET',
          headers: {
            'User-Agent': UA,
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            Referer: `${origin}${itemPath.startsWith('/') ? itemPath : `/${itemPath}`}`,
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (resAttempt.ok) {
          pRes = resAttempt;
          break;
        }
      } catch {
        // retry once on transient mirror timeout/error
      }
    }
    if (!pRes) return detail;
    const pHtml = await pRes.text();
    const pdMatch = pHtml.match(/window\.__PD2\s*=\s*(\{[\s\S]*?\})\s*;/);
    if (!pdMatch?.[1]) return detail;

    const pd2 = JSON.parse(pdMatch[1]) as any;
    const pdLang = String(pd2.langs || detail.language || 'Multi Audio');
    const pdTitle = String(pd2.title || detail.title);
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

    const mapped: MlbdEpisodeItem[] = [];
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

      const sources: MlbdStreamSource[] = [];
      const epMp4 = normalizeCdnUrl(String(ep.mp4 || '').trim());
      const epMaster = String(ep.master || '').trim();

      if (epMp4.startsWith('http')) {
        const tok = encodeToken(epMp4);
        if (tok) {
          sources.push({
            id: `mlbd-mp4-${epSeason || 0}-${epNum}-${idx}`,
            quality: 720,
            qualityLabel: 'HD Direct MP4',
            audio: pdLang,
            audioLanguages: audioLabels,
            url: `/api/mlbd-stream.mp4?t=${encodeURIComponent(tok)}`,
            downloadUrl: `/api/mlbd-stream.mp4?t=${encodeURIComponent(tok)}&dl=1`,
            type: 'mp4',
            name: `${pdTitle} - ${epLabel} (MP4)`,
          });
        }
      }
      if (epMaster.startsWith('http')) {
        const tok = encodeToken(epMaster);
        if (tok) {
          sources.push({
            id: `mlbd-hls-${epSeason || 0}-${epNum}-${idx}`,
            quality: 1080,
            qualityLabel: '1080p Multi-Audio HLS',
            audio: pdLang,
            audioLanguages: audioLabels,
            url: `/api/mlbd-hls.m3u8?t=${encodeURIComponent(tok)}`,
            downloadUrl: '',
            type: 'hls',
            name: `${pdTitle} - ${epLabel} (1080p HLS)`,
          });
        }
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
      return {
        ...detail,
        title: pdTitle || detail.title,
        poster: String(pd2.poster || detail.poster || ''),
        language: pdLang,
        typeBadge: mapped.length > 1 || mapped[0].season ? 'SERIES' : detail.typeBadge,
        episodes: mapped,
      };
    }
  } catch {
    // fallback to inline player data
  }
  return detail;
}

export function createMovieLinkBdRouter(): Router {
  const router = express.Router();

  // 1. Catalog: GET /api/mlbd/catalog?category=/&page=1
  router.get('/api/mlbd/catalog', async (req: Request, res: Response) => {
    try {
      const category = String(req.query.category || '/').trim() || '/';
      const safeCategory = sanitizeRelativeMirrorPath(category);
      if (!safeCategory || /^https?:\/\//i.test(category)) {
        res.status(400).json({ ok: false, error: 'Invalid category path' });
        return;
      }
      const page = Math.max(1, Math.min(2000, Math.floor(Number(req.query.page || 1)) || 1));
      const targetPath =
        page > 1 ? `${safeCategory.replace(/\/+$/, '')}/page/${page}` : safeCategory;
      const { html } = await fetchFromMirrors(targetPath);
      const parsed = parseMovieCards(html);
      res.json({ ok: true, page, maxPage: parsed.maxPage, items: parsed.items });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Catalog fetch failed' });
    }
  });

  // 2. Search: GET /api/mlbd/search?q=pushpa&page=1
  router.get('/api/mlbd/search', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '').trim().slice(0, 160);
      const page = Math.max(1, Math.min(2000, Math.floor(Number(req.query.page || 1)) || 1));
      if (!q) {
        res.json({ ok: true, items: [], maxPage: 1 });
        return;
      }
      const targetPath = `/search?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`;
      const { html } = await fetchFromMirrors(targetPath);
      const parsed = parseMovieCards(html);
      res.json({ ok: true, query: q, page, maxPage: parsed.maxPage, items: parsed.items });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Search failed' });
    }
  });

  // 3. Movie/Series Details & Streams: GET /api/mlbd/details?path=/movie/...
  router.get('/api/mlbd/details', async (req: Request, res: Response) => {
    try {
      const rawPath = String(req.query.path || '').trim();
      const safePath = sanitizeRelativeMirrorPath(rawPath);
      if (!safePath || /^https?:\/\//i.test(rawPath)) {
        res.status(400).json({ ok: false, error: 'Invalid or missing path' });
        return;
      }
      const { html, finalOrigin } = await fetchFromMirrors(safePath);
      let detail = parseMovieDetail(html, safePath, finalOrigin);
      detail = await enrichWithPd2Player(html, safePath, finalOrigin, detail);
      if (detail.episodes.length === 0) {
        try {
          const retry = await fetchFromMirrors(safePath);
          const retryDetail = await enrichWithPd2Player(
            retry.html,
            safePath,
            retry.finalOrigin,
            parseMovieDetail(retry.html, safePath, retry.finalOrigin)
          );
          if (retryDetail.episodes.length > 0) {
            detail = {
              ...retryDetail,
              downloadButtons:
                retryDetail.downloadButtons.length > 0
                  ? retryDetail.downloadButtons
                  : detail.downloadButtons,
            };
          } else if (detail.downloadButtons.length === 0 && retryDetail.downloadButtons.length > 0) {
            detail = retryDetail;
          }
        } catch {
          // keep original detail response
        }
      }
      res.json({ ok: true, detail });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Detail fetch failed' });
    }
  });

  // 4. HLS Manifest Rewriter Proxy: GET /api/mlbd-hls(.m3u8)?t=...
  const handleMlbdHls = async (req: Request, res: Response, next: NextFunction) => {
    if (req.query.k) {
      next();
      return;
    }
    const targetUrl = decodeSignedToken(String(req.query.t || ''));
    if (!targetUrl) {
      res.status(400).send('Invalid or expired HLS token');
      return;
    }

    try {
      const upstream = await fetchWithSafeRedirects(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': UA,
          Referer: `${latestMlbdOrigin}/`,
          Origin: latestMlbdOrigin,
          Accept: '*/*',
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok) {
        res.status(upstream.status).send(`Upstream HTTP ${upstream.status}`);
        return;
      }
      const baseUrl = new URL(targetUrl);
      const rewriteUri = (rawRef: string, forcePlaylist = false) => {
        const abs = new URL(rawRef.trim(), baseUrl).href;
        const tok = encodeToken(abs);
        if (!tok) return '';
        const isSub = forcePlaylist || /\.m3u8(\?|$)/i.test(abs) || /\/(?:hls|hly|m|vsub)\//i.test(abs);
        return isSub
          ? `/api/mlbd-hls.m3u8?t=${encodeURIComponent(tok)}`
          : `/api/mlbd-stream.mp4?t=${encodeURIComponent(tok)}`;
      };
      let nextLineIsPlaylist = false;
      const rewritten = (await upstream.text())
        .split(/\r?\n/)
        .map((line) => {
          const t = line.trim();
          if (!t) return line;
          if (t.startsWith('#')) {
            if (/^#EXT-X-STREAM-INF/i.test(t)) {
              nextLineIsPlaylist = true;
            }
            if (t.includes('URI="')) {
              const isMedia = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF)/i.test(t);
              return line.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${rewriteUri(u, isMedia)}"`);
            }
            return line;
          }
          const force = nextLineIsPlaylist;
          nextLineIsPlaylist = false;
          return rewriteUri(t, force);
        })
        .join('\n');

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(rewritten);
    } catch {
      res.status(502).send('HLS proxy error');
    }
  };
  router.get(['/api/mlbd-hls', '/api/mlbd-hls.m3u8'], handleMlbdHls);

  function sanitizeBrandedFilename(
    raw: string,
    upstreamContentType = '',
    upstreamCd = '',
    sourceUrl = ''
  ): string {
    const extRe = /\.(mp4|mkv|webm|mov|avi|m4v|zip|rar|7z|tar|gz)$/i;
    const extFromUpstream = (() => {
      const cdMatch = upstreamCd.match(/filename\*?=[^;]*\.([a-z0-9]{2,5})["']?(?:;|$)/i);
      if (cdMatch?.[1] && /^(mp4|mkv|webm|mov|avi|m4v|zip|rar|7z|tar|gz)$/i.test(cdMatch[1])) {
        return `.${cdMatch[1].toLowerCase()}`;
      }
      const ct = upstreamContentType.toLowerCase();
      if (ct.includes('zip')) return '.zip';
      if (ct.includes('x-rar') || ct.includes('vnd.rar')) return '.rar';
      if (ct.includes('7z-compressed')) return '.7z';
      if (ct.includes('matroska') || ct.includes('mkv')) return '.mkv';
      if (ct.includes('webm')) return '.webm';
      if (ct.includes('quicktime')) return '.mov';
      if (sourceUrl) {
        try {
          const urlMatch = new URL(sourceUrl).pathname.match(extRe);
          if (urlMatch) return urlMatch[0].toLowerCase();
        } catch {
          const rawMatch = sourceUrl.match(/\.(mp4|mkv|webm|mov|avi|m4v|zip|rar|7z|tar|gz)(?:$|\?)/i);
          if (rawMatch) return `.${rawMatch[1].toLowerCase()}`;
        }
      }
      return '.mp4';
    })();

    const fromCd = (() => {
      const utf8Match = upstreamCd.match(/filename\*=UTF-8''([^;\r\n]+)/i);
      if (utf8Match?.[1]) {
        try {
          return decodeURIComponent(utf8Match[1]);
        } catch {
          return utf8Match[1];
        }
      }
      const plainMatch = upstreamCd.match(/filename="([^"]+)"/i);
      return plainMatch?.[1] || '';
    })();

    const baseSource = (raw || fromCd || 'MovieStreamBD-Video').trim();
    const cleaned = baseSource
      .replace(/movielink\s*bd(?:\.(?:com|org|cx|tv|at|app|net))?\s*[-–:|]?\s*/gi, '')
      .replace(/[\r\n"]/g, '')
      .replace(/[<>:/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);

    const withoutExt = cleaned.replace(extRe, '').trim() || 'Video';
    const branded = /^moviestream\s*bd/i.test(withoutExt)
      ? withoutExt
      : `MovieStreamBD - ${withoutExt}`;

    // Preserve real container/archive extension when upstream serves ZIP/RAR/7Z/MKV/WebM/MOV
    const explicitMatch = cleaned.match(extRe);
    const chosenExt =
      extFromUpstream !== '.mp4'
        ? extFromUpstream
        : explicitMatch
          ? explicitMatch[0].toLowerCase()
          : '.mp4';

    return `${branded}${chosenExt}`;
  }

  function isArchiveOrMediaContentType(ct: string): boolean {
    const low = ct.toLowerCase();
    return (
      low.startsWith('video/') ||
      low.includes('octet-stream') ||
      low.includes('application/zip') ||
      low.includes('x-zip') ||
      low.includes('x-rar') ||
      low.includes('vnd.rar') ||
      low.includes('7z-compressed')
    );
  }

  function isLikelyDirectVideoUrl(rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      const p = u.pathname.toLowerCase();
      if (/^fsl-cdn\./.test(host) && host.endsWith('.workers.dev')) return true;
      if (host.endsWith('.workers.dev') && p.startsWith('/d/')) return true;
      if (/^fsl\.movielink\.tv$/.test(host)) return true;
      if (/\.(mp4|mkv|webm|mov|m4v|zip|rar|7z|tar|gz)(?:$|\?)/i.test(rawUrl)) return true;
      return false;
    } catch {
      return false;
    }
  }

  function isMlbdHostUrl(rawUrl: string): boolean {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return /(?:^|\.)movielinkbd\.[a-z]{2,10}$/i.test(host);
    } catch {
      return false;
    }
  }

  const resolvedDownloadCache = new Map<string, { directUrl: string; expiresAt: number }>();

  function cacheResolvedDownload(key: string, directUrl: string): string {
    if (resolvedDownloadCache.size >= 500) {
      const oldestKey = resolvedDownloadCache.keys().next().value;
      if (oldestKey) resolvedDownloadCache.delete(oldestKey);
    }
    resolvedDownloadCache.set(key, { directUrl, expiresAt: Date.now() + 10 * 60_000 });
    return directUrl;
  }

  function extractDirectCdnFromHtml(html: string, baseUrl: string): string {
    const fslMatch = html.match(/https:\/\/fsl-cdn\.[a-z0-9.-]+\.workers\.dev\/d\/[^\s"'<>\\]+/i);
    if (fslMatch?.[0]) {
      const clean = fslMatch[0].replace(/&amp;/g, '&');
      if (isSafePublicUrl(clean)) return clean;
    }

    const workersMatch = html.match(/https:\/\/[a-z0-9.-]+\.workers\.dev\/d\/[^\s"'<>\\]+/i);
    if (workersMatch?.[0]) {
      const clean = workersMatch[0].replace(/&amp;/g, '&');
      if (isSafePublicUrl(clean)) return clean;
    }

    const fslTvMatch = html.match(/https:\/\/fsl\.movielink\.tv\/[^\s"'<>\\]+/i);
    if (fslTvMatch?.[0]) {
      const clean = fslTvMatch[0].replace(/&amp;/g, '&');
      if (isSafePublicUrl(clean)) return clean;
    }

    for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)) {
      const rawHref = m[1].replace(/&amp;/g, '&').trim();
      if (!rawHref || /^(?:javascript|mailto|tel|#)/i.test(rawHref)) continue;
      if (/1dm-guide|movielinkbd\.com\/cdn|t\.me|telegram|facebook|twitter|whatsapp|bootstrap|font-awesome/i.test(rawHref)) {
        continue;
      }
      try {
        const abs = new URL(rawHref, baseUrl).toString();
        if (isLikelyDirectVideoUrl(abs) && isSafePublicUrl(abs)) {
          return abs;
        }
      } catch {
        // ignore invalid href
      }
    }

    return '';
  }

  async function resolveMlbdDirectDownload(startUrl: string): Promise<string | null> {
    const safeStart = isSafePublicUrl(startUrl);
    if (!safeStart) return null;
    const key = safeStart.toString();

    if (isLikelyDirectVideoUrl(key)) return key;

    const cached = resolvedDownloadCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.directUrl;
    }

    let current = key;

    // 1. Resolve fifadekho.com gateway if encountered
    if (/fifadekho\.com\/[a-z0-9]+/i.test(current) && !current.includes('view=links')) {
      try {
        const gwRes = await fetchWithSafeRedirects(`${current.replace(/\/+$/, '')}?view=links`, {
          method: 'GET',
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(7000),
        });
        if (gwRes.ok) {
          const gwHtml = await gwRes.text();
          const direct = extractDirectCdnFromHtml(gwHtml, gwRes.url || current);
          if (direct) return cacheResolvedDownload(key, direct);
          const m = gwHtml.match(
            /<a\s+href=["'](https?:\/\/(?:hubcloud|new\d*\.xcloud|gdflix)[^"']+)["'][^>]*class=["'][^"']*nl-link-btn/i
          );
          if (m?.[1] && isSafePublicUrl(m[1])) {
            current = m[1];
          }
        }
      } catch {
        // continue
      }
    }

    if (isLikelyDirectVideoUrl(current)) return cacheResolvedDownload(key, current);

    // 2. Resolve *.movielinkbd.* /file/<token> gateway pages server-side -> direct FSL CDN URL
    try {
      const origin = new URL(current).origin;
      const pageRes = await fetchWithSafeRedirects(current, {
        method: 'GET',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
          Referer: `${origin}/`,
        },
        signal: AbortSignal.timeout(8000),
      });

      const finalPageUrl = pageRes.url || current;
      const ct = (pageRes.headers.get('content-type') || '').toLowerCase();
      if (pageRes.ok && isArchiveOrMediaContentType(ct)) {
        if (isSafePublicUrl(finalPageUrl)) {
          return cacheResolvedDownload(key, finalPageUrl);
        }
      }

      if (!pageRes.ok) return null;
      const html = await pageRes.text();

      const inlineDirect = extractDirectCdnFromHtml(html, finalPageUrl);
      if (inlineDirect) return cacheResolvedDownload(key, inlineDirect);

      // Extract download server rows (`a.dlh-arow`) and prioritize FSL / One Click / Direct servers
      const rowCandidates: Array<{ url: string; priority: number }> = [];
      const seenRows = new Set<string>();
      for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,600}?)<\/a>/gi)) {
        const tag = m[0];
        if (!/dlh-arow|nl-link-btn/i.test(tag)) continue;
        const text = decodeHtmlEntities(m[2]).toLowerCase();
        if (/telegram|t\.me|tutorial|guide|how2download|join/i.test(text)) continue;
        let absUrl = '';
        try {
          absUrl = new URL(m[1].replace(/&amp;/g, '&').trim(), finalPageUrl).toString();
        } catch {
          continue;
        }
        if (!absUrl || seenRows.has(absUrl) || /t\.me|telegram/i.test(absUrl)) continue;
        if (!isSafePublicUrl(absUrl)) continue;
        seenRows.add(absUrl);

        if (isLikelyDirectVideoUrl(absUrl)) {
          return cacheResolvedDownload(key, absUrl);
        }

        let priority = 50;
        if (/fsl|fastest|resume/i.test(text)) priority = 1;
        else if (/one\s*click|direct|instant|fast/i.test(text)) priority = 2;
        else if (/gp\s*high|google/i.test(text)) priority = 10;
        rowCandidates.push({ url: absUrl, priority });
      }

      rowCandidates.sort((a, b) => a.priority - b.priority);

      for (const cand of rowCandidates.slice(0, 3)) {
        try {
          const hopRes = await fetchWithSafeRedirects(cand.url, {
            method: 'GET',
            headers: {
              'User-Agent': UA,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
              Referer: finalPageUrl,
            },
            signal: AbortSignal.timeout(7000),
          });
          const hopUrl = hopRes.url || cand.url;
          const hopCt = (hopRes.headers.get('content-type') || '').toLowerCase();
          if (hopRes.ok && isArchiveOrMediaContentType(hopCt)) {
            if (isSafePublicUrl(hopUrl)) return cacheResolvedDownload(key, hopUrl);
          }
          if (!hopRes.ok) continue;
          const hopHtml = await hopRes.text();
          const directFromHop = extractDirectCdnFromHtml(hopHtml, hopUrl);
          if (directFromHop) return cacheResolvedDownload(key, directFromHop);
        } catch {
          // try next server candidate
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  async function streamProxiedMedia(
    req: Request,
    res: Response,
    targetUrl: string,
    isDownload: boolean,
    rawFilename: string
  ): Promise<void> {
    if (isDownload) {
      req.setTimeout(0);
      res.setTimeout(0);
      res.socket?.setKeepAlive?.(true, 30_000);
      res.socket?.setNoDelay?.(true);
    }

    const baseHeaders: Record<string, string> = {
      'User-Agent': UA,
      Referer: `${latestMlbdOrigin}/`,
      Origin: latestMlbdOrigin,
      Accept: '*/*',
    };
    const headers: Record<string, string> = { ...baseHeaders };
    const safeRange = sanitizeRangeHeader(
      typeof req.headers.range === 'string' ? req.headers.range : undefined
    );
    if (safeRange) headers.Range = safeRange;

    let clientClosed = false;
    let controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), 16_000);
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        controller.abort();
      }
    });

    try {
      const upstream = await fetchWithSafeRedirects(targetUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        signal: controller.signal,
      });
      clearTimeout(connectTimer);
      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).send(`Upstream HTTP ${upstream.status}`);
        return;
      }
      const upstreamCt = (upstream.headers.get('content-type') || '').toLowerCase();
      const upstreamCd = upstream.headers.get('content-disposition') || '';
      const safeFilename = sanitizeBrandedFilename(
        rawFilename,
        upstreamCt,
        upstreamCd,
        upstream.url || targetUrl
      );
      const extLow = path.extname(safeFilename).toLowerCase();
      const inferredMime =
        extLow === '.zip'
          ? 'application/zip'
          : extLow === '.rar'
            ? 'application/vnd.rar'
            : extLow === '.7z'
              ? 'application/x-7z-compressed'
              : extLow === '.mkv'
                ? 'video/x-matroska'
                : extLow === '.webm'
                  ? 'video/webm'
                  : extLow === '.mov'
                    ? 'video/quicktime'
                    : extLow === '.avi'
                      ? 'video/x-msvideo'
                      : 'video/mp4';
      const responseCt =
        isDownload && (!upstreamCt || upstreamCt.startsWith('image/') || upstreamCt === 'application/octet-stream')
          ? inferredMime
          : upstream.headers.get('content-type') || inferredMime;
      const asciiFilename = safeFilename.replace(/[^\x20-\x7E]/g, '_') || `MovieStreamBD-Video${extLow || '.mp4'}`;

      res.status(upstream.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Disposition');
      res.setHeader('Content-Type', responseCt);
      res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
      if (isDownload) {
        res.setHeader('Cache-Control', 'no-store');
      }
      const len = upstream.headers.get('content-length');
      const range = upstream.headers.get('content-range');
      if (len) res.setHeader('Content-Length', len);
      if (range) res.setHeader('Content-Range', range);
      if (isDownload) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(safeFilename)}`
        );
      }
      if (!upstream.body || req.method === 'HEAD') {
        res.end();
        return;
      }

      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      // Determine exact expected byte span for seamless Range resume on dropped CDN connections
      let startByte = 0;
      let endByte: number | null = null;
      let expectedBytes = 0;
      let canRetry = (upstream.headers.get('accept-ranges') || '').toLowerCase() !== 'none' || upstream.status === 206;
      const crMatch = (range || '').match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
      if (crMatch) {
        const s = Number(crMatch[1]);
        const e = Number(crMatch[2]);
        if (Number.isFinite(s) && Number.isFinite(e) && e >= s) {
          startByte = s;
          endByte = e;
          expectedBytes = e - s + 1;
          canRetry = true;
        }
      } else {
        const clNum = Number(len || 0);
        if (Number.isFinite(clNum) && clNum > 0) {
          expectedBytes = clNum;
          endByte = clNum - 1;
        }
      }

      let currentResp = upstream;
      let sentBytes = 0;
      let retries = 0;
      const maxRetries = 6;
      const stallTimeoutMs = 35_000;

      while (true) {
        if (clientClosed || res.destroyed || res.writableEnded) {
          if (currentResp.body) void currentResp.body.cancel().catch(() => {});
          return;
        }
        const body = currentResp.body;
        if (!body) {
          if (expectedBytes > 0 && sentBytes < expectedBytes) {
            if (!res.writableEnded && !res.destroyed) res.destroy(new Error('Stream body missing'));
            return;
          }
          if (!res.writableEnded) res.end();
          return;
        }

        const reader = body.getReader();
        let streamError: unknown = null;
        let lastChunkAt = Date.now();
        const stallInterval = setInterval(() => {
          if (clientClosed || res.destroyed || res.writableEnded) {
            clearInterval(stallInterval);
            return;
          }
          if (Date.now() - lastChunkAt > stallTimeoutMs) {
            clearInterval(stallInterval);
            streamError = new Error('MLBD stream stalled');
            void reader.cancel().catch(() => {});
          }
        }, 4000);

        try {
          while (true) {
            if (clientClosed || res.destroyed || res.writableEnded) {
              void reader.cancel().catch(() => {});
              return;
            }
            const readRes = await reader.read();
            lastChunkAt = Date.now();
            if (readRes.done) break;
            if (readRes.value && readRes.value.byteLength > 0 && !res.destroyed && !res.writableEnded) {
              const v = readRes.value;
              let chunk = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
              if (expectedBytes > 0 && sentBytes + chunk.byteLength > expectedBytes) {
                const allowed = expectedBytes - sentBytes;
                if (allowed <= 0) break;
                chunk = chunk.subarray(0, allowed);
              }
              const ok = res.write(chunk);
              sentBytes += chunk.byteLength;
              if (!ok && !res.destroyed && !res.writableEnded) {
                await new Promise<void>((resolve) => {
                  const doneDrain = () => {
                    res.off('drain', doneDrain);
                    res.off('close', doneDrain);
                    res.off('error', doneDrain);
                    resolve();
                  };
                  res.once('drain', doneDrain);
                  res.once('close', doneDrain);
                  res.once('error', doneDrain);
                });
              }
              if (expectedBytes > 0 && sentBytes >= expectedBytes) {
                void reader.cancel().catch(() => {});
                break;
              }
            }
          }
        } catch (err) {
          streamError = err;
          void reader.cancel().catch(() => {});
        } finally {
          clearInterval(stallInterval);
        }

        if (clientClosed || res.destroyed || res.writableEnded) return;
        const complete = expectedBytes > 0 ? sentBytes >= expectedBytes : !streamError;
        if (complete) {
          if (!res.writableEnded) res.end();
          return;
        }

        if (!canRetry || retries >= maxRetries || sentBytes <= 0) {
          if (!res.writableEnded && !res.destroyed) {
            res.destroy(new Error('Stream proxy truncated before completion'));
          }
          return;
        }

        retries += 1;
        await new Promise((r) => setTimeout(r, Math.min(8000, 600 * retries)));
        if (clientClosed || res.destroyed || res.writableEnded) return;

        const resumeStart = startByte + sentBytes;
        const resumeRange =
          endByte !== null && endByte >= resumeStart
            ? `bytes=${resumeStart}-${endByte}`
            : `bytes=${resumeStart}-`;

        controller = new AbortController();
        const retryTimer = setTimeout(() => controller.abort(), 16_000);
        try {
          const nextResp = await fetchWithSafeRedirects(targetUrl, {
            method: 'GET',
            headers: { ...baseHeaders, Range: resumeRange },
            signal: controller.signal,
          });
          clearTimeout(retryTimer);
          if (nextResp.status !== 206 || !nextResp.body) {
            if (nextResp.body) void nextResp.body.cancel().catch(() => {});
            if (
              nextResp.status >= 400 &&
              nextResp.status < 500 &&
              nextResp.status !== 408 &&
              nextResp.status !== 429
            ) {
              canRetry = false;
            }
            continue;
          }
          const nextCr = nextResp.headers.get('content-range') || '';
          const nextMatch = nextCr.match(/bytes\s+(\d+)-/i);
          if (!nextMatch || Number(nextMatch[1]) !== resumeStart) {
            void nextResp.body.cancel().catch(() => {});
            canRetry = false;
            continue;
          }
          currentResp = nextResp;
        } catch {
          clearTimeout(retryTimer);
        }
      }
    } catch {
      clearTimeout(connectTimer);
      if (!res.headersSent) res.status(502).send('Stream proxy interrupted');
      else if (!res.writableEnded && !res.destroyed) res.destroy(new Error('Stream proxy interrupted'));
    }
  }

  // 5. Direct MP4 & HLS Segment Byte-Range Proxy: GET/HEAD /api/mlbd-stream(.mp4)?t=...
  const handleMlbdStreamProxy = async (req: Request, res: Response, next: NextFunction) => {
    if (req.query.k) {
      next();
      return;
    }
    const targetUrl = decodeSignedToken(String(req.query.t || ''));
    if (!targetUrl) {
      res.status(400).send('Invalid or expired stream token');
      return;
    }

    const isDownload = String(req.query.dl || '0') === '1' || String(req.query.download || '0') === '1';
    const rawFilename = String(req.query.filename || '');
    await streamProxiedMedia(req, res, targetUrl, isDownload, rawFilename);
  };
  router.get(['/api/mlbd-stream', '/api/mlbd-stream.mp4'], handleMlbdStreamProxy);
  router.head(['/api/mlbd-stream', '/api/mlbd-stream.mp4'], handleMlbdStreamProxy);

  // 6. Direct Download Proxy (resolves gateway pages server-side — NEVER redirects to MovieLinkBD)
  const handleMlbdDownloadGo = async (req: Request, res: Response) => {
    const target = decodeSignedToken(String(req.query.t || ''));
    if (!target) {
      res.status(400).send('Invalid download link');
      return;
    }

    const rawFilename = String(req.query.filename || '');
    const resolved = await resolveMlbdDirectDownload(target);

    if (resolved && !isMlbdHostUrl(resolved)) {
      await streamProxiedMedia(req, res, resolved, true, rawFilename);
      return;
    }

    // Never redirect users to external movielinkbd.* pages — respond cleanly inside MovieStream BD
    const wantsJson = String(req.headers.accept || '').includes('application/json') || req.query.format === 'json';
    if (wantsJson) {
      res.status(502).json({
        ok: false,
        error: 'Direct MovieStream BD download mirror is temporarily unavailable. Please try another quality or Direct MP4 link.',
      });
      return;
    }

    res
      .status(502)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>MovieStream BD — Download Unavailable</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#050711;color:#f3f5f8;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box}
    .card{max-width:420px;width:100%;background:#0b1328;border:1px solid rgba(248,113,113,.3);border-radius:20px;padding:28px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.6)}
    .brand{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#f87171;font-weight:700;margin-bottom:8px}
    h1{font-size:20px;margin:0 0 10px}
    p{font-size:14px;line-height:1.55;color:#98a2b3;margin:0 0 22px}
    button{background:#ef4444;color:#fff;border:0;border-radius:12px;padding:12px 20px;font-weight:700;font-size:14px;cursor:pointer}
    button:hover{background:#dc2626}
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">MovieStream BD</div>
    <h1>Mirror Temporarily Busy</h1>
    <p>This quality mirror could not be fetched directly right now. Go back and select another quality or the HD Direct MP4 link inside MovieStream BD.</p>
    <button onclick="history.back()">Back to MovieStream BD</button>
  </div>
</body>
</html>`);
  };
  interface ResolvedServerOption {
    id: string;
    name: string;
    badge: string;
    subtitle: string;
    url: string;
    isDirect: boolean;
    supportsResume: boolean;
    ext: string;
  }

  interface ResolvedServersPayload {
    ok: boolean;
    fileName: string;
    fileSize: string;
    qualityBadge: string;
    format: string;
    servers: ResolvedServerOption[];
  }

  const serverListCache = new Map<string, { payload: ResolvedServersPayload; expiresAt: number }>();

  async function resolveMlbdDownloadServers(
    startUrl: string,
    requestedFilename: string
  ): Promise<ResolvedServersPayload> {
    const safeStart = isSafePublicUrl(startUrl);
    if (!safeStart) {
      return { ok: false, fileName: '', fileSize: '', qualityBadge: '', format: '', servers: [] };
    }
    const key = safeStart.toString();
    const cached = serverListCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const servers: ResolvedServerOption[] = [];
    const seenTargetUrls = new Set<string>();

    const pushDirectServer = (
      rawDirectUrl: string,
      name: string,
      badge: string,
      subtitle: string,
      preferredFileName: string
    ) => {
      const safe = isSafePublicUrl(rawDirectUrl);
      if (!safe || isMlbdHostUrl(safe.toString())) return;
      const cleanDirect = safe.toString();
      if (seenTargetUrls.has(cleanDirect)) return;
      seenTargetUrls.add(cleanDirect);
      const tok = encodeToken(cleanDirect);
      if (!tok) return;
      const extMatch =
        preferredFileName.match(/\.(zip|rar|7z|mkv|mp4|webm|mov|avi)$/i) ||
        cleanDirect.match(/\.(zip|rar|7z|mkv|mp4|webm|mov|avi)(?:$|\?)/i);
      const ext = (extMatch?.[1] || 'mp4').toUpperCase();
      const qs = new URLSearchParams({ t: tok, dl: '1' });
      if (preferredFileName) qs.set('filename', preferredFileName);
      servers.push({
        id: `srv_${servers.length + 1}`,
        name,
        badge,
        subtitle,
        url: `/api/mlbd-stream.mp4?${qs.toString()}`,
        isDirect: true,
        supportsResume: true,
        ext,
      });
    };

    // If token already points directly to a CDN video file
    if (isLikelyDirectVideoUrl(key)) {
      const cleanName = sanitizeBrandedFilename(requestedFilename);
      pushDirectServer(
        key,
        'MovieStream BD Fast Server',
        'FASTEST · RESUME',
        'High-speed direct CDN with pause/resume support',
        cleanName
      );
      const payload: ResolvedServersPayload = {
        ok: servers.length > 0,
        fileName: cleanName,
        fileSize: '',
        qualityBadge: cleanName.match(/(2160p|4k|1440p|1080p|720p|480p|360p)/i)?.[1]?.toUpperCase() || 'HD',
        format: (cleanName.match(/\.(mkv|mp4|webm|mov)$/i)?.[1] || 'MP4').toUpperCase(),
        servers,
      };
      serverListCache.set(key, { payload, expiresAt: Date.now() + 10 * 60_000 });
      return payload;
    }

    let fileName = sanitizeBrandedFilename(requestedFilename);
    let fileSize = '';
    let qualityBadge = requestedFilename.match(/(2160p|4k|1440p|1080p|720p|480p|360p)/i)?.[1]?.toUpperCase() || '';
    let current = key;

    if (/fifadekho\.com\/[a-z0-9]+/i.test(current) && !current.includes('view=links')) {
      try {
        const gwRes = await fetchWithSafeRedirects(`${current.replace(/\/+$/, '')}?view=links`, {
          method: 'GET',
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(7000),
        });
        if (gwRes.ok) {
          const gwHtml = await gwRes.text();
          const direct = extractDirectCdnFromHtml(gwHtml, gwRes.url || current);
          if (direct) {
            pushDirectServer(
              direct,
              'MovieStream BD Fast Server',
              'FASTEST · RESUME',
              'Direct cloud download with pause/resume support',
              fileName
            );
          }
          const m = gwHtml.match(
            /<a\s+href=["'](https?:\/\/(?:hubcloud|new\d*\.xcloud|gdflix)[^"']+)["'][^>]*class=["'][^"']*nl-link-btn/i
          );
          if (m?.[1] && isSafePublicUrl(m[1])) {
            current = m[1];
          }
        }
      } catch {
        // continue
      }
    }

    try {
      const origin = new URL(current).origin;
      const pageRes = await fetchWithSafeRedirects(current, {
        method: 'GET',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
          Referer: `${origin}/`,
        },
        signal: AbortSignal.timeout(8000),
      });
      const finalPageUrl = pageRes.url || current;
      if (pageRes.ok) {
        const html = await pageRes.text();

        const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
        if (titleMatch?.[1]) {
          const rawTitle = decodeHtmlEntities(titleMatch[1]);
          if (rawTitle && !requestedFilename) {
            fileName = sanitizeBrandedFilename(rawTitle);
          } else if (/\.(mkv|webm|mov)$/i.test(rawTitle) && !/\.(mkv|webm|mov)$/i.test(fileName)) {
            const ext = rawTitle.match(/\.(mkv|webm|mov)$/i)![0].toLowerCase();
            fileName = fileName.replace(/\.(mp4|mkv|webm|mov)$/i, ext);
          }
          if (!qualityBadge) {
            qualityBadge = rawTitle.match(/(2160p|4k|1440p|1080p|720p|480p|360p)/i)?.[1]?.toUpperCase() || '';
          }
        }

        const sizeMatch = html.match(/File\s*Size[\s\S]{0,140}?(\d+(?:\.\d+)?\s*(?:GB|MB|KB))/i);
        if (sizeMatch?.[1]) fileSize = sizeMatch[1].trim();

        const inlineDirect = extractDirectCdnFromHtml(html, finalPageUrl);
        if (inlineDirect) {
          pushDirectServer(
            inlineDirect,
            'MovieStream BD Fast Server',
            'FASTEST · RESUME',
            'High-speed direct server with pause/resume support',
            fileName
          );
        }

        const rowCandidates: Array<{ url: string; text: string; priority: number }> = [];
        const seenRows = new Set<string>();
        for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,600}?)<\/a>/gi)) {
          const tag = m[0];
          if (!/dlh-arow|nl-link-btn/i.test(tag)) continue;
          const text = decodeHtmlEntities(m[2]);
          const low = text.toLowerCase();
          if (/telegram|t\.me|tutorial|guide|how2download|join/i.test(low)) continue;
          let absUrl = '';
          try {
            absUrl = new URL(m[1].replace(/&amp;/g, '&').trim(), finalPageUrl).toString();
          } catch {
            continue;
          }
          if (!absUrl || seenRows.has(absUrl) || /t\.me|telegram/i.test(absUrl)) continue;
          if (!isSafePublicUrl(absUrl)) continue;
          seenRows.add(absUrl);

          if (isLikelyDirectVideoUrl(absUrl)) {
            pushDirectServer(
              absUrl,
              'MovieStream BD Cloud Server',
              'FAST · RESUME',
              'Direct cloud download mirror',
              fileName
            );
            continue;
          }

          let priority = 50;
          if (/fsl|fastest|resume/i.test(low)) priority = 1;
          else if (/one\s*click|direct|instant|fast/i.test(low)) priority = 2;
          else if (/gp\s*high|google/i.test(low)) priority = 10;
          rowCandidates.push({ url: absUrl, text, priority });
        }

        rowCandidates.sort((a, b) => a.priority - b.priority);

        const resolvedResults = await Promise.allSettled(
          rowCandidates.slice(0, 4).map(async (cand) => {
            const hopRes = await fetchWithSafeRedirects(cand.url, {
              method: 'GET',
              headers: {
                'User-Agent': UA,
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9,bn;q=0.8',
                Referer: finalPageUrl,
              },
              signal: AbortSignal.timeout(7000),
            });
            const hopUrl = hopRes.url || cand.url;
            const hopCt = (hopRes.headers.get('content-type') || '').toLowerCase();
            if (hopRes.ok && isArchiveOrMediaContentType(hopCt)) {
              return { cand, directUrl: hopUrl };
            }
            if (!hopRes.ok) return null;
            const hopHtml = await hopRes.text();
            const directFromHop = extractDirectCdnFromHtml(hopHtml, hopUrl);
            return directFromHop ? { cand, directUrl: directFromHop } : null;
          })
        );

        for (const r of resolvedResults) {
          if (r.status !== 'fulfilled' || !r.value) continue;
          const { cand, directUrl } = r.value;
          const isFsl = /fsl|fastest|resume/i.test(cand.text);
          const isGp = /gp\s*high|google/i.test(cand.text);
          pushDirectServer(
            directUrl,
            isFsl
              ? 'MovieStream BD Fast Server (Server 1)'
              : isGp
                ? 'MovieStream BD High-Speed Server'
                : `MovieStream BD Mirror ${servers.length + 1}`,
            isFsl ? 'FASTEST · RESUME' : isGp ? 'HIGH SPEED' : 'DIRECT',
            isFsl
              ? 'Best speed · Pause & Resume supported (1DM / ADM / Browser)'
              : 'Direct proxy mirror inside MovieStream BD',
            fileName
          );
        }
      }
    } catch {
      // leave any resolved servers so far
    }

    const format = (fileName.match(/\.(zip|rar|7z|mkv|mp4|webm|mov)$/i)?.[1] || 'MP4').toUpperCase();
    const payload: ResolvedServersPayload = {
      ok: servers.length > 0,
      fileName,
      fileSize,
      qualityBadge: qualityBadge || 'HD',
      format,
      servers,
    };
    if (servers.length > 0) {
      if (serverListCache.size >= 500) {
        const oldestKey = serverListCache.keys().next().value;
        if (oldestKey) serverListCache.delete(oldestKey);
      }
      serverListCache.set(key, { payload, expiresAt: Date.now() + 10 * 60_000 });
    }
    return payload;
  }

  router.get('/api/mlbd/servers', async (req: Request, res: Response) => {
    const target = decodeSignedToken(String(req.query.t || ''));
    if (!target) {
      res.status(400).json({ ok: false, error: 'Invalid download token', servers: [] });
      return;
    }
    const rawFilename = String(req.query.filename || '');
    const payload = await resolveMlbdDownloadServers(target, rawFilename);
    res.json(payload);
  });

  router.get('/api/mlbd/go', handleMlbdDownloadGo);
  router.head('/api/mlbd/go', handleMlbdDownloadGo);

  activeMlbdTokenResolver = async (token: string): Promise<string | null> => {
    const target = decodeSignedToken(token);
    if (!target) return null;
    if (isLikelyDirectVideoUrl(target) && !isMlbdHostUrl(target)) {
      return target;
    }
    const resolved = await resolveMlbdDirectDownload(target);
    if (resolved && !isMlbdHostUrl(resolved)) {
      return resolved;
    }
    return null;
  };

  return router;
}

let activeMlbdTokenResolver: ((token: string) => Promise<string | null>) | null = null;

export async function resolveMlbdTokenUrl(token: string): Promise<string | null> {
  if (!activeMlbdTokenResolver) return null;
  return activeMlbdTokenResolver(token);
}

export interface MlbdHdFallbackResult {
  sources: Array<{
    id: string;
    url: string;
    proxyUrl: string;
    downloadUrl: string;
    quality: string;
    provider: string;
    type: string;
    format: string;
    audioLanguage?: string;
    sizeBytes: number;
    serverOk: boolean;
    autoFast: boolean;
    serverLatencyMs: number;
    directAttachment: boolean;
    skipProbe: boolean;
  }>;
  downloads: Array<{
    id: string;
    url: string;
    downloadUrl: string;
    quality: string;
    sizeText: string;
    provider: string;
    type: string;
    format: string;
    label: string;
    serverOk: boolean;
  }>;
  maxQuality: number;
  matchedTitle: string;
}

const mlbdHdFallbackCache = new Map<string, { data: MlbdHdFallbackResult | null; expiresAt: number }>();

function cleanHdMatchTitle(raw: string): string {
  return decodeHtmlEntities(String(raw || ''))
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ')
    .replace(/\b(?:s|season)\s*0*\d+(?:\s*(?:[-–]\s*s?0*\d+|ep|episode)\s*0*\d+)?\b/gi, ' ')
    .replace(/\b(?:ep(?:isode)?\s*0*\d+(?:\s*[-–]\s*0*\d+)?)\b/gi, ' ')
    .replace(
      /\b(?:completed?|ongoing|added|hindi\s*dubbed?|org\s*hindi|bangla\s*dubbed?|dual\s*audio|multi\s*audio|uncut|unrated|extended|full\s*hd|hdrip|web-?dl|webrip|bluray|brrip|hdtc|camrip|hdcam|4k|uhd|2160p|1080p|720p|480p|360p|x264|x265|hevc|18\+)\b/gi,
      ' '
    )
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseCardSeason(raw: string): number | null {
  const m = String(raw || '').match(/\b(?:s|season)\s*0*(\d{1,2})\b/i);
  return m ? Number(m[1]) : null;
}

function parseCardYear(raw: string): number | null {
  const m = String(raw || '').match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

function parseQualityNum(raw: string): number {
  const s = String(raw || '').toLowerCase();
  if (/\b4k\b|2160/.test(s)) return 2160;
  if (/1440|2k/.test(s)) return 1440;
  const m = s.match(/(\d{3,4})/);
  return m ? Number(m[1]) : 0;
}

export async function fetchMlbdHdFallback(args: {
  title: string;
  se: number;
  ep: number;
  year?: string | number;
  isSeries?: boolean;
}): Promise<MlbdHdFallbackResult | null> {
  const rawTitle = String(args.title || '').trim();
  const cleanQuery = cleanHdMatchTitle(rawTitle);
  if (cleanQuery.length < 2) return null;

  const targetYear = (() => {
    const y = Number(args.year || 0);
    if (y >= 1900 && y <= 2100) return y;
    return parseCardYear(rawTitle);
  })();
  const isSeries = Boolean(args.isSeries || args.se > 0);
  const targetSe = isSeries ? Math.max(1, args.se || 1) : 0;
  const targetEp = isSeries ? Math.max(1, args.ep || 1) : 0;

  const cacheKey = `${cleanQuery}::${targetYear || 0}::${targetSe}::${targetEp}`;
  const cached = mlbdHdFallbackCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const storeCache = (val: MlbdHdFallbackResult | null) => {
    if (mlbdHdFallbackCache.size >= 400) {
      const oldest = mlbdHdFallbackCache.keys().next().value;
      if (oldest) mlbdHdFallbackCache.delete(oldest);
    }
    mlbdHdFallbackCache.set(cacheKey, {
      data: val,
      expiresAt: Date.now() + (val ? 10 * 60_000 : 4 * 60_000),
    });
    return val;
  };

  try {
    const searchRes = await fetchFromMirrors(`/search?q=${encodeURIComponent(cleanQuery)}`);
    const parsedCards = parseMovieCards(searchRes.html);
    if (!parsedCards.items.length) return storeCache(null);

    const ranked = parsedCards.items
      .map((card) => {
        const cardPath = String(card.path || '').trim();
        if (!cardPath) return null;
        const cardTitle = String(card.title || '').trim();
        const cardClean = cleanHdMatchTitle(cardTitle);
        if (cardClean !== cleanQuery) return null;

        const cardYear = parseCardYear(cardTitle);
        if (targetYear && cardYear && Math.abs(cardYear - targetYear) > 1) return null;

        const cardIsSeries = /^\/(?:series|drama|web-series)\//i.test(cardPath) || parseCardSeason(cardTitle) !== null;
        if (isSeries && !cardIsSeries) return null;
        if (!isSeries && cardIsSeries) return null;

        const cardSe = parseCardSeason(cardTitle);
        if (isSeries && cardSe !== null && cardSe !== targetSe) return null;

        let score = 100;
        if (targetYear && cardYear === targetYear) score += 25;
        if (isSeries && cardSe === targetSe) score += 30;
        if (/org\s*hindi|dual\s*audio/i.test(cardTitle)) score += 6;
        if (/\b(hdtc|camrip|hdcam|ts)\b/i.test(cardTitle)) score -= 25;
        return { card, score };
      })
      .filter((x): x is { card: MlbdCardItem; score: number } => Boolean(x))
      .sort((a, b) => b.score - a.score);

    const bestCard = ranked[0]?.card;
    if (!bestCard?.path) return storeCache(null);

    const safePath = sanitizeRelativeMirrorPath(bestCard.path);
    if (!safePath) return storeCache(null);

    const detFetch = await fetchFromMirrors(safePath);
    let detail = parseMovieDetail(detFetch.html, safePath, detFetch.finalOrigin);
    detail = await enrichWithPd2Player(detFetch.html, safePath, detFetch.finalOrigin, detail);

    // Select matching episode
    let matchedEp: MlbdEpisodeItem | null = null;
    if (isSeries && detail.episodes.length > 0) {
      matchedEp =
        detail.episodes.find(
          (e) =>
            (e.number === targetEp || (e.number === null && targetEp === 1)) &&
            (e.season === null || e.season === targetSe)
        ) ||
        detail.episodes.find((e) => e.number === targetEp) ||
        null;
      if (!matchedEp) return storeCache(null);
    } else if (detail.episodes.length > 0) {
      matchedEp = detail.episodes[0];
    }

    const sources: MlbdHdFallbackResult['sources'] = [];
    let maxQuality = 0;

    if (matchedEp?.sources?.length) {
      for (const s of matchedEp.sources) {
        const u = String(s.url || '').trim();
        if (!u) continue;
        const qNum = s.quality || parseQualityNum(s.qualityLabel || s.name);
        if (qNum < 720) continue;
        const isHls = String(s.type || '').toLowerCase() === 'hls' || u.includes('mlbd-hls');
        const qLabel = qNum >= 2160 ? '2160p' : `${qNum}p`;
        maxQuality = Math.max(maxQuality, qNum);
        sources.push({
          id: `mlbd_hd_${s.id || qNum}`,
          url: u,
          proxyUrl: u,
          downloadUrl: s.downloadUrl || '',
          quality: qLabel,
          provider: isHls
            ? `MovieStreamBD HD HLS (${qLabel})`
            : `MovieStreamBD HD (${qLabel})`,
          type: isHls ? 'application/x-mpegURL' : 'video/mp4',
          format: isHls ? 'HLS' : 'MP4',
          audioLanguage: s.audio || '',
          sizeBytes: 0,
          serverOk: true,
          autoFast: true,
          serverLatencyMs: 180,
          directAttachment: false,
          skipProbe: true,
        });
      }
    }

    const downloads: MlbdHdFallbackResult['downloads'] = [];
    for (let i = 0; i < (detail.downloadButtons || []).length; i++) {
      const b = detail.downloadButtons[i];
      if (!b?.url || b.isBatch) continue;
      if (isSeries) {
        if (b.episode !== undefined && b.episode !== null && b.episode !== targetEp) continue;
        if (b.season !== undefined && b.season !== null && b.season !== targetSe) continue;
      }
      const qNum = parseQualityNum(b.quality || b.label);
      if (qNum < 720) continue;
      const qLabel = qNum >= 2160 ? '4K (2160p)' : `${qNum}p`;
      maxQuality = Math.max(maxQuality, qNum);
      downloads.push({
        id: `mlbd_dl_${i}_${qNum}`,
        url: b.url,
        downloadUrl: b.url,
        quality: qLabel,
        sizeText: b.size || '',
        provider: 'MovieStreamBD HD Mirror',
        type: 'gateway',
        format: /mkv/i.test(b.label || '') ? 'MKV' : 'MP4',
        label: b.label || qLabel,
        serverOk: true,
      });
    }

    if (sources.length === 0 && downloads.length === 0) {
      return storeCache(null);
    }

    sources.sort((a, b) => parseQualityNum(b.quality) - parseQualityNum(a.quality));
    downloads.sort((a, b) => parseQualityNum(b.quality) - parseQualityNum(a.quality));

    return storeCache({
      sources,
      downloads,
      maxQuality,
      matchedTitle: detail.title || bestCard.title,
    });
  } catch {
    return storeCache(null);
  }
}


