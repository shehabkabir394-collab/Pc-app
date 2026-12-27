import express from 'express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import {
  createMovieLinkBdRouter,
  fetchMlbdHdFallback,
  resolveMlbdTokenUrl,
} from './movielinkbd.ts';

const __filename =
  typeof import.meta.url === 'string' && import.meta.url
    ? fileURLToPath(import.meta.url)
    : process.argv[1] || '';
const __dirname = __filename ? path.dirname(__filename) : process.cwd();
const APP_ROOT = process.env.MSBD_APP_ROOT || __dirname;

const PORT = process.env.NODE_ENV === 'production' ? Number(process.env.PORT || 3000) : 3000;
const HOST = process.env.HOST || '0.0.0.0';
const UPSTREAM_ORIGIN = 'https://moviestreambd.fun';
const UPSTREAM_TIMEOUT_MS = 14_000;
const UPSTREAM_BROWSE_TIMEOUT_MS = 14_000;
const UPSTREAM_COOLDOWN_MS = 5_000;
const PAGE_SIZE = 30;
const APP_BUILD_NUMBER = Number(process.env.GITHUB_RUN_NUMBER || 1);

function decodeHtmlEntities(input: string): string {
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

function cleanUpstreamMediaItem<T>(raw: T): T {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.title === 'string' && obj.title.includes('&')) {
    return { ...obj, title: decodeHtmlEntities(obj.title) } as T;
  }
  return raw;
}

function exactTitleKey(rawTitle: string): string {
  return decodeHtmlEntities(String(rawTitle || ''))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalVideoKey(rawTitle: string): string {
  const decoded = decodeHtmlEntities(String(rawTitle || '')).toLowerCase();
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

function dedupeMediaList<T>(items: T[], excludeKeys?: Set<string>): T[] {
  if (!Array.isArray(items)) return [];
  const seenPaths = new Set<string>();
  const seenExactTitles = new Set<string>();
  const seenCanonicalTitles = new Set<string>();
  const result: T[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = cleanUpstreamMediaItem(rawItem);
    const obj = item as Record<string, unknown>;
    const rawPath = String(obj.path || obj.detailPath || '').trim().toLowerCase();
    const rawTitle = String(obj.title || obj.name || '').trim();
    const tExact = exactTitleKey(rawTitle);
    const tCanon = canonicalVideoKey(rawTitle);
    if (!rawPath && !tExact) continue;
    if (
      excludeKeys &&
      ((rawPath && excludeKeys.has(rawPath)) ||
        (tExact && excludeKeys.has(tExact)) ||
        (tCanon && excludeKeys.has(tCanon)))
    ) {
      continue;
    }
    if (rawPath && seenPaths.has(rawPath)) continue;
    if (tExact && seenExactTitles.has(tExact)) continue;
    if (tCanon && seenCanonicalTitles.has(tCanon)) continue;
    if (rawPath) seenPaths.add(rawPath);
    if (tExact) seenExactTitles.add(tExact);
    if (tCanon) seenCanonicalTitles.add(tCanon);
    result.push(item);
  }
  return result;
}

function markMediaKeys(items: unknown[], target: Set<string>) {
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const obj = rawItem as Record<string, unknown>;
    const rawPath = String(obj.path || obj.detailPath || '').trim().toLowerCase();
    const rawTitle = String(obj.title || obj.name || '');
    const tExact = exactTitleKey(rawTitle);
    const tCanon = canonicalVideoKey(rawTitle);
    if (rawPath) target.add(rawPath);
    if (tExact) target.add(tExact);
    if (tCanon) target.add(tCanon);
  }
}

function dedupeCatalogResponse(upstream: Record<string, any>): Record<string, any> {
  if (Array.isArray(upstream.items)) {
    return { ...upstream, items: dedupeMediaList(upstream.items) };
  }
  if (Array.isArray(upstream.results)) {
    return { ...upstream, results: dedupeMediaList(upstream.results) };
  }
  if (upstream.data && Array.isArray(upstream.data.items)) {
    return { ...upstream, data: { ...upstream.data, items: dedupeMediaList(upstream.data.items) } };
  }
  return upstream;
}

function extractUpstreamList(obj: unknown): unknown[] {
  if (!obj || typeof obj !== 'object') return [];
  const rec = obj as Record<string, unknown>;
  if (Array.isArray(rec.items)) return rec.items;
  if (Array.isArray(rec.results)) return rec.results;
  if (rec.data && typeof rec.data === 'object' && Array.isArray((rec.data as Record<string, unknown>).items)) {
    return (rec.data as Record<string, unknown>).items as unknown[];
  }
  return [];
}

const NOLLYWOOD_COUNTRY_RE = /\b(?:nigeria|nollywood)\b/i;
const NOLLYWOOD_TEXT_RE = /\b(?:nollywood|nigerian?|yoruba)\b/i;

function isNollywoodMedia(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  if (NOLLYWOOD_COUNTRY_RE.test(String(item.country || ''))) return true;
  const hay = `${item.title || ''} ${item.genre || ''} ${item.platform || ''} ${item.language || ''} ${item.audioLanguage || ''} ${item.storyline || ''} ${item.description || ''} ${item.path || ''}`;
  return NOLLYWOOD_TEXT_RE.test(hay);
}

function isNollywoodSectionMeta(title: string, items: unknown[] = []): boolean {
  if (NOLLYWOOD_TEXT_RE.test(title) || NOLLYWOOD_COUNTRY_RE.test(title)) return true;
  if (items.length === 0) return false;
  const nollyCount = items.filter((it) => isNollywoodMedia(it)).length;
  return nollyCount > 0 && nollyCount / items.length >= 0.4;
}

function deprioritizeNollywood<T>(items: T[]): T[] {
  if (!Array.isArray(items) || items.length <= 1) return items ? [...items] : [];
  const regular: T[] = [];
  const nollywood: T[] = [];
  for (const item of items) {
    if (isNollywoodMedia(item)) {
      nollywood.push(item);
    } else {
      regular.push(item);
    }
  }
  return nollywood.length === 0 ? [...items] : [...regular, ...nollywood];
}

interface ArchiveRawItem {
  id?: string;
  title?: string;
  path?: string;
  poster?: string;
  quality?: string;
  views?: string | number;
  language?: string;
  typeBadge?: string;
  timeAgo?: string;
  episodePill?: string;
  isPinned?: boolean;
  isAdult?: boolean;
  uploadedAtMs?: number;
  rating?: string | number;
  hypeScore?: number;
  categories?: string[];
}

interface NormalizedMedia {
  id: string;
  subjectId: string;
  path: string;
  title: string;
  type: string;
  mediaType: string;
  typeBadge: string;
  quality: string;
  language: string;
  audioLanguage: string;
  country: string;
  year: string;
  releaseDate: string;
  uploadedAtMs: number;
  genre: string;
  platform: string;
  views: number;
  rating: string;
  status: string;
  totalEpisodes: number;
  storyline: string;
  description: string;
  poster: string;
  rawPoster: string;
  previewImage: string;
  bannerImage: string;
  isAnime: boolean;
  isAdult: boolean;
  isHindiDubbed: boolean;
  isUpcoming: boolean;
  hasResource: boolean;
  paletteColors: string[];
  categories: string[];
  timeAgo: string;
  episodePill: string;
}

const ADULT_RE =
  /(?:\b(?:adult|erotic|erotica|xxx|porn|pornographic|softcore|soft\s*porn|hentai|ecchi|nsfw|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|uncut|unrated|nymphomaniac|obscene|lust\s+stories|gabriel'?s\s+inferno|charmsukh|gandi\s*baat|rasleela|kamasutra|kama\s*sutra|playboy|penthouse|onlyfans|bdsm|fetish|nudity|stripper|brothel|escort|milf|stepmom|stepsis|bhabhi|devar|palang\s*tod|threesome|orgy|incest|nc-?17|adult\s*animation|tv-?ma|r-?rated|sexually\s+explicit)\b|\b(?:sex|sexy|lust|nude)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i;
const STRICT_ADULT_DESC_RE =
  /(?:\b(?:erotic|erotica|porn|pornographic|softcore|soft\s*porn|hentai|nsfw|vivamax|ullu|kooku|primeplay|altbalaji|desiflix|hotshot|charmsukh|gandi\s*baat|sexually\s+explicit|nudity|xxx)\b|(?:^|[^a-z0-9])18\+(?=[^a-z0-9]|$))/i;
const ADULT_SECTION_TITLE_RE =
  /(?:\b(?:adult|erotic|erotica|nsfw|porn|xxx|softcore|uncut|unrated|midnight|adult\s*animation|private\s*zone)\b|18\+)/i;
const HINDI_RE = /\bhindi\b/i;

const PALETTES: [string, string][] = [
  ['#B91C1C', '#18181B'],
  ['#991B1B', '#0F172A'],
  ['#C2410C', '#1E1B4B'],
  ['#BE123C', '#1C1917'],
  ['#DC2626', '#09090B'],
  ['#7F1D1D', '#172554'],
  ['#0F766E', '#111827'],
  ['#E11D48', '#030712'],
  ['#BE185D', '#1E293B'],
  ['#B45309', '#18181B'],
  ['#0369A1', '#0F172A'],
  ['#1D4ED8', '#09090B'],
  ['#065F46', '#09090B'],
  ['#9333EA', '#0F172A'],
  ['#0E7490', '#09090B'],
];

const PLATFORM_NAMES = [
  'Chorki',
  'Bongo',
  'Hoichoi',
  'Zee5',
  'Netflix',
  'Prime Video',
  'Disney+',
  'Apple TV+',
  'Max',
  'Crunchyroll',
  'Viu',
  'Hulu',
];

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function parseViews(v: string | number | undefined): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v !== 'string') return 0;
  const clean = v.trim().toUpperCase().replace(/,/g, '');
  const m = clean.match(/^([\d.]+)\s*([KMB])?$/);
  if (!m) return parseInt(clean, 10) || 0;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return 0;
  const mult = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(n * mult);
}

function extractYear(title: string): string {
  const m = title.match(/\((19\d{2}|20\d{2})\)/);
  return m ? m[1] : '';
}

function extractEpisodesCount(title: string, pill: string): number {
  const hay = `${pill} ${title}`;
  const rangeMatch = hay.match(/Ep\s*0*(\d+)\s*[-–]\s*0*(\d+)/i);
  if (rangeMatch) return Math.max(1, Math.min(200, parseInt(rangeMatch[2], 10) || 1));
  const singleMatch = hay.match(/(?:Episode|Ep)\s*0*(\d+)/i);
  if (singleMatch) return Math.max(1, Math.min(200, parseInt(singleMatch[1], 10) || 1));
  if (/S\d{1,2}\b/i.test(hay)) return 8;
  return 0;
}

function inferMetadata(raw: ArchiveRawItem, index: number): NormalizedMedia | null {
  const title = decodeHtmlEntities(String(raw.title || '')).trim();
  if (!title) return null;
  const cats = Array.isArray(raw.categories) ? raw.categories.map((c) => String(c)) : [];
  const rawLang = String(raw.language || '').trim();
  const rawBadge = String(raw.typeBadge || '').trim();
  const rawPath = String(raw.path || '').trim() || `/detail/${raw.id || index}`;
  const rawPoster = String(raw.poster || '').trim();
  const safePoster =
    rawPoster.startsWith('https://') || rawPoster.startsWith('http://')
      ? rawPoster.replace(/^http:\/\//i, 'https://')
      : '';

  const isAnime =
    cats.includes('/anime') ||
    rawBadge.toLowerCase() === 'anime' ||
    rawPath.toLowerCase().includes('/anime') ||
    /\banime\b/i.test(title);

  const isSeries =
    !isAnime &&
    (rawBadge.toLowerCase().includes('series') ||
      rawBadge.toLowerCase().includes('drama') ||
      rawBadge.toLowerCase().includes('tv') ||
      cats.includes('/drama') ||
      cats.includes('/ongoing') ||
      /\/drama\/|\/series\//i.test(rawPath) ||
      /\bS0?\d+\b/i.test(title));

  const type = isAnime ? 'anime' : isSeries ? 'series' : 'movie';
  const typeBadge = rawBadge
    ? rawBadge.charAt(0).toUpperCase() + rawBadge.slice(1).toLowerCase()
    : isAnime
      ? 'Anime'
      : isSeries
        ? 'Series'
        : 'Movie';

  const isAdult =
    Boolean(raw.isAdult) ||
    cats.includes('/adult18plus') ||
    ADULT_RE.test(`${title} ${rawPath} ${rawBadge}`);

  const hayLow = `${title} ${rawLang} ${cats.join(' ')}`.toLowerCase();

  let country = 'International';
  if (cats.includes('/language/bangla') || hayLow.includes('bangla') || hayLow.includes('bengali')) {
    country = 'Bangladesh';
  } else if (hayLow.includes('korean') || hayLow.includes('k-drama')) {
    country = 'South Korea';
  } else if (hayLow.includes('chinese') || hayLow.includes('mandarin') || hayLow.includes('cantonese')) {
    country = 'China';
  } else if (isAnime || hayLow.includes('japanese')) {
    country = 'Japan';
  } else if (
    cats.includes('/bollywood') ||
    cats.includes('/southIndian') ||
    hayLow.includes('hindi') ||
    hayLow.includes('tamil') ||
    hayLow.includes('telugu') ||
    hayLow.includes('malayalam') ||
    hayLow.includes('kannada') ||
    hayLow.includes('punjabi')
  ) {
    country = 'India';
  } else if (hayLow.includes('turkish')) {
    country = 'Turkey';
  } else if (hayLow.includes('urdu') || hayLow.includes('pakistan')) {
    country = 'Pakistan';
  } else if (hayLow.includes('english')) {
    country = 'United States';
  }

  let platform = '';
  if (/chorki/i.test(title)) platform = 'Chorki';
  else if (/hoichoi/i.test(title)) platform = 'Hoichoi';
  else if (/bongo/i.test(title)) platform = 'Bongo';
  else if (/zee5/i.test(title)) platform = 'Zee5';
  else if (/netflix/i.test(title)) platform = 'Netflix';
  else if (/prime|amazon/i.test(title)) platform = 'Prime Video';
  else if (/disney|hotstar/i.test(title)) platform = 'Disney+';
  else if (/apple\s*tv/i.test(title)) platform = 'Apple TV+';
  else if (/\bhbo\b|\bmax\b/i.test(title)) platform = 'Max';
  else if (/crunchyroll/i.test(title)) platform = 'Crunchyroll';
  else if (/\bviu\b/i.test(title)) platform = 'Viu';
  else if (/\bhulu\b/i.test(title)) platform = 'Hulu';
  else if (isAnime) platform = 'Crunchyroll';
  else if (country === 'Bangladesh') platform = ['Chorki', 'Hoichoi', 'Bongo'][index % 3];
  else if (country === 'South Korea') platform = ['Netflix', 'Viu', 'Disney+'][index % 3];
  else if (country === 'India') platform = ['Prime Video', 'Zee5', 'Netflix', 'Disney+'][index % 4];
  else platform = ['Netflix', 'Prime Video', 'Apple TV+', 'Max', 'Hulu'][index % 5];

  const genres: string[] = [];
  if (isAnime) genres.push('Anime');
  if (/\b(?:horror|ghost|conjuring|exorcist|haunt|demon|evil|zombie|vampire|scary)\b/i.test(title)) genres.push('Horror');
  if (/\b(?:action|war|fight|soldier|agent|killer|commando|mission|force|blade|gun|fury|strike|vikram|wwe)\b/i.test(title)) genres.push('Action');
  if (/\b(?:love|heart|romance|wedding|kiss|marry|bride|summer|autumn|rain)\b/i.test(title)) genres.push('Romance');
  if (/\b(?:comedy|kapil|funny|laugh|jokes|club)\b/i.test(title)) genres.push('Comedy');
  if (/\b(?:murder|crime|detective|heist|police|cop|gang|mafia|cartel|cipher|killer|files|syndicate)\b/i.test(title)) genres.push('Crime');
  if (/\b(?:space|orbital|cyber|future|robot|alien|protocol|time|zero|matrix|dune|avatar)\b/i.test(title)) genres.push('Sci-Fi');
  if (/\b(?:mystery|secret|shadow|missing|dark|night|midnight|blackout|signal|mist)\b/i.test(title)) genres.push('Mystery');
  if (/\b(?:magic|dragon|alchemy|kingdom|dynasty|sword|legend|god|chronicles|fantasy)\b/i.test(title)) genres.push('Fantasy');
  if (/\b(?:animation|animated|pixar|toons|cartoon)\b/i.test(title)) genres.push('Animation');
  if (genres.length === 0) {
    if (cats.includes('/southIndian') || cats.includes('/bollywood')) genres.push('Action', 'Drama');
    else if (isSeries) genres.push('Drama', 'Mystery');
    else genres.push('Drama', 'Thriller');
  }

  const isHindiDubbed = HINDI_RE.test(rawLang) || /hindi/i.test(title);
  const year = extractYear(title) || '2026';
  const epPill = String(raw.episodePill || '').trim();
  const totalEpisodes = extractEpisodesCount(title, epPill);
  const ratingStr = raw.rating !== undefined && raw.rating !== null && String(raw.rating) !== '0' ? String(raw.rating).trim() : '';
  const cleanTitleForStory = title.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim();

  const item: NormalizedMedia = {
    id: String(raw.id || `arch-${index}`),
    subjectId: String(raw.id || `${index}`),
    path: rawPath,
    title,
    type,
    mediaType: type,
    typeBadge,
    quality: String(raw.quality || 'HD').trim() || 'HD',
    language: rawLang || (country === 'Bangladesh' ? 'Bengali' : country === 'India' ? 'Hindi' : 'English'),
    audioLanguage: isHindiDubbed ? 'Hindi' : rawLang.split(/[·[\]–,/]/)[0]?.trim() || 'Original',
    country,
    year,
    releaseDate: `${year}-01-01`,
    uploadedAtMs: Number(raw.uploadedAtMs || 0),
    genre: [...new Set(genres)].slice(0, 3).join(', '),
    platform,
    views: parseViews(raw.views),
    rating: ratingStr,
    status: cats.includes('/ongoing') ? 'Ongoing' : isSeries ? 'Complete' : 'Released',
    totalEpisodes,
    storyline: `${cleanTitleForStory} is a ${year} ${country !== 'International' ? `${country} ` : ''}${typeBadge.toLowerCase()} featuring ${rawLang || 'original'} audio in ${String(raw.quality || 'HD')} quality${epPill ? ` (${epPill})` : ''}.`,
    description: epPill || String(raw.timeAgo || ''),
    poster: safePoster,
    rawPoster: safePoster,
    previewImage: safePoster,
    bannerImage: safePoster,
    isAnime,
    isAdult,
    isHindiDubbed,
    isUpcoming: false,
    hasResource: true,
    paletteColors: PALETTES[hashStr(title) % PALETTES.length],
    categories: cats,
    timeAgo: String(raw.timeAgo || ''),
    episodePill: epPill,
  };

  return item;
}

const DAY_MS = 86_400_000;

const DIRECT_SPORT_HOSTS = [
  'https://h5-sport-api.aoneroom.com',
  'https://h5-api.aoneroom.com',
];

function extractInnerM3u8Url(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const inner = u.searchParams.get('url') || u.searchParams.get('src') || u.searchParams.get('m3u8');
    if (inner && /^https?:\/\/.+\.m3u8/i.test(inner.trim())) {
      return inner.trim();
    }
  } catch {
    // ignore
  }
  return '';
}

function isAllowedSportsHlsHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'aisports.cc' ||
    h.endsWith('.aisports.cc') ||
    h === 'aisports.mobi' ||
    h.endsWith('.aisports.mobi') ||
    h === 'aoneroom.com' ||
    h.endsWith('.aoneroom.com')
  );
}

function normalizeSportsStreamUrl(rawUrl: string): { url: string; isHls: boolean; isEmbed: boolean } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { url: '', isHls: false, isEmbed: false };

  const innerM3u8 = extractInnerM3u8Url(trimmed);
  const candidate = (innerM3u8 || trimmed).replace(/^http:\/\//i, 'https://');

  if (/^https?:\/\/[^/]*aisports\.(?:mobi|cc)\/.*\.m3u8/i.test(candidate)) {
    const key = registerMediaUrl(candidate);
    return {
      url: key
        ? `/api/sports-hls/playlist.m3u8?k=${encodeURIComponent(key)}`
        : `/api/sports-hls/playlist.m3u8?u=${encodeURIComponent(candidate)}`,
      isHls: true,
      isEmbed: false,
    };
  }

  const lower = candidate.toLowerCase();
  const pathOnly = lower.split(/[?#]/)[0];
  if (pathOnly.endsWith('.m3u8') || lower.includes('/api/sports-hls')) {
    return { url: candidate, isHls: true, isEmbed: false };
  }
  if (/\.(mp4|webm|mkv)$/i.test(pathOnly)) {
    return { url: candidate, isHls: false, isEmbed: false };
  }
  if (/\/play\/|\.html?$/i.test(pathOnly)) {
    return { url: candidate, isHls: false, isEmbed: true };
  }
  return { url: candidate, isHls: false, isEmbed: false };
}

function normalizeDirectSportsMatch(m: any) {
  if (!m || typeof m !== 'object') return null;
  const t1 = String(m.team1?.name || m.team1Name || '').trim() || 'Team A';
  const t2 = String(m.team2?.name || m.team2Name || '').trim() || 'Team B';
  const s1 = m.team1?.score !== undefined && m.team1?.score !== null ? String(m.team1.score).trim() : '';
  const s2 = m.team2?.score !== undefined && m.team2?.score !== null ? String(m.team2.score).trim() : '';
  const scoreText = s1 !== '' && s2 !== '' ? ` (${s1} - ${s2})` : '';
  const isLive = m.status === 'MatchIng' || Boolean(m.live);
  const rawPlayPath = String(m.playPath || m.streamUrl || m.url || '').trim();
  const rawSources = Array.isArray(m.playSource) ? m.playSource : [];

  const channels: Array<{ name: string; url: string; quality: string; isHls: boolean; isEmbed?: boolean }> = [];
  const seenUrls = new Set<string>();

  const pushChannel = (name: string, rawUrl: string, quality = 'HD') => {
    const norm = normalizeSportsStreamUrl(rawUrl);
    if (!norm.url || seenUrls.has(norm.url)) return;
    // Skip insecure http-only sportsteam368 embeds when served on HTTPS preview if HLS/HTTPS streams exist,
    // or keep as last resort embed labeled clearly
    seenUrls.add(norm.url);
    channels.push({
      name,
      url: norm.url,
      quality,
      isHls: norm.isHls,
      isEmbed: norm.isEmbed,
    });
  };

  if (rawPlayPath) {
    pushChannel('Server 1 (HD HLS)', rawPlayPath, 'LIVE HD');
  }
  for (let idx = 0; idx < rawSources.length; idx++) {
    const src = rawSources[idx];
    const rUrl =
      typeof src === 'string'
        ? src
        : String(src?.path || src?.url || src?.playUrl || src?.streamUrl || '').trim();
    if (!rUrl) continue;
    const label =
      (typeof src === 'object' && String(src?.title || src?.name || src?.label || '').trim()) ||
      `Channel ${channels.length + 1}`;
    pushChannel(label, rUrl, isLive ? 'LIVE' : 'FEED');
  }

  // Prefer direct HLS/MP4 channels ahead of third-party iframe embeds, and HTTPS before HTTP
  channels.sort((a, b) => {
    const score = (c: typeof a) =>
      (c.isHls ? 100 : c.isEmbed ? 0 : 60) + (c.url.startsWith('http://') ? -20 : 10);
    return score(b) - score(a);
  });

  const t1Logo = String(
    m.team1?.avatar || m.team1?.flag || m.team1?.logo || m.team1Avatar || m.team1Flag || ''
  )
    .trim()
    .replace(/^http:\/\//i, 'https://');
  const t2Logo = String(
    m.team2?.avatar || m.team2?.flag || m.team2?.logo || m.team2Avatar || m.team2Flag || ''
  )
    .trim()
    .replace(/^http:\/\//i, 'https://');
  const statusStr = String(m.status || '');
  const leagueName = String(m.league || m.matchRound || m.type || m.team1?.type || 'Sports').trim();

  return {
    id: String(m.id || `${t1}_${t2}`),
    name: `${t1} vs ${t2}${scoreText}`,
    team1Name: t1,
    team2Name: t2,
    team1Score: s1,
    team2Score: s2,
    team1Avatar: t1Logo,
    team2Avatar: t2Logo,
    category: String(m.team1?.type || m.type || 'Sports'),
    leagueId: String(m.leagueId || ''),
    leagueName,
    league: isLive
      ? `LIVE · ${m.timeDesc || leagueName}`
      : statusStr === 'MatchNotStart'
        ? `Upcoming · ${m.timeDesc || 'Scheduled'}`
        : `Ended · ${m.timeDesc || 'Full Time'}`,
    startTime: Number(m.startTime || m.arrangedTime || 0),
    timeDesc: String(m.timeDesc || ''),
    quality: isLive ? (channels[0]?.url ? 'LIVE HD' : 'LIVE') : statusStr === 'MatchNotStart' ? 'SOON' : 'ENDED',
    live: isLive,
    status: statusStr,
    logo: t1Logo || t2Logo,
    streamUrl: channels[0]?.url || '',
    channels,
  };
}

let sportsMatchesCache: { key: string; items: any[]; expiresAt: number } | null = null;
let sportsLeaguesCache: { items: Array<{ id: string; name: string }>; expiresAt: number } | null = null;

async function fetchDirectSportsMatches(leagueId = ''): Promise<any[]> {
  const cleanLeague = String(leagueId || '').trim();
  const isAll =
    !cleanLeague ||
    cleanLeague === '0' ||
    cleanLeague.toLowerCase() === 'all' ||
    cleanLeague.toLowerCase() === 'all leagues';

  let effectiveLeagueId = cleanLeague;
  let filterByLeagueName = '';
  if (!isAll && !/^\d+$/.test(cleanLeague)) {
    const leagues = await fetchDirectSportsLeagues().catch(() => []);
    const matchedLeague = leagues.find(
      (l) => l.name.toLowerCase() === cleanLeague.toLowerCase() || l.id === cleanLeague
    );
    if (matchedLeague?.id && /^\d+$/.test(matchedLeague.id)) {
      effectiveLeagueId = matchedLeague.id;
    } else {
      effectiveLeagueId = '';
      filterByLeagueName = cleanLeague.toLowerCase();
    }
  }

  const cacheKey = isAll ? 'ALL' : effectiveLeagueId || `NAME:${filterByLeagueName}`;
  if (sportsMatchesCache && sportsMatchesCache.key === cacheKey && sportsMatchesCache.expiresAt > Date.now()) {
    return sportsMatchesCache.items;
  }

  const spQs = !isAll && effectiveLeagueId ? `?leagueId=${encodeURIComponent(effectiveLeagueId)}` : '';

  for (const host of DIRECT_SPORT_HOSTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const resp = await fetch(`${host}/wefeed-h5api-bff/live/match-list-v5${spQs}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const json = (await resp.json().catch(() => null)) as any;
      const list = Array.isArray(json?.data?.list) ? json.data.list : [];
      if (list.length > 0) {
        let normalized = list
          .map(normalizeDirectSportsMatch)
          .filter((item: any): item is NonNullable<typeof item> => item !== null)
          .sort((a: any, b: any) => {
            const sa = (a.live ? 10 : a.status === 'MatchNotStart' ? 3 : 0) + (a.channels.some((c: any) => c.isHls) ? 6 : a.streamUrl ? 2 : 0);
            const sb = (b.live ? 10 : b.status === 'MatchNotStart' ? 3 : 0) + (b.channels.some((c: any) => c.isHls) ? 6 : b.streamUrl ? 2 : 0);
            return sb - sa;
          });
        if (filterByLeagueName) {
          const narrowed = normalized.filter(
            (m: any) =>
              m.leagueName.toLowerCase().includes(filterByLeagueName) ||
              m.category.toLowerCase().includes(filterByLeagueName) ||
              m.league.toLowerCase().includes(filterByLeagueName)
          );
          if (narrowed.length > 0) normalized = narrowed;
        }
        sportsMatchesCache = { key: cacheKey, items: normalized, expiresAt: Date.now() + 45_000 };
        return normalized;
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return [];
}

async function fetchDirectSportsLeagues(): Promise<Array<{ id: string; name: string }>> {
  if (sportsLeaguesCache && sportsLeaguesCache.expiresAt > Date.now()) {
    return sportsLeaguesCache.items;
  }
  for (const host of DIRECT_SPORT_HOSTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const resp = await fetch(`${host}/wefeed-h5api-bff/live/league-tab`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const json = (await resp.json().catch(() => null)) as any;
      const raw = Array.isArray(json?.data?.list)
        ? json.data.list
        : Array.isArray(json?.data)
          ? json.data
          : [];
      if (raw.length > 0) {
        const leagues = raw
          .map((l: any) => ({
            id: String(l?.id ?? l?.leagueId ?? '').trim(),
            name: String(l?.localName || l?.name || l?.title || l?.leagueName || '').trim(),
          }))
          .filter((l: { id: string; name: string }) => l.id && l.id !== '0' && l.name && l.name.toLowerCase() !== 'all');
        if (leagues.length > 0) {
          sportsLeaguesCache = { items: leagues, expiresAt: Date.now() + 10 * 60_000 };
          return leagues;
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return [];
}

// ============================================================================
// MOVIEBOX DIRECT UPSTREAM API CLIENT (h5-api.aoneroom.com / moviebox01.com)
// ============================================================================
const MOVIEBOX_HOSTS = [
  'https://h5-api.aoneroom.com',
  'https://moviebox01.com',
  'https://movie-box.co',
];
const MOVIEBOX_REFERER = 'https://moviebox01.com/';
const MOVIEBOX_PLAYER_REFERER = 'https://movie-box.co/';
const MOVIEBOX_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let mbBearerToken = '';
let mbTokenRefreshing: Promise<string> | null = null;
const mbCache = new Map<string, { data: any; freshUntil: number; staleUntil: number }>();
const mbInflight = new Map<string, Promise<any | null>>();
const movieboxByPath = new Map<string, NormalizedMedia>();
const movieboxSubjectIdByPath = new Map<string, { subjectId: string; detailPath: string }>();
const mbCoverUploadMsByPath = new Map<string, number>();
const mbSubjectTypeByPath = new Map<string, number>();

function buildMovieBoxClientToken(): string {
  const ts = Math.floor(Date.now() / 1000);
  const reversed = String(ts).split('').reverse().join('');
  const hash = crypto.createHash('md5').update(reversed).digest('hex');
  return `${ts},${hash}`;
}

function captureMovieBoxTokenFromHeaders(resp: globalThis.Response) {
  try {
    const xUser = resp.headers.get('x-user');
    if (xUser) {
      const parsed = JSON.parse(xUser) as { token?: string };
      if (parsed?.token && typeof parsed.token === 'string') {
        mbBearerToken = parsed.token.trim();
        return;
      }
    }
    const setCookie = resp.headers.get('set-cookie') || '';
    const m = setCookie.match(/(?:^|[,;\s])token=([^;\s]+)/i);
    if (m?.[1]) {
      mbBearerToken = m[1].trim();
    }
  } catch {
    // ignore malformed headers
  }
}

function buildMovieBoxHeaders(opts?: {
  lang?: string;
  referer?: string;
  useBearer?: boolean;
}): Record<string, string> {
  const lang = (opts?.lang || 'en').trim() || 'en';
  const headers: Record<string, string> = {
    'User-Agent': MOVIEBOX_UA,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Referer: opts?.referer || MOVIEBOX_REFERER,
    'X-Client-Info': '{"timezone":"Asia/Dhaka"}',
    'X-Vip-Restrict': '0',
    'X-No-High-Risk-Restrict': '1',
    'X-Request-Lang': lang,
    'x-fetc-url': 'h5sec\u00a0',
    'x-fetch-thief': 'everyday\u00a0',
  };
  if (opts?.useBearer !== false && mbBearerToken) {
    headers.Authorization = `Bearer ${mbBearerToken}`;
  } else {
    headers['X-Client-Token'] = buildMovieBoxClientToken();
  }
  return headers;
}

async function ensureMovieBoxBearerToken(forceRefresh = false): Promise<string> {
  if (mbBearerToken && !forceRefresh) return mbBearerToken;
  if (mbTokenRefreshing) return mbTokenRefreshing;
  mbTokenRefreshing = (async () => {
    for (const host of MOVIEBOX_HOSTS) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const resp = await fetch(`${host}/wefeed-h5api-bff/home?host=movie-box.co`, {
          method: 'GET',
          headers: buildMovieBoxHeaders({ useBearer: false }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        captureMovieBoxTokenFromHeaders(resp);
        if (mbBearerToken) return mbBearerToken;
      } catch {
        clearTimeout(timer);
      }
    }
    return mbBearerToken;
  })().finally(() => {
    mbTokenRefreshing = null;
  });
  return mbTokenRefreshing;
}

async function mbFetchRaw(
  endpoint: string,
  opts?: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    lang?: string;
    referer?: string;
    timeoutMs?: number;
    requireBearer?: boolean;
  }
): Promise<any | null> {
  const method = opts?.method || 'GET';
  const timeoutMs = opts?.timeoutMs ?? 9500;
  if (opts?.requireBearer && !mbBearerToken) {
    await ensureMovieBoxBearerToken();
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let sawRetryableFailure = false;
    for (const host of MOVIEBOX_HOSTS) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const headers = buildMovieBoxHeaders({
          lang: opts?.lang,
          referer: opts?.referer,
          useBearer: Boolean(mbBearerToken),
        });
        const resp = await fetch(`${host}${endpoint}`, {
          method,
          headers,
          body: method === 'POST' ? JSON.stringify(opts?.body || {}) : undefined,
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        captureMovieBoxTokenFromHeaders(resp);
        if (!resp.ok) {
          if (resp.status !== 404) sawRetryableFailure = true;
          continue;
        }
        const json = (await resp.json().catch(() => null)) as any;
        if (!json || typeof json !== 'object') {
          sawRetryableFailure = true;
          continue;
        }
        if (json.code === 400 && /invalid\s*token/i.test(String(json.message || ''))) {
          mbBearerToken = '';
          sawRetryableFailure = true;
          if (attempt === 0) {
            await ensureMovieBoxBearerToken(true);
            break;
          }
          continue;
        }
        if (json.code === 0 && json.data !== undefined) {
          return json.data;
        }
        if (json.code !== 404) sawRetryableFailure = true;
      } catch {
        clearTimeout(timer);
        sawRetryableFailure = true;
      }
    }
    if (!sawRetryableFailure) break;
  }
  return null;
}

async function mbFetchCached(
  endpoint: string,
  opts?: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    lang?: string;
    referer?: string;
    timeoutMs?: number;
    freshMs?: number;
    staleMs?: number;
    bypassCache?: boolean;
    requireBearer?: boolean;
  }
): Promise<any | null> {
  const freshMs = opts?.freshMs ?? 120_000;
  const staleMs = opts?.staleMs ?? 15 * 60_000;
  const cacheKey = `${opts?.method || 'GET'}:${opts?.lang || 'en'}:${endpoint}:${opts?.body ? JSON.stringify(opts.body) : ''}`;
  const now = Date.now();

  if (!opts?.bypassCache && freshMs > 0) {
    const hit = mbCache.get(cacheKey);
    if (hit) {
      if (hit.freshUntil > now) return hit.data;
      if (hit.staleUntil > now) {
        void mbFetchRaw(endpoint, opts).then((fresh) => {
          if (fresh) {
            mbCache.set(cacheKey, {
              data: fresh,
              freshUntil: Date.now() + freshMs,
              staleUntil: Date.now() + staleMs,
            });
          }
        });
        return hit.data;
      }
    }
  }

  const inflight = mbInflight.get(cacheKey);
  if (inflight && !opts?.bypassCache) return inflight;

  const task = mbFetchRaw(endpoint, opts)
    .then((data) => {
      if (data && freshMs > 0) {
        mbCache.set(cacheKey, {
          data,
          freshUntil: Date.now() + freshMs,
          staleUntil: Date.now() + staleMs,
        });
        if (mbCache.size > 450) {
          const oldest = mbCache.keys().next().value;
          if (oldest !== undefined) mbCache.delete(oldest);
        }
      }
      return data;
    })
    .finally(() => {
      mbInflight.delete(cacheKey);
    });

  mbInflight.set(cacheKey, task);
  return task;
}

function makeMovieBoxPath(detailPath: string, subjectId: string): string {
  const cleanSlug = String(detailPath || '').trim().replace(/^\/+|\/+$/g, '');
  const cleanId = String(subjectId || '').trim();
  if (cleanSlug && cleanId) return `/mb/${cleanSlug}--${cleanId}`;
  if (cleanId) return `/mb/title--${cleanId}`;
  return cleanSlug ? `/mb/${cleanSlug}` : '';
}

function parseMovieBoxPathParts(rawPath: string): { subjectId: string; detailPath: string } | null {
  const p = String(rawPath || '').trim();
  if (!p) return null;
  const cached = movieboxSubjectIdByPath.get(p);
  if (cached) return cached;

  const mbMatch = p.match(/^\/mb\/([^/?#]+)--(\d{6,})$/i);
  if (mbMatch) {
    return { detailPath: mbMatch[1], subjectId: mbMatch[2] };
  }
  const qMatch = p.match(/\/(?:movies|detail|series)\/([^/?#]+).*?[?&]id=(\d{6,})/i);
  if (qMatch) {
    return { detailPath: qMatch[1], subjectId: qMatch[2] };
  }
  const tailId = p.match(/(\d{10,})$/);
  if (tailId) {
    const slug = p.replace(/^\/(?:mb|movies|detail)\//, '').replace(/--\d+$/, '').split('?')[0];
    return { detailPath: slug || 'title', subjectId: tailId[1] };
  }
  return null;
}

function extractMovieBoxCoverUploadMs(sub: any): number {
  if (!sub || typeof sub !== 'object') return 0;
  const candidates = [
    sub.cover?.url,
    sub.cover?.thumbnail,
    sub.trailer?.cover?.url,
    sub.stills?.[0]?.url,
  ];
  for (const raw of candidates) {
    const url = String(raw || '');
    const m = url.match(/\/(?:image|media\/vone)\/(20\d{2})\/(\d{2})\/(\d{2})\//);
    if (m) {
      const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
      if (Number.isFinite(ts) && ts > 0) return ts;
    }
  }
  return 0;
}

function normalizeMovieBoxSubject(sub: any, overrideBannerUrl = ''): NormalizedMedia | null {
  if (!sub || typeof sub !== 'object') return null;
  const subjectId = String(sub.subjectId || sub.id || '').trim();
  const title = decodeHtmlEntities(String(sub.title || sub.name || '')).trim();
  if (!title || !subjectId || subjectId === '0' || !/^\d{4,}$/.test(subjectId)) return null;

  const detailPath = String(sub.detailPath || '').trim() || `title-${subjectId}`;
  const mbPath = makeMovieBoxPath(detailPath, subjectId);
  movieboxSubjectIdByPath.set(mbPath, { subjectId, detailPath });

  const sType = Number(sub.subjectType || 1);
  mbSubjectTypeByPath.set(mbPath, sType);
  if (mbSubjectTypeByPath.size > 6000) {
    const oldestType = mbSubjectTypeByPath.keys().next().value;
    if (oldestType !== undefined) mbSubjectTypeByPath.delete(oldestType);
  }
  const coverUploadMs = extractMovieBoxCoverUploadMs(sub);
  if (coverUploadMs > 0) {
    mbCoverUploadMsByPath.set(mbPath, coverUploadMs);
    if (mbCoverUploadMsByPath.size > 6000) {
      const oldestCover = mbCoverUploadMsByPath.keys().next().value;
      if (oldestCover !== undefined) mbCoverUploadMsByPath.delete(oldestCover);
    }
  }

  const genreStr = String(sub.genre || '').trim();
  const isAnime = sType === 6 || /\banime\b/i.test(`${title} ${genreStr}`);
  const isSeries = !isAnime && (sType === 2 || sType === 7 || Number(sub.season || 0) > 0);
  const type = isAnime ? 'anime' : isSeries ? 'series' : 'movie';
  const typeBadge =
    sType === 7 ? 'Short Drama' : isAnime ? 'Anime' : isSeries ? 'Series' : 'Movie';

  const coverUrl = String(
    sub.cover?.url || sub.cover?.thumbnail || sub.image?.url || overrideBannerUrl || ''
  )
    .trim()
    .replace(/^http:\/\//i, 'https://');
  const bannerUrl = String(overrideBannerUrl || sub.stills?.[0]?.url || coverUrl)
    .trim()
    .replace(/^http:\/\//i, 'https://');

  const releaseDate = String(sub.releaseDate || '').trim();
  const yearMatch = releaseDate.match(/(19\d{2}|20\d{2})/) || title.match(/\((19\d{2}|20\d{2})\)/);
  const year = yearMatch ? yearMatch[1] : '2026';
  const uploadedAtMs = releaseDate ? Date.parse(releaseDate) || 0 : 0;

  const country = String(sub.countryName || '').trim() || 'International';
  const dubsRaw = Array.isArray(sub.dubs) ? sub.dubs : [];
  const subsText = String(sub.subtitles || '').trim();
  const isHindiDubbed =
    /\bhindi\b/i.test(title) ||
    dubsRaw.some((d: any) => /\bhindi\b/i.test(String(d?.lanName || '')));
  const firstDub = dubsRaw.find((d: any) => !d?.original && d?.lanName)?.lanName || '';
  const langDisplay =
    firstDub ||
    (country === 'Bangladesh'
      ? 'Bengali'
      : country === 'Korea' || country === 'South Korea'
        ? 'Korean'
        : country === 'India'
          ? 'Hindi'
          : country === 'Japan'
            ? 'Japanese'
            : country === 'China'
              ? 'Chinese'
              : subsText.split(',')[0]?.trim() || 'English');

  const rating =
    sub.imdbRatingValue && String(sub.imdbRatingValue) !== '0'
      ? String(sub.imdbRatingValue).trim()
      : '';
  const rawDescForAdult = decodeHtmlEntities(String(sub.description || sub.postTitle || '')).trim();
  const genreTokens = genreStr
    .toLowerCase()
    .split(/[,/|·]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const isAdult =
    Boolean(sub.isPornographic) ||
    ADULT_RE.test(`${title} ${genreStr}`) ||
    STRICT_ADULT_DESC_RE.test(rawDescForAdult) ||
    genreTokens.some((g) =>
      ['adult', 'erotic', 'erotica', 'hot', 'midnight', 'nsfw', 'xxx', 'porn', 'hentai', 'ecchi'].includes(g)
    );

  let platform = 'MovieStreamBD';
  if (/netflix/i.test(title)) platform = 'Netflix';
  else if (/prime/i.test(title)) platform = 'Prime Video';
  else if (/hoichoi/i.test(title)) platform = 'Hoichoi';
  else if (/chorki/i.test(title)) platform = 'Chorki';
  else if (country === 'Bangladesh') platform = 'Chorki';
  else if (country === 'India') platform = 'Zee5';
  else if (isAnime) platform = 'Crunchyroll';

  const normalized: NormalizedMedia = {
    id: subjectId,
    subjectId,
    path: mbPath,
    title,
    type,
    mediaType: type,
    typeBadge,
    quality: '1080p',
    language: langDisplay,
    audioLanguage: isHindiDubbed ? 'Hindi' : langDisplay,
    country: country === 'Korea' ? 'South Korea' : country,
    year,
    releaseDate,
    uploadedAtMs,
    genre: genreStr || (isSeries ? 'Drama' : 'Action'),
    platform,
    views: Number(sub.imdbRatingCount || 0) * 100 || 50_000,
    rating,
    status: isSeries ? 'Series' : 'Released',
    totalEpisodes: Number(sub.season || 0) > 0 ? 12 : 0,
    storyline:
      decodeHtmlEntities(String(sub.description || sub.postTitle || '')).trim() ||
      `${title} (${year}) · ${genreStr || typeBadge} · ${country}`,
    description: decodeHtmlEntities(String(sub.description || '')).trim(),
    poster: coverUrl,
    rawPoster: coverUrl,
    previewImage: coverUrl,
    bannerImage: bannerUrl,
    isAnime,
    isAdult,
    isHindiDubbed,
    isUpcoming: Boolean(sub.appointmentDate && !sub.hasResource),
    hasResource: sub.hasResource !== false,
    paletteColors: PALETTES[hashStr(title) % PALETTES.length],
    categories: [],
    timeAgo: releaseDate || year,
    episodePill: Number(sub.season || 0) > 0 ? `S${sub.season}` : '',
  };

  movieboxByPath.set(mbPath, normalized);
  if (movieboxByPath.size > 6000) {
    const oldest = movieboxByPath.keys().next().value;
    if (oldest !== undefined) movieboxByPath.delete(oldest);
  }
  return normalized;
}

async function resolveMovieBoxTarget(
  itemPath: string,
  title: string,
  explicitSubjectId = ''
): Promise<{ subjectId: string; detailPath: string } | null> {
  const cleanId = cleanStr(explicitSubjectId, 60);
  if (/^\d{5,}$/.test(cleanId)) {
    const parsedFromPath = parseMovieBoxPathParts(itemPath);
    if (parsedFromPath && parsedFromPath.subjectId === cleanId) {
      return parsedFromPath;
    }
    for (const entry of movieboxSubjectIdByPath.values()) {
      if (entry.subjectId === cleanId) return entry;
    }
    const det = await mbFetchCached(
      `/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(cleanId)}`,
      { method: 'GET', freshMs: 120_000, staleMs: 20 * 60_000, timeoutMs: 7000 }
    );
    const detailPath = String(det?.subject?.detailPath || parsedFromPath?.detailPath || `title-${cleanId}`).trim();
    const resolved = { subjectId: cleanId, detailPath };
    if (itemPath) movieboxSubjectIdByPath.set(itemPath, resolved);
    return resolved;
  }

  const direct = parseMovieBoxPathParts(itemPath);
  if (direct) return direct;

  if (/^\/(?:mlbd\/)?(?:movie|series|drama|anime|web-series)\/mKs_/i.test(itemPath || '')) {
    return null;
  }

  const cleanTitle = decodeHtmlEntities(String(title || ''))
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ')
    .replace(/\b(?:s|season)\s*0*\d+(?:\s*(?:ep|episode)\s*0*\d+(?:\s*[-–]\s*0*\d+)?)?\b/gi, ' ')
    .replace(/\b(?:full\s*hd|hd|web-?dl|hindi|bangla|bengali|dubbed|dual\s*audio|uncut|unrated)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanTitle.length < 2) return null;

  const data = await mbFetchCached('/wefeed-h5api-bff/subject/search', {
    method: 'POST',
    body: { keyword: cleanTitle, page: 1, perPage: 10, subjectType: 0 },
    freshMs: 300_000,
    staleMs: 20 * 60_000,
    timeoutMs: 8000,
    requireBearer: true,
  });
  const items = Array.isArray(data?.items) ? data.items : [];
  if (items.length === 0) return null;

  const targetExact = exactTitleKey(title || cleanTitle);
  const targetCleanExact = exactTitleKey(cleanTitle);
  const targetCanon = canonicalVideoKey(title || cleanTitle);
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
      const cTitle = decodeHtmlEntities(String(cand?.title || cand?.name || '')).trim();
      if (!cTitle || !cand?.subjectId) return null;
      const cExact = exactTitleKey(cTitle);
      const cCanon = canonicalVideoKey(cTitle);
      const cYearMatch = `${cand?.releaseDate || ''} ${cTitle}`.match(/\b(19\d{2}|20\d{2})\b/);
      const cYear = cYearMatch ? cYearMatch[1] : '';

      const isExact = (cExact === targetExact && Boolean(targetExact)) || (cExact === targetCleanExact && Boolean(targetCleanExact));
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

      // Reject unrelated search results so a movie poster never opens a different movie inside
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
  const result = {
    subjectId: String(best.subjectId),
    detailPath: String(best.detailPath || `title-${best.subjectId}`),
  };
  if (itemPath) movieboxSubjectIdByPath.set(itemPath, result);
  return result;
}

async function fetchMovieBoxFilterList(
  body: Record<string, unknown>,
  lang = 'en',
  bypassCache = false
): Promise<{ items: NormalizedMedia[]; totalCount: number; hasMore: boolean }> {
  const data = await mbFetchCached('/wefeed-h5api-bff/subject/filter', {
    method: 'POST',
    body: { perPage: 24, sort: 'Hottest', ...body },
    lang,
    freshMs: 180_000,
    staleMs: 20 * 60_000,
    timeoutMs: 9000,
    bypassCache,
  });
  const rawItems = Array.isArray(data?.items) ? data.items : [];
  const items = rawItems
    .map((s: any) => normalizeMovieBoxSubject(s))
    .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
  const pager = data?.pager && typeof data.pager === 'object' ? data.pager : {};
  const totalCount = Number(pager.totalCount || items.length || 0);
  const hasMore = Boolean(pager.hasMore);
  return { items, totalCount, hasMore };
}

async function fetchMovieBoxSearchList(
  keyword: string,
  page = 1,
  perPage = 24,
  subjectType = 0,
  lang = 'en'
): Promise<{ items: NormalizedMedia[]; totalCount: number; hasMore: boolean }> {
  const runSearch = async (kw: string, p: number) =>
    mbFetchCached('/wefeed-h5api-bff/subject/search', {
      method: 'POST',
      body: { keyword: kw, page: p, perPage, subjectType },
      lang,
      freshMs: 120_000,
      staleMs: 15 * 60_000,
      timeoutMs: 7500,
      requireBearer: true,
    });

  const data = await runSearch(keyword, page);
  let rawItems = Array.isArray(data?.items) ? data.items : [];
  if (rawItems.length < 4 && page === 1) {
    const cleanedKw = keyword
      .replace(/[()[\]{}.,:;_'"+!?/\\-]+/g, ' ')
      .replace(/\b(?:full\s*movie|movie|hd|hindi|bangla|bengali|dubbed|download|watch|online)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const extraPromises: Promise<any>[] = [
      mbFetchCached('/wefeed-h5api-bff/subject/search-suggest', {
        method: 'POST',
        body: { keyword, perPage },
        lang,
        freshMs: 120_000,
        staleMs: 10 * 60_000,
        timeoutMs: 5000,
      }),
    ];
    if (cleanedKw && cleanedKw.toLowerCase() !== keyword.toLowerCase() && cleanedKw.length >= 2) {
      extraPromises.push(runSearch(cleanedKw, 1));
    }

    const [sug, cleanedRes] = await Promise.all(extraPromises);
    if (Array.isArray(cleanedRes?.items) && cleanedRes.items.length > 0) {
      rawItems = [...rawItems, ...cleanedRes.items];
    }
    const sugItems = Array.isArray(sug?.items) ? sug.items : [];
    const sugSubjects = sugItems
      .map((el: any) => (el && typeof el === 'object' && el.subject ? el.subject : el))
      .filter((el: any) => el && el.subjectId);
    if (sugSubjects.length > 0) {
      rawItems = [...rawItems, ...sugSubjects];
    }
    if (rawItems.length === 0 && typeof sugItems[0]?.word === 'string' && sugItems[0].word.trim()) {
      const sugWord = sugItems[0].word.trim();
      if (sugWord.toLowerCase() !== keyword.toLowerCase()) {
        const retrySearch = await runSearch(sugWord, 1);
        if (Array.isArray(retrySearch?.items)) rawItems = retrySearch.items;
      }
    }
  }
  const items = rawItems
    .map((s: any) => normalizeMovieBoxSubject(s))
    .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
  const pager = data?.pager && typeof data.pager === 'object' ? data.pager : {};
  return {
    items,
    totalCount: Number(pager.totalCount || items.length),
    hasMore: Boolean(pager.hasMore),
  };
}

function srtToWebVtt(rawText: string): string {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return 'WEBVTT\n\n';
  if (/^WEBVTT/i.test(cleaned)) return cleaned;
  const converted = cleaned.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  return `WEBVTT\n\n${converted}\n`;
}

const mbScrapedDubsCache = new Map<string, { dubs: any[]; expiresAt: number }>();

async function scrapeMovieBoxDubsBackground(subjectId: string, detailPath: string): Promise<any[]> {
  const hit = mbScrapedDubsCache.get(subjectId);
  if (hit && hit.expiresAt > Date.now()) return hit.dubs;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3200);
    const phResp = await fetch(
      `https://moviebox.ph/movies/${encodeURIComponent(detailPath)}?id=${encodeURIComponent(subjectId)}`,
      { headers: { 'User-Agent': MOVIEBOX_UA }, signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (!phResp.ok) return [];
    const html = await phResp.text();
    const dubMatches = [
      ...html.matchAll(
        /"subjectId":"(\d+)","lanName":"([^"]+)","lanCode":"([^"]+)","original":(true|false),"type":(\d+),"detailPath":"([^"]+)"/g
      ),
    ];
    const dubs = dubMatches.map((m) => ({
      subjectId: m[1],
      lanName: m[2],
      lanCode: m[3],
      original: m[4] === 'true',
      type: Number(m[5]),
      detailPath: m[6],
    }));
    mbScrapedDubsCache.set(subjectId, { dubs, expiresAt: Date.now() + 15 * 60_000 });
    if (mbScrapedDubsCache.size > 400) {
      const oldest = mbScrapedDubsCache.keys().next().value;
      if (oldest !== undefined) mbScrapedDubsCache.delete(oldest);
    }
    return dubs;
  } catch {
    return [];
  }
}

const mbDetailFallbackCache = new Map<string, { payload: any; expiresAt: number }>();

async function buildMovieBoxDetailFallback(
  subjectId: string,
  detailPath: string
): Promise<any | null> {
  const fbHit = mbDetailFallbackCache.get(subjectId);
  if (fbHit && fbHit.expiresAt > Date.now()) {
    return fbHit.payload;
  }

  const exactPath = makeMovieBoxPath(detailPath, subjectId);
  let known = movieboxByPath.get(exactPath) || null;
  if (!known) {
    for (const entry of movieboxByPath.values()) {
      if (entry.subjectId === subjectId) {
        known = entry;
        break;
      }
    }
  }

  let htmlTitle = '';
  let htmlDesc = '';
  let htmlPoster = '';
  let scrapedDubs: any[] = [];
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2800);
    const pg = await fetch(
      `https://moviebox.ph/detail/${encodeURIComponent(detailPath)}?id=${encodeURIComponent(subjectId)}`,
      { headers: { 'User-Agent': MOVIEBOX_UA }, signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (pg.ok) {
      const html = await pg.text();
      const tMatch = html.match(/<title>([^<]+)<\/title>/i)?.[1] || '';
      htmlTitle = decodeHtmlEntities(tMatch)
        .replace(/^Watch\s+/i, '')
        .replace(/\s+on\s+MovieBox.*$/i, '')
        .trim();
      const dMatch = html.match(/name="description"\s+content="([^"]+)"/i)?.[1] || '';
      htmlDesc = decodeHtmlEntities(dMatch)
        .replace(/^Watch\s+[^.]+\.\s*/i, '')
        .replace(/\s*Find old Moviebox favorites.*$/i, '')
        .trim();
      const imgMatch = html.match(/property="og:image"\s+content="([^"]+)"/i)?.[1] || '';
      htmlPoster = imgMatch.trim().replace(/^http:\/\//i, 'https://');
      const dubMatches = [
        ...html.matchAll(
          /"subjectId":"(\d+)","lanName":"([^"]+)","lanCode":"([^"]+)","original":(true|false),"type":(\d+),"detailPath":"([^"]+)"/g
        ),
      ];
      scrapedDubs = dubMatches.map((m) => ({
        subjectId: m[1],
        lanName: m[2],
        lanCode: m[3],
        original: m[4] === 'true',
        type: Number(m[5]),
        detailPath: m[6],
      }));
      if (scrapedDubs.length > 0) {
        mbScrapedDubsCache.set(subjectId, { dubs: scrapedDubs, expiresAt: Date.now() + 15 * 60_000 });
      }
    }
  } catch {
    // ignore HTML fallback timeout
  }

  if (!known && !htmlTitle) return null;

  const title = known?.title || htmlTitle || 'Title';
  const poster = known?.poster || htmlPoster || '';
  const isEpisodic =
    known ? known.type !== 'movie' : /\b(?:s\d+|season|anime|series|episode)\b/i.test(title);
  const type = known?.type || (isEpisodic ? 'anime' : 'movie');
  const norm: NormalizedMedia = known || {
    id: subjectId,
    subjectId,
    path: exactPath,
    title,
    type,
    mediaType: type,
    typeBadge: type === 'anime' ? 'Anime' : type === 'series' ? 'Series' : 'Movie',
    quality: '1080p HD',
    language: 'English',
    audioLanguage: 'English',
    country: 'International',
    year: '2025',
    releaseDate: '',
    uploadedAtMs: Date.now(),
    genre: type === 'anime' ? 'Anime, Action' : 'Drama',
    platform: 'MovieStreamBD',
    views: 0,
    rating: '',
    status: '',
    totalEpisodes: isEpisodic ? 24 : 1,
    storyline: htmlDesc,
    description: htmlDesc,
    poster,
    rawPoster: poster,
    previewImage: poster,
    bannerImage: poster,
    isAnime: type === 'anime',
    isAdult: false,
    isHindiDubbed: /\bhindi\b/i.test(title),
    isUpcoming: false,
    hasResource: true,
    paletteColors: [],
    categories: [type === 'anime' ? 'Anime' : type === 'series' ? 'Series' : 'Movie'],
    timeAgo: '',
    episodePill: isEpisodic ? '24 Eps' : '',
  };
  if (!norm.storyline && htmlDesc) norm.storyline = htmlDesc;
  if (!norm.description && htmlDesc) norm.description = htmlDesc;
  if (!norm.poster && poster) norm.poster = poster;

  const episodes: Array<{
    label: string;
    number: number;
    seasonNumber: number;
    episodeNumber: number;
    thumbnail: string;
    kind: string;
    sources: unknown[];
  }> = [];

  if (norm.type === 'movie') {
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
    const epTotal = Math.max(12, Math.min(36, norm.totalEpisodes || 24));
    for (let ep = 1; ep <= epTotal; ep++) {
      episodes.push({
        label: `Episode ${ep}`,
        number: ep,
        seasonNumber: 1,
        episodeNumber: ep,
        thumbnail: norm.poster,
        kind: `Season 1 · Episode ${ep}`,
        sources: [],
      });
    }
  }

  const warmSe = episodes[0]?.seasonNumber ?? 1;
  const warmEp = episodes[0]?.episodeNumber ?? 1;
  void fetchMovieBoxStreamsAndCaptions(subjectId, detailPath, warmSe, warmEp).catch(() => {});

  const dubs = scrapedDubs
    .filter((d: any) => d && d.subjectId && d.lanName)
    .map((d: any) => ({
      language: decodeHtmlEntities(String(d.lanName)),
      label: decodeHtmlEntities(String(d.lanName)),
      path: makeMovieBoxPath(String(d.detailPath || detailPath), String(d.subjectId)),
    }));

  const payload = {
    ok: true,
    detail: {
      ...norm,
      storyline: norm.storyline || htmlDesc || `${norm.title} — Stream or download in HD.`,
      runtime: 'Full HD',
      country: norm.country || 'International',
      audioLanguage: norm.audioLanguage || norm.language || 'English',
      seasonsCount: norm.type === 'movie' ? 0 : 1,
      episodes,
      dubs,
      staff: [],
      related: [],
      comments: [],
    },
  };
  mbDetailFallbackCache.set(subjectId, { payload, expiresAt: Date.now() + 5 * 60_000 });
  if (mbDetailFallbackCache.size > 300) {
    const oldest = mbDetailFallbackCache.keys().next().value;
    if (oldest !== undefined) mbDetailFallbackCache.delete(oldest);
  }
  return payload;
}

async function fetchMovieBoxDetailPayload(
  subjectId: string,
  detailPath: string,
  lang = 'en'
): Promise<any | null> {
  const qs = new URLSearchParams({ detailPath, subjectId });
  const data = await mbFetchCached(`/wefeed-h5api-bff/detail?${qs.toString()}`, {
    method: 'GET',
    lang,
    freshMs: 120_000,
    staleMs: 20 * 60_000,
    timeoutMs: 8000,
  });
  if (!data?.subject) {
    return buildMovieBoxDetailFallback(subjectId, detailPath);
  }

  const sub = data.subject;
  const norm = normalizeMovieBoxSubject(sub);
  if (!norm) return buildMovieBoxDetailFallback(subjectId, detailPath);

  const seasonsRaw = Array.isArray(data.resource?.seasons) ? data.resource.seasons : [];
  const episodes: Array<{
    label: string;
    number: number;
    seasonNumber: number;
    episodeNumber: number;
    thumbnail: string;
    kind: string;
    sources: unknown[];
  }> = [];

  if (seasonsRaw.length > 0) {
    for (const seObj of seasonsRaw) {
      const seNum = Number(seObj?.se ?? 0);
      const maxEp = Number(seObj?.maxEp ?? 0);
      if (seNum === 0) {
        episodes.push({
          label: `${norm.title} (${norm.quality})`,
          number: 1,
          seasonNumber: 0,
          episodeNumber: 0,
          thumbnail: norm.poster,
          kind: 'Feature Film',
          sources: [],
        });
      } else {
        const count = Math.max(1, Math.min(200, maxEp || 1));
        for (let ep = 1; ep <= count; ep++) {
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
  } else {
    for (let ep = 1; ep <= 8; ep++) {
      episodes.push({
        label: `Episode ${ep}`,
        number: ep,
        seasonNumber: 1,
        episodeNumber: ep,
        thumbnail: norm.poster,
        kind: `Season 1 · Episode ${ep}`,
        sources: [],
      });
    }
  }

  let dubsRaw = Array.isArray(sub.dubs) ? sub.dubs : [];
  if (dubsRaw.length === 0) {
    const cachedDubs = mbScrapedDubsCache.get(subjectId);
    if (cachedDubs && cachedDubs.expiresAt > Date.now()) {
      dubsRaw = cachedDubs.dubs;
    } else {
      // Non-blocking / ultra-short 450ms race so detail responses never stall 3-5 seconds on HTML scraping
      const scrapePromise = scrapeMovieBoxDubsBackground(subjectId, detailPath);
      const fastDubs = await Promise.race<any[] | null>([
        scrapePromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
      ]);
      if (fastDubs && fastDubs.length > 0) dubsRaw = fastDubs;
    }
  }

  // Silently pre-warm primary episode stream + captions so WatchScreen starts instantaneously
  if (norm.hasResource !== false) {
    const firstEp = episodes[0];
    const warmSe = firstEp ? firstEp.seasonNumber : norm.type === 'movie' ? 0 : 1;
    const warmEp = firstEp ? firstEp.episodeNumber : norm.type === 'movie' ? 0 : 1;
    void fetchMovieBoxStreamsAndCaptions(subjectId, detailPath, warmSe, warmEp).catch(() => {});
  }

  const dubs = dubsRaw
    .filter((d: any) => d && d.subjectId && d.lanName)
    .map((d: any) => ({
      language: decodeHtmlEntities(String(d.lanName)),
      label: decodeHtmlEntities(String(d.lanName)),
      path: makeMovieBoxPath(String(d.detailPath || detailPath), String(d.subjectId)),
    }));

  const starsRaw = Array.isArray(data.stars) ? data.stars : [];
  const staffMap = new Map<string, { staffId: string; name: string; role: string; avatar: string }>();
  for (const s of starsRaw) {
    if (!s || !s.name) continue;
    const staffId = String(s.staffId || '').trim();
    const name = decodeHtmlEntities(String(s.name)).trim();
    const role = decodeHtmlEntities(String(s.character || (s.staffType === 2 ? 'Director' : 'Cast'))).trim();
    const avatar = String(s.avatarUrl || '').replace(/^http:\/\//i, 'https://');
    const key = `${staffId}::${name.toLowerCase()}`;
    const existing = staffMap.get(key);
    if (!existing) {
      staffMap.set(key, { staffId, name, role, avatar });
    } else {
      if (!existing.avatar && avatar) existing.avatar = avatar;
      if (role && !existing.role.toLowerCase().includes(role.toLowerCase())) {
        existing.role = existing.role ? `${existing.role} · ${role}` : role;
      }
    }
  }
  const staff = [...staffMap.values()];

  const commentsRaw = Array.isArray(data.postList?.items) ? data.postList.items : [];

  return {
    ok: true,
    detail: {
      ...norm,
      episodes,
      dubs:
        dubs.length > 0
          ? dubs
          : [{ language: norm.language || 'Original Audio', label: norm.language || 'Original Audio', path: norm.path }],
      staff,
    },
    commentsRaw,
  };
}

let mbPlayV1BlockedUntil = 0;

function isMovieBoxDeprecationClip(st: any): boolean {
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
}

async function fetchMovieBoxStreamsAndCaptions(
  subjectId: string,
  detailPath: string,
  se: number,
  ep: number,
  bypassCache = false
): Promise<{
  sources: any[];
  downloads: any[];
  subtitles: any[];
  vipLockedOnly?: boolean;
  hasVipLockedHd?: boolean;
} | null> {
  const detailReferer = `${MOVIEBOX_PLAYER_REFERER}movies/${encodeURIComponent(detailPath)}?id=${encodeURIComponent(subjectId)}`;

  const tryDownload = async (sIdx: number, eIdx: number) => {
    const qs = new URLSearchParams({
      subjectId,
      se: String(sIdx),
      ep: String(eIdx),
      detailPath,
    });
    return await mbFetchCached(`/wefeed-h5api-bff/subject/download?${qs.toString()}`, {
      method: 'GET',
      referer: detailReferer,
      freshMs: 60_000,
      staleMs: 5 * 60_000,
      timeoutMs: 9500,
      bypassCache,
    });
  };

  const tryPlay = async (sIdx: number, eIdx: number) => {
    if (mbPlayV1BlockedUntil > Date.now()) return null;
    const qs = new URLSearchParams({
      subjectId,
      se: String(sIdx),
      ep: String(eIdx),
      detailPath,
      streamSignType: '1',
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const resp = await fetch(`${MOVIEBOX_HOSTS[0]}/wefeed-h5api-bff/subject/play?${qs.toString()}`, {
        method: 'GET',
        headers: buildMovieBoxHeaders({
          referer: detailReferer,
          useBearer: Boolean(mbBearerToken),
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      captureMovieBoxTokenFromHeaders(resp);
      if (resp.status === 403) {
        const bodyText = await resp.text().catch(() => '');
        if (bodyText.includes('PLAY_V2_REQUIRED')) {
          mbPlayV1BlockedUntil = Date.now() + 10 * 60_000;
        }
        return null;
      }
      if (!resp.ok) return null;
      const json = (await resp.json().catch(() => null)) as any;
      if (json?.code === 0 && json.data !== undefined) return json.data;
      return null;
    } catch {
      clearTimeout(timer);
      return null;
    }
  };

  const reqEp = se === 0 ? 0 : ep;
  let dlData = await tryDownload(se, reqEp);
  const extractPlayable = (d: any) =>
    (Array.isArray(d?.downloads) ? d.downloads : []).filter((st: any) => {
      const u = String(st?.url || '').trim();
      return /^https?:\/\//i.test(u) && !isMovieBoxDeprecationClip(st);
    });

  const hasLockedEntry = (d: any) =>
    Array.isArray(d?.downloads) &&
    d.downloads.some((st: any) => Boolean(st?.vipLocked) && !String(st?.url || '').trim());
  const hasLockedHdEntry = (d: any) =>
    Array.isArray(d?.downloads) &&
    d.downloads.some(
      (st: any) =>
        Boolean(st?.vipLocked) &&
        !String(st?.url || '').trim() &&
        (Number(st?.resolution || st?.resolutions || 0) || 0) >= 720
    );

  let sawVipLockedEntry = hasLockedEntry(dlData);
  let sawVipLockedHd = hasLockedHdEntry(dlData);

  let rawStreams = extractPlayable(dlData);
  if (rawStreams.length === 0 && se === 0) {
    const altDl = await tryDownload(1, 1);
    const altPlayable = extractPlayable(altDl);
    if (altPlayable.length > 0 || !dlData) {
      dlData = altDl;
      rawStreams = altPlayable;
    }
    if (hasLockedEntry(altDl)) sawVipLockedEntry = true;
    if (hasLockedHdEntry(altDl)) sawVipLockedHd = true;
  } else if (rawStreams.length === 0 && se === 1 && ep === 1) {
    const altDl = await tryDownload(0, 0);
    const altPlayable = extractPlayable(altDl);
    if (altPlayable.length > 0 || !dlData) {
      dlData = altDl;
      rawStreams = altPlayable;
    }
    if (hasLockedEntry(altDl)) sawVipLockedEntry = true;
    if (hasLockedHdEntry(altDl)) sawVipLockedHd = true;
  }

  let rawCaptions: any[] = Array.isArray(dlData?.captions) ? dlData.captions : [];

  // Fallback to legacy /subject/play only if download returned nothing and play v1 is not blocked
  if (rawStreams.length === 0 && mbPlayV1BlockedUntil <= Date.now()) {
    let playData = await tryPlay(se, reqEp);
    if ((!playData?.streams || playData.streams.length === 0) && se === 0) {
      playData = await tryPlay(1, 1);
    } else if ((!playData?.streams || playData.streams.length === 0) && se === 1 && ep === 1) {
      playData = await tryPlay(0, 0);
    }
    rawStreams = (Array.isArray(playData?.streams) ? playData.streams : []).filter(
      (st: any) => /^https?:\/\//i.test(String(st?.url || '').trim()) && !isMovieBoxDeprecationClip(st)
    );
  }

  if (rawStreams.length === 0) {
    return sawVipLockedEntry
      ? { sources: [], downloads: [], subtitles: [], vipLockedOnly: true, hasVipLockedHd: sawVipLockedHd }
      : null;
  }

  const sources: any[] = [];
  for (const st of rawStreams) {
    const rawUrl = String(st?.url || '').trim().replace(/^http:\/\//i, 'https://');
    if (!rawUrl || !rawUrl.startsWith('https://')) continue;
    const key = registerMediaUrl(rawUrl);
    if (!key) continue;
    const resStr = String(st.resolutions || st.resolution || '720').trim();
    const qLabel = /^\d+$/.test(resStr) ? `${resStr}p` : resStr;
    const proxyPath = `/api/mlbd-stream.mp4?k=${encodeURIComponent(key)}`;
    const sizeBytes = Number(st.size || 0) || 0;
    sources.push({
      id: String(st.id || key),
      url: proxyPath,
      proxyUrl: proxyPath,
      downloadUrl: `${proxyPath}&download=1`,
      quality: qLabel,
      provider: `MovieStreamBD CDN (${qLabel})`,
      type: 'video/mp4',
      format: String(st.format || 'MP4'),
      sizeBytes,
      serverOk: true,
      autoFast: true,
      serverLatencyMs: 120,
      directAttachment: false,
      skipProbe: true,
    });
  }

  if (sources.length === 0) {
    return sawVipLockedEntry
      ? { sources: [], downloads: [], subtitles: [], vipLockedOnly: true, hasVipLockedHd: sawVipLockedHd }
      : null;
  }
  sources.sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0));

  // Use inline captions from /subject/download when present; otherwise fall back to /subject/caption
  if (rawCaptions.length === 0) {
    const firstStreamId = String(rawStreams[0]?.id || '');
    if (firstStreamId) {
      const capQs = new URLSearchParams({
        format: 'MP4',
        id: firstStreamId,
        subjectId,
        detailPath,
      });
      const capData = await mbFetchCached(`/wefeed-h5api-bff/subject/caption?${capQs.toString()}`, {
        method: 'GET',
        referer: detailReferer,
        freshMs: 300_000,
        staleMs: 20 * 60_000,
        timeoutMs: 6500,
      });
      rawCaptions = Array.isArray(capData?.captions) ? capData.captions : [];
    }
  }

  const subtitles: any[] = [];
  for (const c of rawCaptions) {
    const subUrl = String(c?.url || '').trim();
    if (!subUrl) continue;
    const subKey = registerMediaUrl(subUrl);
    if (!subKey) continue;
    const subFileId = crypto.createHash('sha256').update(subUrl).digest('base64url').slice(0, 20);
    subtitles.push({
      url: `/api/moviebox-subtitle/${subFileId}.vtt?k=${encodeURIComponent(subKey)}`,
      label: decodeHtmlEntities(String(c.lanName || c.lan || 'Subtitle')),
      language: String(c.lan || 'en'),
    });
  }

  return {
    sources,
    downloads: [...sources],
    subtitles,
    hasVipLockedHd: sawVipLockedHd,
  };
}

const SAMPLE_VIDEOS = [
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  'https://vjs.zencdn.net/v/oceans.mp4',
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
  'https://test-streams.mux.dev/tos_ismc/main.m3u8',
];

function loadArchive(): { items: NormalizedMedia[]; byPath: Map<string, NormalizedMedia> } {
  const archivePath = path.resolve(APP_ROOT, 'data', 'mlbd-archive.json.gz');
  const byPath = new Map<string, NormalizedMedia>();
  if (!fs.existsSync(archivePath)) return { items: [], byPath };
  try {
    const raw = zlib.gunzipSync(fs.readFileSync(archivePath)).toString('utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { items: [], byPath };

    const byCanonicalKey = new Map<string, NormalizedMedia>();
    const list: NormalizedMedia[] = [];

    for (let i = 0; i < parsed.length; i++) {
      const normalized = inferMetadata(parsed[i], i);
      if (!normalized) continue;

      const tKey =
        canonicalVideoKey(normalized.title) ||
        exactTitleKey(normalized.title) ||
        normalized.path.toLowerCase();
      const existing = byCanonicalKey.get(tKey);
      if (!existing) {
        byCanonicalKey.set(tKey, normalized);
        list.push(normalized);
        byPath.set(normalized.path, normalized);
      } else {
        // Merge categories & preserve best metadata while collapsing repeated identical scrapes
        const mergedCats = new Set([...existing.categories, ...normalized.categories]);
        existing.categories = [...mergedCats];
        if (normalized.isAdult) existing.isAdult = true;
        if (normalized.isHindiDubbed) existing.isHindiDubbed = true;
        if (!existing.poster && normalized.poster) {
          existing.poster = normalized.poster;
          existing.rawPoster = normalized.rawPoster;
          existing.previewImage = normalized.previewImage;
          existing.bannerImage = normalized.bannerImage;
        }
        if (normalized.views > existing.views) existing.views = normalized.views;
        if (normalized.uploadedAtMs > existing.uploadedAtMs) existing.uploadedAtMs = normalized.uploadedAtMs;
        if (normalized.totalEpisodes > existing.totalEpisodes) {
          existing.totalEpisodes = normalized.totalEpisodes;
          if (normalized.episodePill) existing.episodePill = normalized.episodePill;
          if (normalized.title.length > existing.title.length) existing.title = normalized.title;
        }
        if (!existing.rating && normalized.rating) existing.rating = normalized.rating;
        if (!byPath.has(normalized.path)) {
          byPath.set(normalized.path, existing);
        }
      }
    }
    return { items: list, byPath };
  } catch (err) {
    console.warn('Archive load warning:', err instanceof Error ? err.message : String(err));
    return { items: [], byPath };
  }
}

const ARCHIVE_DATA = loadArchive();
const ARCHIVE_ITEMS: NormalizedMedia[] = ARCHIVE_DATA.items;
const ARCHIVE_BY_PATH: Map<string, NormalizedMedia> = ARCHIVE_DATA.byPath;

function buildArchiveReels() {
  const picks = ARCHIVE_ITEMS.filter((i) => !i.isAdult && i.poster).slice(0, 12);
  if (picks.length === 0) {
    return [
      {
        id: 'reel-101',
        subjectId: '101',
        path: '/mb/shadow-of-dhaka-101',
        title: 'Shadow of Dhaka — Official Teaser',
        reelType: 'trailer',
        playUrl: '',
        poster: '',
        durationSec: 15,
        year: '2026',
        rating: '8.6',
        genre: 'Action, Thriller',
        season: 0,
        episode: 1,
        description: 'Quick Preview · Action, Thriller',
      },
      {
        id: 'reel-102',
        subjectId: '102',
        path: '/mb/seoul-midnight-express-102',
        title: 'Seoul Midnight Express — Ep 1 Short',
        reelType: 'shorttv',
        playUrl: '',
        poster: '',
        durationSec: 15,
        year: '2026',
        rating: '8.8',
        genre: 'Drama, Mystery',
        season: 1,
        episode: 1,
        description: 'ShortTV · K-Drama Mystery',
      },
    ];
  }
  return picks.map((item, idx) => ({
    id: `reel-${item.id}`,
    subjectId: item.subjectId,
    path: item.path,
    title: `${item.title.replace(/\s*\[[^\]]*\]\s*/g, '')} — ${idx % 2 === 0 ? 'Official Teaser' : 'Ep 1 Short'}`,
    reelType: idx % 2 === 0 ? 'trailer' : 'shorttv',
    playUrl: '',
    poster: item.poster,
    durationSec: idx % 3 === 2 ? 60 : 15,
    year: item.year,
    rating: item.rating || '8.4',
    genre: item.genre,
    season: item.type === 'series' ? 1 : 0,
    episode: 1,
    description: `${idx % 2 === 0 ? 'Quick Preview' : 'ShortTV'} · ${item.language || item.genre}`,
  }));
}

const ARCHIVE_REELS = buildArchiveReels();

function filterBySafe(items: NormalizedMedia[], safe: boolean): NormalizedMedia[] {
  return safe ? items.filter((i) => !i.isAdult) : items;
}

function filterByCategory(items: NormalizedMedia[], category: string): NormalizedMedia[] {
  const c = category.trim().toLowerCase();
  if (!c || c === '/' || c === '/all' || c === '/new' || c === '/mostwatch/7d') return items;
  if (c === '/updates-24h') {
    return [...items].sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);
  }
  if (c === '/type/movies' || c === '/movies') return items.filter((i) => i.type === 'movie');
  if (c === '/type/series' || c === '/series' || c === '/drama' || c === '/ongoing') {
    return items.filter((i) => i.type === 'series' || i.categories.includes('/drama') || i.categories.includes('/ongoing'));
  }
  if (c === '/anime') return items.filter((i) => i.isAnime || i.categories.includes('/anime'));
  if (c === '/bollywood') return items.filter((i) => i.categories.includes('/bollywood') || (i.country === 'India' && /hindi/i.test(i.language)));
  if (c === '/southindian') return items.filter((i) => i.categories.includes('/southIndian') || /tamil|telugu|malayalam|kannada/i.test(i.language));
  if (c === '/language/bangla' || c === '/language/bengali') {
    return items.filter((i) => i.categories.includes('/language/bangla') || /bangla|bengali/i.test(i.language));
  }
  if (c === '/language/bangla-dubbed') {
    return items.filter((i) => i.categories.includes('/language/bangla-dubbed') || /bangla\s*dub/i.test(`${i.title} ${i.language}`));
  }
  if (c === '/language/dual-audio') {
    return items.filter((i) => /dual/i.test(`${i.language} ${i.title}`));
  }
  if (c === '/language/hindi-dubbed') {
    return items.filter((i) => i.isHindiDubbed);
  }
  if (c === '/language/english') {
    return items.filter((i) => /english/i.test(i.language));
  }
  if (c === '/language/korean') {
    return items.filter((i) => /korean/i.test(i.language) || i.country === 'South Korea');
  }
  if (c === '/language/chinese') {
    return items.filter((i) => /chinese|mandarin/i.test(i.language) || i.country === 'China');
  }
  if (c === '/language/japanese-drama') {
    return items.filter((i) => (/japanese/i.test(i.language) || i.country === 'Japan') && !i.isAnime);
  }
  if (c === '/genre/animation') {
    return items.filter((i) => i.genre.toLowerCase().includes('animation') || i.isAnime);
  }
  if (c === '/archive') return items;
  if (
    c === '/midnight' ||
    c === '/adult18plus' ||
    c === '/adult' ||
    c === '/18+' ||
    c === '/hot' ||
    c === '/genre/adult' ||
    c === '/genre/erotic' ||
    c === '/genre/hot'
  ) {
    return items.filter((i) => i.isAdult);
  }
  if (c === '/genre/horror') {
    return items.filter((i) => i.genre.toLowerCase().includes('horror'));
  }
  if (c === '/category/wwe') {
    return items.filter((i) => /\bwwe\b|wrestle|smackdown|raw\b|royal rumble/i.test(i.title));
  }
  if (c.includes('mcu') || c.includes('marvel')) {
    return items.filter((i) => /\bmarvel|avengers|spider-man|iron man|thor|captain america|deadpool|loki|venom|x-men|fantastic four|daredevil\b/i.test(i.title));
  }
  if (c.includes('dc-universe')) {
    return items.filter((i) => /\bbatman|superman|joker|aquaman|flash|wonder woman|justice league|penguin|peacemaker|suicide squad\b/i.test(i.title));
  }
  if (c.startsWith('/language/')) {
    const lang = c.replace('/language/', '').replace(/-/g, ' ');
    return items.filter((i) => i.language.toLowerCase().includes(lang));
  }
  if (c.startsWith('/genre/')) {
    const genre = c.replace('/genre/', '').replace(/-/g, ' ');
    return items.filter((i) => i.genre.toLowerCase().includes(genre));
  }
  return items.filter((i) => i.categories.some((x) => x.toLowerCase() === c));
}

function paginate<T>(items: T[], page: number, pageSize = PAGE_SIZE) {
  const safePage = Math.max(1, Math.min(5000, Math.floor(page) || 1));
  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const start = (clampedPage - 1) * pageSize;
  return {
    ok: true,
    items: items.slice(start, start + pageSize),
    page: clampedPage,
    totalPages,
    totalCount,
    hasMore: clampedPage < totalPages,
    isFromArchive: true,
  };
}

let upstreamUnhealthyUntil = 0;

interface CacheEntry {
  data: any;
  freshUntil: number;
  staleUntil: number;
}

const MAX_CACHE_ENTRIES = 350;
const upstreamCache = new Map<string, CacheEntry>();
const inflightUpstream = new Map<string, Promise<any | null>>();

function pruneCache() {
  if (upstreamCache.size <= MAX_CACHE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of upstreamCache) {
    if (v.staleUntil < now) upstreamCache.delete(k);
  }
  while (upstreamCache.size > MAX_CACHE_ENTRIES) {
    const oldest = upstreamCache.keys().next().value;
    if (oldest === undefined) break;
    upstreamCache.delete(oldest);
  }
}

function isSafeRelativeApiPath(p: string): boolean {
  return p.startsWith('/api/') && !p.includes('..') && !p.includes('\\') && !p.includes('@');
}

function sanitizeDownloadFilename(raw: string, fallback = 'MovieStreamBD-Video.mp4'): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n"/\\;:*?<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
  if (!cleaned) return fallback;
  return /\.[a-z0-9]{2,5}$/i.test(cleaned) ? cleaned : `${cleaned}.mp4`;
}

function inferMediaMimeType(filename: string, sourceUrl: string, upstreamCt: string): string {
  const ct = String(upstreamCt || '').trim();
  const ctLow = ct.toLowerCase();
  const isGeneric =
    !ctLow ||
    ctLow.startsWith('application/octet-stream') ||
    ctLow.startsWith('binary/octet-stream') ||
    ctLow.startsWith('image/');
  if (!isGeneric) return ct;

  const hint = `${filename || ''} ${sourceUrl || ''}`.toLowerCase();
  const extMatch = hint.match(/\.(zip|rar|7z|tar|gz|mkv|webm|mov|avi|m4v|mp4)(?:$|[?\s#])/i);
  switch (extMatch?.[1]) {
    case 'zip':
      return 'application/zip';
    case 'rar':
      return 'application/vnd.rar';
    case '7z':
      return 'application/x-7z-compressed';
    case 'tar':
      return 'application/x-tar';
    case 'gz':
      return 'application/gzip';
    case 'mkv':
      return 'video/x-matroska';
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case 'avi':
      return 'video/x-msvideo';
    case 'm4v':
    case 'mp4':
    default:
      return 'video/mp4';
  }
}

function sanitizeRangeHeader(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  return /^bytes=\d*-\d*$/i.test(trimmed) ? trimmed : '';
}

const MEDIA_TOKEN_SECRET =
  process.env.MEDIA_PROXY_SECRET || 'msbd-stateless-media-proxy-secret-2026';
const MEDIA_AES_KEY = crypto.scryptSync(MEDIA_TOKEN_SECRET, 'msbd-aes-salt-v1', 32);
const MEDIA_REGISTRY_TTL_MS = 2 * 60 * 60_000;
const MEDIA_REGISTRY_MAX = 4000;
const MP4_OPEN_RANGE_CHUNK_BYTES = 28 * 1024 * 1024; // 28 MB per open-ended range request (< 32 MB proxy limit) to slash mid-play range restarts
const MEDIA_HARD_RANGE_CAP_BYTES = 30 * 1024 * 1024; // 30 MB hard ceiling for closed ranges
const MEDIA_SMALL_RANGE_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const MEDIA_SMALL_RANGE_CACHE_MAX_TOTAL = 24 * 1024 * 1024;
const MEDIA_SMALL_RANGE_CACHE_TTL_MS = 90_000;

interface CachedMediaRangeEntry {
  status: number;
  contentType: string;
  contentRange: string | null;
  acceptRanges: string;
  body: Buffer;
  expiresAt: number;
}
const mediaRangeChunkCache = new Map<string, CachedMediaRangeEntry>();
let mediaRangeCacheBytes = 0;

function storeMediaRangeCache(key: string, entry: CachedMediaRangeEntry) {
  const now = Date.now();
  for (const [k, v] of mediaRangeChunkCache) {
    if (v.expiresAt <= now) {
      mediaRangeCacheBytes -= v.body.length;
      mediaRangeChunkCache.delete(k);
    }
  }
  while (mediaRangeCacheBytes + entry.body.length > MEDIA_SMALL_RANGE_CACHE_MAX_TOTAL && mediaRangeChunkCache.size > 0) {
    const oldestKey = mediaRangeChunkCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldVal = mediaRangeChunkCache.get(oldestKey);
    if (oldVal) mediaRangeCacheBytes -= oldVal.body.length;
    mediaRangeChunkCache.delete(oldestKey);
  }
  const prev = mediaRangeChunkCache.get(key);
  if (prev) mediaRangeCacheBytes -= prev.body.length;
  mediaRangeChunkCache.set(key, entry);
  mediaRangeCacheBytes += entry.body.length;
}

const STATIC_ALLOWED_MEDIA_HOST_SUFFIXES = [
  'newcdn.autos',
  'movielinkbdcdn1.workers.dev',
  'movielinkbdcdn.workers.dev',
  'movielinkbd.workers.dev',
  'edge-delivery.workers.dev',
  'edge-s2k9v7.workers.dev',
  'hakunaymatata.com',
  'aoneroom.com',
  'aisports.cc',
  'aisports.mobi',
];

const registeredMediaUrls = new Map<string, { url: string; expiresAt: number }>();
const urlToStatelessToken = new Map<string, string>();
const registeredMediaHosts = new Set<string>();

function isIpOrPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (h.includes(':') || h.startsWith('[')) return true; // IPv6 literal
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true; // IPv4 literal
  if (/^(?:0x[\da-f]+|\d+)$/i.test(h)) return true; // numeric/hex IP literal
  if (!h.includes('.')) return true;
  return false;
}

function isSafePublicHttpsUrl(raw: string): URL | null {
  try {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.length > 12_000) return null;
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    if (isIpOrPrivateHostname(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

function isAllowedDirectMediaHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (isIpOrPrivateHostname(h)) return false;
  if (registeredMediaHosts.has(h)) return true;
  if (/^(?:mlbd-hls|fsl-cdn)\.[a-z0-9-]+\.workers\.dev$/i.test(h)) return true;
  if (/\.edge-[a-z0-9-]+\.workers\.dev$/i.test(h)) return true;
  return STATIC_ALLOWED_MEDIA_HOST_SUFFIXES.some(
    (suffix) => h === suffix || h.endsWith(`.${suffix}`)
  );
}

function stripSensitiveUrlParams(u: URL): string {
  u.searchParams.delete('api_key');
  u.searchParams.delete('apikey');
  u.searchParams.delete('x-api-key');
  return u.toString();
}

function makeMediaKey(urlStr: string): string {
  const cached = urlToStatelessToken.get(urlStr);
  if (cached) return cached;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MEDIA_AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(urlStr, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const token = `v1_${Buffer.concat([iv, tag, encrypted]).toString('base64url')}`;
  urlToStatelessToken.set(urlStr, token);
  if (urlToStatelessToken.size > MEDIA_REGISTRY_MAX) {
    const oldest = urlToStatelessToken.keys().next().value;
    if (oldest !== undefined) urlToStatelessToken.delete(oldest);
  }
  return token;
}

function decodeStatelessMediaKey(key: string): string | null {
  if (!key.startsWith('v1_') || key.length < 44 || key.length > 1000) return null;
  try {
    const raw = Buffer.from(key.slice(3), 'base64url');
    if (raw.length <= 28) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', MEDIA_AES_KEY, iv);
    decipher.setAuthTag(tag);
    const decoded = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = isSafePublicHttpsUrl(decoded);
    return parsed ? stripSensitiveUrlParams(parsed) : null;
  } catch {
    return null;
  }
}

function registerMediaUrl(rawUrl: string): string | null {
  const parsed = isSafePublicHttpsUrl(rawUrl);
  if (!parsed) return null;
  const clean = stripSensitiveUrlParams(parsed);
  if (clean.length > 700) {
    // Fallback to short HMAC key if URL is unusually long (> 700 bytes)
    const shortKey = crypto
      .createHmac('sha256', MEDIA_AES_KEY)
      .update(clean)
      .digest('base64url')
      .slice(0, 28);
    const now = Date.now();
    registeredMediaUrls.set(shortKey, { url: clean, expiresAt: now + MEDIA_REGISTRY_TTL_MS });
    registeredMediaHosts.add(parsed.hostname.toLowerCase());
    return shortKey;
  }
  const key = makeMediaKey(clean);
  const now = Date.now();
  registeredMediaUrls.set(key, { url: clean, expiresAt: now + MEDIA_REGISTRY_TTL_MS });
  registeredMediaHosts.add(parsed.hostname.toLowerCase());

  if (registeredMediaUrls.size > MEDIA_REGISTRY_MAX) {
    for (const [k, v] of registeredMediaUrls) {
      if (v.expiresAt < now) registeredMediaUrls.delete(k);
    }
    while (registeredMediaUrls.size > MEDIA_REGISTRY_MAX) {
      const oldest = registeredMediaUrls.keys().next().value;
      if (oldest === undefined) break;
      registeredMediaUrls.delete(oldest);
    }
  }
  return key;
}

function lookupRegisteredMediaUrl(key: string): string | null {
  if (!/^[A-Za-z0-9_-]{16,1000}$/.test(key)) return null;
  const entry = registeredMediaUrls.get(key);
  if (entry) {
    if (entry.expiresAt >= Date.now()) return entry.url;
    registeredMediaUrls.delete(key);
  }
  const stateless = decodeStatelessMediaKey(key);
  if (stateless) {
    registeredMediaUrls.set(key, { url: stateless, expiresAt: Date.now() + MEDIA_REGISTRY_TTL_MS });
    try {
      registeredMediaHosts.add(new URL(stateless).hostname.toLowerCase());
    } catch {
      // ignore
    }
    return stateless;
  }
  return null;
}

function decodeBase64UrlTokenPayload(token: string): string | null {
  const trimmed = String(token || '').trim();
  if (!trimmed || trimmed.length > 12_000) return null;
  if (!/^[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]{12,})?$/.test(trimmed)) return null;
  const payload = trimmed.split('.')[0];
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const decoded = Buffer.from(b64 + pad, 'base64').toString('utf8').trim();
    const parsed = isSafePublicHttpsUrl(decoded);
    return parsed ? stripSensitiveUrlParams(parsed) : null;
  } catch {
    return null;
  }
}

function resolveDirectMediaFromToken(token: string): string | null {
  const decoded = decodeBase64UrlTokenPayload(token);
  if (!decoded) return null;
  const parsed = isSafePublicHttpsUrl(decoded);
  if (!parsed) return null;
  // Exact match registered from a verified moviestreambd.fun API response/playlist
  const key = makeMediaKey(decoded);
  if (lookupRegisteredMediaUrl(key)) return decoded;
  // Fallback after server restart: require signed token (payload.sig) + strict CDN allowlist
  if (token.includes('.') && isAllowedDirectMediaHost(parsed.hostname)) {
    return decoded;
  }
  return null;
}

function registerMediaFromUpstreamUrl(raw: unknown) {
  if (typeof raw !== 'string') return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  try {
    const full = trimmed.startsWith('http') ? new URL(trimmed) : new URL(trimmed, UPSTREAM_ORIGIN);
    if (
      full.origin === UPSTREAM_ORIGIN &&
      (full.pathname === '/api/mlbd-stream.mp4' || full.pathname === '/api/mlbd-hls.m3u8')
    ) {
      const t = full.searchParams.get('t');
      if (t) {
        const decoded = decodeBase64UrlTokenPayload(t);
        if (decoded) registerMediaUrl(decoded);
      }
    }
  } catch {
    // ignore malformed URLs from upstream metadata
  }
}

function registerMediaFromUpstreamPayload(payload: unknown) {
  if (!payload || typeof payload !== 'object') return;
  const root = payload as Record<string, unknown>;
  const inspectSourceList = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      registerMediaFromUpstreamUrl(obj.url);
      registerMediaFromUpstreamUrl(obj.streamUrl);
      registerMediaFromUpstreamUrl(obj.directUrl);
    }
  };
  inspectSourceList(root.sources);
  inspectSourceList(root.downloads);
  inspectSourceList(root.downloadButtons);
  if (root.stream && typeof root.stream === 'object') {
    const st = root.stream as Record<string, unknown>;
    inspectSourceList(st.sources);
    inspectSourceList(st.downloads);
    inspectSourceList(st.downloadButtons);
  }
  const detailObj = (root.detail && typeof root.detail === 'object'
    ? root.detail
    : root) as Record<string, unknown>;
  if (Array.isArray(detailObj.episodes)) {
    for (const ep of detailObj.episodes) {
      if (!ep || typeof ep !== 'object') continue;
      const epObj = ep as Record<string, unknown>;
      inspectSourceList(epObj.sources);
      inspectSourceList(epObj.downloads);
      inspectSourceList(epObj.downloadButtons);
    }
  }
}

async function fetchDirectMediaWithSafeRedirects(
  startUrl: string,
  opts: { method: 'GET' | 'HEAD'; headers: Record<string, string>; signal: AbortSignal },
  maxHops = 6
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let current = startUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    const parsed = isSafePublicHttpsUrl(current);
    if (!parsed) throw new Error('Unsafe redirect URL');
    const resp = await fetch(parsed.toString(), {
      method: opts.method,
      headers: opts.headers,
      redirect: 'manual',
      signal: opts.signal,
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc || hop === maxHops) return { response: resp, finalUrl: parsed.toString() };
      const nextParsed = isSafePublicHttpsUrl(new URL(loc, parsed).toString());
      if (
        !nextParsed ||
        (nextParsed.hostname !== parsed.hostname && !isAllowedDirectMediaHost(nextParsed.hostname))
      ) {
        throw new Error('Blocked cross-host redirect');
      }
      current = nextParsed.toString();
      continue;
    }
    return { response: resp, finalUrl: parsed.toString() };
  }
  throw new Error('Too many redirects');
}

function buildCappedRangeHeader(rawRange: string | undefined, method: string, wantDownload: boolean): string {
  if (method === 'HEAD') return '';
  if (wantDownload) return sanitizeRangeHeader(rawRange);

  const safe = sanitizeRangeHeader(rawRange);
  if (!safe) {
    // Open playback request without Range header: serve initial 8 MB partial slice so large MP4s never hit 32 MB cutoff
    return `bytes=0-${MP4_OPEN_RANGE_CHUNK_BYTES - 1}`;
  }
  const m = safe.match(/^bytes=(\d+)-(\d*)$/i);
  if (!m) return safe;
  const start = Number(m[1]);
  if (!Number.isFinite(start) || start < 0) return '';
  if (!m[2]) {
    // Open-ended `bytes=N-`: cap to 8 MB so HTML5 <video> streams 206 chunks cleanly
    return `bytes=${start}-${start + MP4_OPEN_RANGE_CHUNK_BYTES - 1}`;
  }
  const end = Number(m[2]);
  if (!Number.isFinite(end) || end < start) return safe;
  if (end - start + 1 > MEDIA_HARD_RANGE_CAP_BYTES) {
    return `bytes=${start}-${start + MEDIA_HARD_RANGE_CAP_BYTES - 1}`;
  }
  return `bytes=${start}-${end}`;
}

function rewritePlaylistUri(rawUri: string, baseUrl: string, kind: 'playlist' | 'segment' | 'auto'): string {
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return trimmed;
  let absUrl: string;
  try {
    absUrl = new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
  // Unwrap moviestreambd.fun proxy wrapper if present inside fallback playlist
  try {
    const parsedAbs = new URL(absUrl);
    if (
      parsedAbs.origin === UPSTREAM_ORIGIN &&
      (parsedAbs.pathname === '/api/mlbd-stream.mp4' || parsedAbs.pathname === '/api/mlbd-hls.m3u8')
    ) {
      const innerT = parsedAbs.searchParams.get('t');
      if (innerT) {
        const decoded = decodeBase64UrlTokenPayload(innerT);
        if (decoded) absUrl = decoded;
      }
    }
  } catch {
    // keep absUrl
  }

  const key = registerMediaUrl(absUrl);
  if (!key) return trimmed;

  const low = absUrl.toLowerCase();
  const isSubtitleAsset = low.includes('/vsub/') || low.includes('/vseg/') || low.includes('.vtt');
  const isPlaylistAsset =
    kind === 'playlist' ||
    isSubtitleAsset ||
    low.includes('.m3u8') ||
    low.includes('/hly/') ||
    low.includes('/m/');

  if (kind === 'segment' && !isSubtitleAsset) {
    return `/api/mlbd-stream.mp4?k=${encodeURIComponent(key)}`;
  }
  if (isPlaylistAsset) {
    return isSubtitleAsset
      ? `/api/mlbd-hls.m3u8?k=${encodeURIComponent(key)}&sub=1`
      : `/api/mlbd-hls.m3u8?k=${encodeURIComponent(key)}`;
  }
  return `/api/mlbd-stream.mp4?k=${encodeURIComponent(key)}`;
}

function rewriteHlsPlaylist(text: string, baseUrl: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let prevWasStreamInf = false;
  let prevWasInf = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith('#')) {
      prevWasStreamInf = trimmed.startsWith('#EXT-X-STREAM-INF:');
      prevWasInf = trimmed.startsWith('#EXTINF:');
      if (trimmed.includes('URI="')) {
        const isMap = trimmed.startsWith('#EXT-X-MAP:');
        const isKey = trimmed.startsWith('#EXT-X-KEY:');
        const isMedia = trimmed.startsWith('#EXT-X-MEDIA:');
        const rewrittenTag = line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
          const kind = isMap || isKey ? 'segment' : isMedia ? 'playlist' : 'auto';
          return `URI="${rewritePlaylistUri(uri, baseUrl, kind)}"`;
        });
        out.push(rewrittenTag);
      } else {
        out.push(line);
      }
      continue;
    }

    const kind = prevWasStreamInf ? 'playlist' : prevWasInf ? 'segment' : 'auto';
    prevWasStreamInf = false;
    prevWasInf = false;
    out.push(rewritePlaylistUri(trimmed, baseUrl, kind));
  }

  return out.join('\n');
}

let upstreamConsecutiveFailures = 0;

async function fetchUpstreamJsonRaw(
  apiPath: string,
  params?: URLSearchParams,
  timeoutMs = UPSTREAM_TIMEOUT_MS
): Promise<any | null> {
  if (Date.now() < upstreamUnhealthyUntil) return null;
  if (!isSafeRelativeApiPath(apiPath)) return null;

  const qs = params && [...params.keys()].length > 0 ? `?${params.toString()}` : '';
  const cacheKey = `${apiPath}${qs}`;
  const existing = inflightUpstream.get(cacheKey);
  if (existing) return existing;

  const targetUrl = new URL(cacheKey, UPSTREAM_ORIGIN);
  if (targetUrl.origin !== UPSTREAM_ORIGIN) return null;

  const run = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(targetUrl.toString(), {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/plain, */*',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: `${UPSTREAM_ORIGIN}/`,
            Origin: UPSTREAM_ORIGIN,
          },
          signal: controller.signal,
        });
        if (!resp.ok) {
          if (resp.status >= 500 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          if (resp.status === 403 || resp.status === 429) {
            upstreamConsecutiveFailures++;
            if (upstreamConsecutiveFailures >= 3) {
              upstreamUnhealthyUntil = Date.now() + UPSTREAM_COOLDOWN_MS;
            }
          }
          return null;
        }
        const text = (await resp.text()).trim();
        if (!text || text.startsWith('<')) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          return null;
        }
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && parsed.ok === false) return null;
        upstreamConsecutiveFailures = 0;
        return parsed;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        upstreamConsecutiveFailures++;
        if (upstreamConsecutiveFailures >= 4) {
          upstreamUnhealthyUntil = Date.now() + UPSTREAM_COOLDOWN_MS;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  })().finally(() => {
    inflightUpstream.delete(cacheKey);
  });

  inflightUpstream.set(cacheKey, run);
  return run;
}

async function tryUpstreamJson(
  apiPath: string,
  params?: URLSearchParams,
  opts?: { freshMs?: number; staleMs?: number; timeoutMs?: number; bypassCache?: boolean }
): Promise<any | null> {
  const freshMs = opts?.freshMs ?? 60_000;
  const staleMs = opts?.staleMs ?? 10 * 60_000;
  const timeoutMs = opts?.timeoutMs ?? UPSTREAM_BROWSE_TIMEOUT_MS;
  const qs = params && [...params.keys()].length > 0 ? `?${params.toString()}` : '';
  const cacheKey = `${apiPath}${qs}`;
  const now = Date.now();

  if (!opts?.bypassCache && freshMs > 0) {
    const hit = upstreamCache.get(cacheKey);
    if (hit) {
      if (hit.freshUntil > now) {
        return hit.data;
      }
      if (hit.staleUntil > now) {
        // Stale-while-revalidate: serve instantly and refresh silently in background
        void fetchUpstreamJsonRaw(apiPath, params, Math.max(timeoutMs, UPSTREAM_TIMEOUT_MS)).then((fresh) => {
          if (fresh) {
            upstreamCache.set(cacheKey, {
              data: fresh,
              freshUntil: Date.now() + freshMs,
              staleUntil: Date.now() + staleMs,
            });
            pruneCache();
          }
        });
        return hit.data;
      }
    }
  }

  const fresh = await fetchUpstreamJsonRaw(apiPath, params, timeoutMs);
  if (fresh && freshMs > 0) {
    upstreamCache.set(cacheKey, {
      data: fresh,
      freshUntil: Date.now() + freshMs,
      staleUntil: Date.now() + staleMs,
    });
    pruneCache();
  }
  return fresh;
}

/**
 * Streams a media or attachment response strictly from the fixed UPSTREAM_ORIGIN allowlist.
 * Forwards validated Range headers so browser direct downloads, 4 MB resumable fallback,
 * offline IndexedDB saving, and Full Drama ZIP work identically to moviestreambd.fun.
 */
function parseUpstreamByteSpan(headers: Headers): {
  startByte: number;
  endByte: number | null;
  expectedBytes: number;
  supportsResume: boolean;
} {
  const cr = headers.get('content-range') || '';
  const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
  if (m) {
    const startByte = Number(m[1]);
    const endByte = Number(m[2]);
    if (Number.isFinite(startByte) && Number.isFinite(endByte) && endByte >= startByte) {
      return {
        startByte,
        endByte,
        expectedBytes: endByte - startByte + 1,
        supportsResume: true,
      };
    }
  }
  const cl = Number(headers.get('content-length') || 0);
  const ar = (headers.get('accept-ranges') || '').toLowerCase();
  return {
    startByte: 0,
    endByte: cl > 0 ? cl - 1 : null,
    expectedBytes: Number.isFinite(cl) && cl > 0 ? cl : 0,
    supportsResume: ar !== 'none',
  };
}

async function pumpUpstreamWithAutoResume(opts: {
  initialResp: globalThis.Response;
  res: Response;
  isClientClosed: () => boolean;
  refetchRange: (rangeHeader: string, signal: AbortSignal) => Promise<globalThis.Response>;
  onControllerChange: (ctrl: AbortController) => void;
  maxRetries?: number;
  stallTimeoutMs?: number;
}): Promise<void> {
  const maxRetries = opts.maxRetries ?? 6;
  const stallTimeoutMs = opts.stallTimeoutMs ?? 35_000;
  const { startByte, endByte, expectedBytes, supportsResume } = parseUpstreamByteSpan(
    opts.initialResp.headers
  );

  let currentResp: globalThis.Response = opts.initialResp;
  let sentBytes = 0;
  let retries = 0;
  let canRetry = supportsResume || currentResp.status === 206;

  while (true) {
    if (opts.isClientClosed() || opts.res.destroyed || opts.res.writableEnded) {
      if (currentResp.body) void currentResp.body.cancel().catch(() => {});
      return;
    }

    const body = currentResp.body;
    if (!body) {
      if (expectedBytes > 0 && sentBytes < expectedBytes) {
        throw new Error('Upstream response missing body');
      }
      if (!opts.res.writableEnded) opts.res.end();
      return;
    }

    const reader = body.getReader();
    let streamError: unknown = null;
    let lastProgressAt = Date.now();
    let stalled = false;
    const stallCheckInterval = setInterval(() => {
      if (Date.now() - lastProgressAt >= stallTimeoutMs) {
        stalled = true;
        clearInterval(stallCheckInterval);
        void reader.cancel().catch(() => {});
      }
    }, Math.min(5_000, Math.max(1_000, Math.floor(stallTimeoutMs / 4))));

    try {
      while (true) {
        if (opts.isClientClosed() || opts.res.destroyed || opts.res.writableEnded) {
          void reader.cancel().catch(() => {});
          return;
        }
        const { done, value } = await reader.read();
        lastProgressAt = Date.now();
        if (stalled) {
          throw new Error('Upstream stream stalled');
        }
        if (done) break;
        if (value && value.byteLength > 0 && !opts.res.destroyed && !opts.res.writableEnded) {
          let chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          // Guard against accidental overshoot beyond declared Content-Length
          if (expectedBytes > 0 && sentBytes + chunk.byteLength > expectedBytes) {
            const allowed = expectedBytes - sentBytes;
            if (allowed <= 0) break;
            chunk = chunk.subarray(0, allowed);
          }
          const ok = opts.res.write(chunk);
          sentBytes += chunk.byteLength;
          if (!ok && !opts.res.destroyed && !opts.res.writableEnded) {
            await new Promise<void>((resolve) => {
              const doneDrain = () => {
                opts.res.off('drain', doneDrain);
                opts.res.off('close', doneDrain);
                opts.res.off('error', doneDrain);
                resolve();
              };
              opts.res.once('drain', doneDrain);
              opts.res.once('close', doneDrain);
              opts.res.once('error', doneDrain);
            });
            lastProgressAt = Date.now();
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
      clearInterval(stallCheckInterval);
    }

    if (opts.isClientClosed() || opts.res.destroyed || opts.res.writableEnded) return;

    const complete = expectedBytes > 0 ? sentBytes >= expectedBytes : !streamError;
    if (complete) {
      if (!opts.res.writableEnded) opts.res.end();
      return;
    }

    // Stream ended early or dropped — attempt seamless Range resume from exact next byte
    if (!canRetry || retries >= maxRetries || sentBytes <= 0) {
      if (!opts.res.writableEnded && !opts.res.destroyed) {
        opts.res.destroy(new Error('Upstream download stream truncated before completion'));
      }
      return;
    }

    retries += 1;
    await new Promise((r) => setTimeout(r, Math.min(8000, 600 * retries)));
    if (opts.isClientClosed() || opts.res.destroyed || opts.res.writableEnded) return;

    const resumeStart = startByte + sentBytes;
    const resumeRange =
      endByte !== null && endByte >= resumeStart
        ? `bytes=${resumeStart}-${endByte}`
        : `bytes=${resumeStart}-`;

    const retryCtrl = new AbortController();
    opts.onControllerChange(retryCtrl);
    const connectTimer = setTimeout(() => retryCtrl.abort(), 16_000);
    try {
      const nextResp = await opts.refetchRange(resumeRange, retryCtrl.signal);
      clearTimeout(connectTimer);
      if (nextResp.status !== 206 || !nextResp.body) {
        // Never append a 200 full body onto a partial download
        if (nextResp.body) void nextResp.body.cancel().catch(() => {});
        if (nextResp.status >= 400 && nextResp.status < 500 && nextResp.status !== 408 && nextResp.status !== 429) {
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
      clearTimeout(connectTimer);
    }
  }
}

async function proxyUpstreamMedia(
  req: Request,
  res: Response,
  fixedPath: string,
  opts?: { forceAttachment?: boolean; fallbackSampleUrl?: string; cacheHeader?: string; isPlaylist?: boolean }
) {
  if (!isSafeRelativeApiPath(fixedPath)) {
    res.status(400).json({ ok: false, error: 'Invalid path' });
    return;
  }

  const rawQueryIdx = req.originalUrl.indexOf('?');
  const rawSearch = rawQueryIdx >= 0 ? req.originalUrl.slice(rawQueryIdx) : '';
  const safeParams = new URLSearchParams(rawSearch);
  // Never pass through sensitive query key names
  safeParams.delete('api_key');
  safeParams.delete('apikey');
  safeParams.delete('x-api-key');

  const filenameParam = sanitizeDownloadFilename(safeParams.get('filename') || '');
  const wantDownload =
    opts?.forceAttachment || safeParams.get('download') === '1' || safeParams.get('dl') === '1';

  if (wantDownload) {
    req.setTimeout(0);
    res.setTimeout(0);
    res.socket?.setKeepAlive?.(true, 30_000);
    res.socket?.setNoDelay?.(true);
  }

  const qs = [...safeParams.keys()].length > 0 ? `?${safeParams.toString()}` : '';
  const targetUrl = new URL(`${fixedPath}${qs}`, UPSTREAM_ORIGIN);
  if (targetUrl.origin !== UPSTREAM_ORIGIN) {
    res.status(400).json({ ok: false, error: 'Disallowed target origin' });
    return;
  }

  let clientClosed = false;
  let controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), 16_000);
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  });

  const baseReqHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `${UPSTREAM_ORIGIN}/`,
    Origin: UPSTREAM_ORIGIN,
    Accept: '*/*',
  };
  const reqHeaders: Record<string, string> = { ...baseReqHeaders };
  const safeRange = sanitizeRangeHeader(req.headers.range);
  if (safeRange) reqHeaders.Range = safeRange;

  try {
    const upstreamResp = await fetch(targetUrl.toString(), {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: reqHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(connectTimer);

    const contentType = upstreamResp.headers.get('content-type') || '';
    const looksLikeHtmlError =
      !opts?.isPlaylist && contentType.toLowerCase().includes('text/html');

    if (!upstreamResp.ok || looksLikeHtmlError) {
      if (upstreamResp.status === 416) {
        res.status(416).end();
        return;
      }
      if (opts?.fallbackSampleUrl && req.method !== 'HEAD') {
        return await streamFallbackSample(req, res, opts.fallbackSampleUrl, filenameParam, wantDownload);
      }
      res.status(upstreamResp.ok ? 502 : upstreamResp.status).json({
        ok: false,
        error: 'Download server temporarily unavailable. Please try another server or quality.',
      });
      return;
    }

    res.status(upstreamResp.status);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
    );
    if (contentType) res.setHeader('Content-Type', contentType);
    const contentLength = upstreamResp.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstreamResp.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const acceptRanges = upstreamResp.headers.get('accept-ranges');
    res.setHeader('Accept-Ranges', acceptRanges || 'bytes');
    if (opts?.cacheHeader && !wantDownload) {
      res.setHeader('Cache-Control', opts.cacheHeader);
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }

    if (wantDownload) {
      const upstreamDisp = upstreamResp.headers.get('content-disposition');
      if (upstreamDisp && upstreamDisp.toLowerCase().includes('attachment') && !safeParams.get('filename')) {
        res.setHeader('Content-Disposition', upstreamDisp);
      } else {
        res.setHeader('Content-Disposition', `attachment; filename="${filenameParam}"`);
      }
    }

    if (req.method === 'HEAD' || !upstreamResp.body) {
      res.end();
      return;
    }

    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    await pumpUpstreamWithAutoResume({
      initialResp: upstreamResp,
      res,
      isClientClosed: () => clientClosed,
      onControllerChange: (nextCtrl) => {
        controller = nextCtrl;
      },
      refetchRange: (rangeHeader, signal) =>
        fetch(targetUrl.toString(), {
          method: 'GET',
          headers: { ...baseReqHeaders, Range: rangeHeader },
          redirect: 'follow',
          signal,
        }),
    });
  } catch {
    clearTimeout(connectTimer);
    if (opts?.fallbackSampleUrl && !res.headersSent) {
      await streamFallbackSample(req, res, opts.fallbackSampleUrl, filenameParam, wantDownload);
      return;
    }
    if (!res.headersSent) {
      res.status(504).json({ ok: false, error: 'Upstream media timed out.' });
    } else if (!res.writableEnded && !res.destroyed) {
      res.destroy(new Error('Upstream proxy stream error'));
    }
  }
}

async function streamFallbackSample(
  req: Request,
  res: Response,
  sampleUrl: string,
  filename: string,
  wantDownload: boolean
) {
  const safeRange = sanitizeRangeHeader(req.headers.range);
  const headers: Record<string, string> = {};
  if (safeRange) headers.Range = safeRange;
  try {
    const resp = await fetch(sampleUrl, { headers });
    if (!resp.ok || !resp.body) {
      res.status(502).json({ ok: false, error: 'Fallback stream unavailable.' });
      return;
    }
    res.status(resp.status);
    res.setHeader('Content-Type', resp.headers.get('content-type') || 'video/mp4');
    const len = resp.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    const cr = resp.headers.get('content-range');
    if (cr) res.setHeader('Content-Range', cr);
    res.setHeader('Accept-Ranges', 'bytes');
    if (wantDownload) {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    const reader = resp.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !res.destroyed) {
        const ok = res.write(Buffer.from(value));
        if (!ok) await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    if (!res.writableEnded) res.end();
  } catch {
    if (!res.headersSent) res.status(502).json({ ok: false, error: 'Download stream error.' });
  }
}

function cleanStr(val: unknown, maxLen = 120): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function cleanInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'string' ? parseInt(val, 10) : typeof val === 'number' ? Math.floor(val) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(createMovieLinkBdRouter());

  // 1-tap live Bangla subtitle translation proxy with in-memory cache
  const bnSubCache = new Map<string, string>();
  app.post('/api/subtitle/translate-bn', async (req, res) => {
    try {
      const rawTexts = Array.isArray(req.body?.texts) ? req.body.texts : [];
      if (rawTexts.length === 0) {
        res.json({ ok: true, translations: [] });
        return;
      }
      const cleaned: string[] = rawTexts
        .slice(0, 25)
        .map((t: unknown) => String(t ?? '').trim().slice(0, 300));
      let totalChars = 0;
      for (const line of cleaned) {
        totalChars += line.length;
        if (totalChars > 3500) {
          res.status(400).json({ ok: false, error: 'Payload too large' });
          return;
        }
      }

      const translations = await Promise.all(
        cleaned.map(async (text) => {
          if (!text) return '';
          // Already Bengali script
          if (/[\u0980-\u09FF]/.test(text)) return text;
          const cached = bnSubCache.get(text);
          if (cached) return cached;
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 5000);
            try {
              const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=bn&dt=t&q=${encodeURIComponent(text)}`;
              const upstream = await fetch(url, {
                signal: ctrl.signal,
                headers: { 'User-Agent': 'Mozilla/5.0' },
              });
              if (!upstream.ok) return text;
              const data = (await upstream.json()) as unknown;
              if (Array.isArray(data) && Array.isArray(data[0])) {
                const joined = data[0]
                  .map((seg) => (Array.isArray(seg) ? String(seg[0] ?? '') : ''))
                  .join('')
                  .trim();
                if (joined) {
                  if (bnSubCache.size > 2000) {
                    const firstKey = bnSubCache.keys().next().value;
                    if (firstKey) bnSubCache.delete(firstKey);
                  }
                  bnSubCache.set(text, joined);
                  return joined;
                }
              }
            } finally {
              clearTimeout(timer);
            }
          } catch {
            // graceful fallback to original line
          }
          return text;
        })
      );

      res.json({ ok: true, translations });
    } catch {
      res.status(500).json({ ok: false, error: 'Translation failed' });
    }
  });

  const storedRequests: Array<{
    id: string;
    title: string;
    type: string;
    language: string;
    notes: string;
    createdAt: number;
  }> = [];

  const assembledHomeCache = new Map<string, { payload: any; freshUntil: number; staleUntil: number }>();
  const assembledHomeInflight = new Map<string, Promise<any>>();

  interface TrendingHitBucket {
    item: NormalizedMedia;
    events: Array<{ ts: number; weight: number }>;
    lastHitMs: number;
  }
  const realtimeTrendingHits = new Map<string, TrendingHitBucket>();
  const realtimeHitThrottle = new Map<string, number>();
  const sseTrendingClients = new Set<{ res: Response; lang: string; safe: boolean }>();
  let sseBroadcastTimer: NodeJS.Timeout | null = null;
  let sseUpstreamPollTimer: NodeJS.Timeout | null = null;

  function trendingBucketKey(item: Pick<NormalizedMedia, 'path' | 'subjectId' | 'id' | 'title'>): string {
    return (
      canonicalVideoKey(item.title) ||
      String(item.subjectId || item.id || item.path || '').trim().toLowerCase()
    );
  }

  function findKnownMediaByHint(
    itemPath = '',
    title = '',
    subjectId = ''
  ): NormalizedMedia | null {
    const cleanPath = cleanStr(itemPath, 200);
    const cleanId = cleanStr(subjectId, 60);
    const cleanTitle = cleanStr(title, 200);
    if (cleanPath) {
      const mbHit = movieboxByPath.get(cleanPath);
      if (mbHit) return mbHit;
      const archHit = ARCHIVE_BY_PATH.get(cleanPath);
      if (archHit) return archHit;
    }
    if (cleanId) {
      for (const m of movieboxByPath.values()) {
        if (m.subjectId === cleanId || m.id === cleanId) return m;
      }
      const archById = ARCHIVE_ITEMS.find((i) => i.subjectId === cleanId || i.id === cleanId);
      if (archById) return archById;
    }
    if (cleanTitle) {
      const low = cleanTitle.toLowerCase();
      for (const m of movieboxByPath.values()) {
        if (m.title.toLowerCase() === low) return m;
      }
      const archByTitle = ARCHIVE_ITEMS.find((i) => i.title.toLowerCase() === low);
      if (archByTitle) return archByTitle;
    }
    return null;
  }

  function computeTrendingVelocityScore(bucket: TrendingHitBucket, now = Date.now()): number {
    const windowMs = 6 * 60 * 60_000;
    const halfLifeMs = 45 * 60_000;
    let total = 0;
    let writeIdx = 0;
    for (let i = 0; i < bucket.events.length; i++) {
      const ev = bucket.events[i];
      const age = now - ev.ts;
      if (age >= 0 && age <= windowMs) {
        bucket.events[writeIdx++] = ev;
        total += ev.weight * Math.exp(-age / halfLifeMs);
      }
    }
    bucket.events.length = writeIdx;
    return total;
  }

  const lastTop10RankByKey = new Map<string, number>();

  async function buildRealtimeTop10(
    lang = 'en',
    safe = false,
    forceLive = false
  ): Promise<{ items: Array<NormalizedMedia & { trendRank?: number; trendDelta?: number }>; updatedAtMs: number; isRealtime: boolean; source: 'live' | 'fallback' }> {
    const now = Date.now();
    const freshMs = forceLive ? 0 : 10_000;
    const [rk, tr] = await Promise.all([
      mbFetchCached('/wefeed-h5api-bff/ranking-list/content?id=872031290915189720&page=1&perPage=25', {
        lang,
        freshMs,
        staleMs: 60_000,
        timeoutMs: 7000,
        bypassCache: forceLive,
      }).catch(() => null),
      mbFetchCached('/wefeed-h5api-bff/subject/trending?page=1&perPage=25', {
        lang,
        freshMs,
        staleMs: 60_000,
        timeoutMs: 7000,
        bypassCache: forceLive,
      }).catch(() => null),
    ]);

    const chartItems = (Array.isArray(rk?.subjectList) ? rk.subjectList : [])
      .map((s: any) => normalizeMovieBoxSubject(s))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult));

    const upstreamTrending = (Array.isArray(tr?.subjectList) ? tr.subjectList : [])
      .map((s: any) => normalizeMovieBoxSubject(s))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult));

    const hasLiveUpstream = chartItems.length > 0 || upstreamTrending.length > 0;
    const candidateMap = new Map<string, { item: NormalizedMedia; score: number }>();
    const addCandidate = (item: NormalizedMedia, baseScore: number) => {
      if (!item || (safe && item.isAdult)) return;
      const key = trendingBucketKey(item);
      if (!key) return;
      const prev = candidateMap.get(key);
      if (prev) {
        prev.score = Math.max(prev.score, baseScore) + Math.min(baseScore, prev.score) * 0.25;
        if (!prev.item.poster && item.poster) prev.item = item;
      } else {
        candidateMap.set(key, { item, score: baseScore });
      }
    };

    chartItems.forEach((item: NormalizedMedia, idx: number) => {
      addCandidate(item, Math.max(20, (28 - idx) * 3.4));
    });
    upstreamTrending.forEach((item: NormalizedMedia, idx: number) => {
      addCandidate(item, Math.max(10, (25 - idx) * 1.8));
    });

    // Apply real-time user view/play velocity hits on top of the live chart
    for (const [bKey, bucket] of realtimeTrendingHits.entries()) {
      const velocity = computeTrendingVelocityScore(bucket, now);
      if (velocity <= 0) {
        realtimeTrendingHits.delete(bKey);
        continue;
      }
      if (safe && bucket.item.isAdult) continue;
      const existing = candidateMap.get(bKey);
      const boost = velocity * 28;
      if (existing) {
        existing.score += boost;
      } else {
        candidateMap.set(bKey, { item: bucket.item, score: 35 + boost });
      }
    }

    // Only fall back to archive when upstream returned literally zero live chart entries
    if (!hasLiveUpstream && candidateMap.size === 0) {
      const archiveFallback = [...filterBySafe(ARCHIVE_ITEMS, safe)]
        .sort((a, b) => b.views - a.views)
        .slice(0, 15);
      archiveFallback.forEach((item, idx) => {
        addCandidate(item, Math.max(1, (15 - idx) * 0.8));
      });
    }

    const sortedRaw = deprioritizeNollywood(
      [...candidateMap.values()]
        .sort((a, b) => b.score - a.score || b.item.views - a.item.views)
        .map((entry) => entry.item)
    );

    const top10Base = dedupeMediaList(sortedRaw).slice(0, 10);
    const top10 = top10Base.map((item, idx) => {
      const rank = idx + 1;
      const key = `${safe ? 's' : 'a'}:${trendingBucketKey(item)}`;
      const prevRank = lastTop10RankByKey.get(key);
      const trendDelta = typeof prevRank === 'number' ? prevRank - rank : 0;
      lastTop10RankByKey.set(key, rank);
      return { ...item, trendRank: rank, trendDelta };
    });

    if (lastTop10RankByKey.size > 400) {
      const oldest = lastTop10RankByKey.keys().next().value;
      if (oldest !== undefined) lastTop10RankByKey.delete(oldest);
    }

    return {
      items: top10,
      updatedAtMs: now,
      isRealtime: hasLiveUpstream,
      source: hasLiveUpstream ? 'live' : 'fallback',
    };
  }

  async function broadcastRealtimeTop10(forceLive = false) {
    if (sseTrendingClients.size === 0) return;
    const grouped = new Map<string, Array<Response>>();
    for (const c of sseTrendingClients) {
      const gk = `${c.lang}:${c.safe ? '1' : '0'}`;
      const list = grouped.get(gk) || [];
      list.push(c.res);
      grouped.set(gk, list);
    }
    for (const [gk, clients] of grouped.entries()) {
      const [gLang, gSafe] = gk.split(':');
      try {
        const snap = await buildRealtimeTop10(gLang || 'en', gSafe === '1', forceLive);
        const frame = `event: top10\ndata: ${JSON.stringify({ ok: true, ...snap })}\n\n`;
        for (const clientRes of clients) {
          if (!clientRes.writableEnded) {
            clientRes.write(frame);
          }
        }
      } catch {
        // ignore transient broadcast errors
      }
    }
  }

  function scheduleRealtimeBroadcast() {
    if (sseTrendingClients.size === 0 || sseBroadcastTimer) return;
    sseBroadcastTimer = setTimeout(() => {
      sseBroadcastTimer = null;
      void broadcastRealtimeTop10(false);
    }, 200);
  }

  function ensureSseUpstreamPoller() {
    if (sseTrendingClients.size > 0 && !sseUpstreamPollTimer) {
      sseUpstreamPollTimer = setInterval(() => {
        if (sseTrendingClients.size === 0) {
          if (sseUpstreamPollTimer) {
            clearInterval(sseUpstreamPollTimer);
            sseUpstreamPollTimer = null;
          }
          return;
        }
        for (const c of sseTrendingClients) {
          if (!c.res.writableEnded) {
            c.res.write(': keepalive\n\n');
          }
        }
        void broadcastRealtimeTop10(true);
      }, 15_000);
    }
  }

  function recordRealtimeTrendingHit(
    item: NormalizedMedia | null | undefined,
    weight = 1,
    throttleIdentity = ''
  ) {
    if (!item || !item.title || !item.path) return;
    const key = trendingBucketKey(item);
    if (!key) return;
    const now = Date.now();
    if (throttleIdentity) {
      const tKey = `${throttleIdentity}:${key}:${weight >= 3 ? 'p' : 'v'}`;
      const last = realtimeHitThrottle.get(tKey) || 0;
      if (now - last < 12_000) return;
      realtimeHitThrottle.set(tKey, now);
      if (realtimeHitThrottle.size > 2000) {
        const oldest = realtimeHitThrottle.keys().next().value;
        if (oldest !== undefined) realtimeHitThrottle.delete(oldest);
      }
    }
    let bucket = realtimeTrendingHits.get(key);
    if (!bucket) {
      bucket = { item, events: [], lastHitMs: now };
      realtimeTrendingHits.set(key, bucket);
    } else if (!bucket.item.poster && item.poster) {
      bucket.item = item;
    }
    bucket.events.push({ ts: now, weight: Math.max(0.5, Math.min(8, weight)) });
    if (bucket.events.length > 200) {
      bucket.events.splice(0, bucket.events.length - 200);
    }
    bucket.lastHitMs = now;
    if (realtimeTrendingHits.size > 500) {
      const oldest = realtimeTrendingHits.keys().next().value;
      if (oldest !== undefined) realtimeTrendingHits.delete(oldest);
    }
    assembledHomeCache.clear();
    scheduleRealtimeBroadcast();
  }

  app.get('/api/movie-api/trending-top10', async (req: Request, res: Response) => {
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';
    const forceLive = req.query.live === '1' || req.query.retry === '1';
    const snap = await buildRealtimeTop10(lang, safe, forceLive);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      ok: true,
      items: snap.items,
      updatedAtMs: snap.updatedAtMs,
      isRealtime: snap.isRealtime,
      source: snap.source,
    });
  });

  app.get('/api/movie-api/trending-top10/stream', async (req: Request, res: Response) => {
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientEntry = { res, lang, safe };
    sseTrendingClients.add(clientEntry);
    ensureSseUpstreamPoller();

    try {
      const snap = await buildRealtimeTop10(lang, safe, false);
      if (!res.writableEnded) {
        res.write(`event: top10\ndata: ${JSON.stringify({ ok: true, ...snap })}\n\n`);
      }
    } catch {
      // keep SSE open for next cycle
    }

    req.on('close', () => {
      sseTrendingClients.delete(clientEntry);
      if (sseTrendingClients.size === 0 && sseUpstreamPollTimer) {
        clearInterval(sseUpstreamPollTimer);
        sseUpstreamPollTimer = null;
      }
    });
  });

  app.post('/api/movie-api/trending-top10/hit', async (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const kind = cleanStr(body.kind, 16) === 'play' ? 'play' : 'view';
    const weight = kind === 'play' ? 4 : 1.5;
    const itemPath = cleanStr(body.path, 200);
    const title = cleanStr(body.title, 200);
    const subjectId = cleanStr(body.subjectId, 60);
    const clientKey = cleanStr(req.ip || 'anon', 64);

    let resolved = findKnownMediaByHint(itemPath, title, subjectId);
    if (!resolved && body.item && typeof body.item === 'object') {
      const rawItem = body.item as Record<string, unknown>;
      const rawTitle = cleanStr(rawItem.title || title, 200);
      const rawPath = cleanStr(rawItem.path || itemPath, 200);
      if (rawTitle && rawPath) {
        const posterClean = cleanStr(rawItem.poster, 400).replace(/^http:\/\//i, 'https://');
        const mediaKind = cleanStr(rawItem.type, 24) || 'movie';
        resolved = {
          id: cleanStr(rawItem.id || rawItem.subjectId || rawPath, 80),
          subjectId: cleanStr(rawItem.subjectId || rawItem.id, 60),
          path: rawPath,
          title: rawTitle,
          type: mediaKind,
          mediaType: cleanStr(rawItem.mediaType || mediaKind, 24) || 'movie',
          typeBadge: cleanStr(rawItem.typeBadge, 32) || (mediaKind === 'series' ? 'Series' : 'Movie'),
          quality: cleanStr(rawItem.quality, 24) || 'HD',
          language: cleanStr(rawItem.language, 64),
          audioLanguage: cleanStr(rawItem.audioLanguage, 40),
          country: cleanStr(rawItem.country, 48) || 'International',
          year: cleanStr(rawItem.year, 12),
          releaseDate: cleanStr(rawItem.releaseDate, 24),
          uploadedAtMs: Date.now(),
          genre: cleanStr(rawItem.genre, 120),
          platform: cleanStr(rawItem.platform, 48),
          views: 50_000,
          rating: cleanStr(rawItem.rating, 12),
          status: mediaKind === 'series' ? 'Series' : 'Released',
          totalEpisodes: 0,
          storyline: '',
          description: '',
          poster: posterClean,
          rawPoster: posterClean,
          previewImage: posterClean,
          bannerImage: posterClean,
          isAnime: Boolean(rawItem.isAnime),
          isAdult: Boolean(rawItem.isAdult),
          isHindiDubbed: Boolean(rawItem.isHindiDubbed),
          isUpcoming: false,
          hasResource: true,
          paletteColors: PALETTES[hashStr(rawTitle) % PALETTES.length],
          categories: [],
          timeAgo: '',
          episodePill: '',
        };
      }
    }

    if (resolved) {
      recordRealtimeTrendingHit(resolved, weight, clientKey);
    }
    res.json({ ok: true });
  });

  async function buildHomePayload(lang: string, safe: boolean, forceLive: boolean): Promise<any> {
    const cacheKey = `${lang}:${safe ? '1' : '0'}`;
    const now = Date.now();
    if (!forceLive) {
      const hit = assembledHomeCache.get(cacheKey);
      if (hit) {
        if (hit.freshUntil > now) return hit.payload;
        if (hit.staleUntil > now) {
          void buildHomePayload(lang, safe, true).catch(() => {});
          return hit.payload;
        }
      }
      const existing = assembledHomeInflight.get(cacheKey);
      if (existing) return existing;
    }

    const task = (async () => {
      const [mbHome, mbTrending, mbUpcoming, mbBangla, mbHindiDub, mbIndia, mbLatestPage1, mbLatestPage2, directSports] =
        await Promise.all([
          mbFetchCached('/wefeed-h5api-bff/home?host=movie-box.co', {
            lang,
            freshMs: 120_000,
            staleMs: 25 * 60_000,
            timeoutMs: 9500,
            bypassCache: forceLive,
          }),
          buildRealtimeTop10(lang, safe, forceLive),
          mbFetchCached('/wefeed-h5api-bff/upcoming-subject-list?page=1&perPage=24', {
            lang,
            freshMs: 300_000,
            staleMs: 30 * 60_000,
            timeoutMs: 8000,
            bypassCache: forceLive,
          }),
          fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }, lang, forceLive),
          fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 1, classify: 'Hindi dub', sort: 'Latest' }, lang, forceLive),
          fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 1, country: 'India', sort: 'Latest' }, lang, forceLive),
          fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 1, sort: 'Latest' }, lang, forceLive),
          fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 2, sort: 'Latest' }, lang, forceLive),
          fetchDirectSportsMatches('').catch(() => []),
        ]);

      let builtPayload: any;
      if (mbHome && Array.isArray(mbHome.operatingList)) {
        const opList = mbHome.operatingList as any[];
        const rawBanners: NormalizedMedia[] = [];
        const reelsFromHome: any[] = [];

        for (const op of opList) {
          if (op?.type === 'BANNER' && Array.isArray(op?.banner?.items)) {
            for (const b of op.banner.items) {
              const sub = b?.subject || {
                subjectId: b?.subjectId,
                subjectType: b?.subjectType || 1,
                title: b?.title,
                detailPath: b?.detailPath || '',
                cover: b?.image,
              };
              const norm = normalizeMovieBoxSubject(sub, String(b?.image?.url || ''));
              if (norm) rawBanners.push(norm);
            }
          }
          if (Array.isArray(op?.subjects)) {
            for (const s of op.subjects) {
              if (s?.trailer?.videoAddress?.url && reelsFromHome.length < 12) {
                const tNorm = normalizeMovieBoxSubject(s);
                if (!tNorm || (safe && tNorm.isAdult)) continue;
                const tKey = registerMediaUrl(String(s.trailer.videoAddress.url));
                if (tKey) {
                  reelsFromHome.push({
                    id: `reel-${tNorm.subjectId}`,
                    subjectId: tNorm.subjectId,
                    path: tNorm.path,
                    title: `${tNorm.title} — Trailer`,
                    reelType: 'trailer',
                    playUrl: `/api/mlbd-stream.mp4?k=${encodeURIComponent(tKey)}`,
                    poster: String(s.trailer.cover?.url || tNorm.poster),
                    durationSec: Number(s.trailer.videoAddress.duration || 30),
                    year: tNorm.year,
                    rating: tNorm.rating || '8.0',
                    genre: tNorm.genre,
                    season: tNorm.type === 'series' ? 1 : 0,
                    episode: 1,
                    description: `Official Trailer · ${tNorm.genre}`,
                  });
                }
              }
            }
          }
        }

        const trendingRaw: NormalizedMedia[] = (Array.isArray(mbTrending?.items) ? mbTrending.items : []).filter(
          (x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult)
        );

        const appointmentSubjects = opList
          .filter((op) => op?.type === 'APPOINTMENT_LIST' && Array.isArray(op?.subjects))
          .flatMap((op) => op.subjects);

        const upcomingRaw = [
          ...(Array.isArray(mbUpcoming?.subjects) ? mbUpcoming.subjects : []),
          ...appointmentSubjects,
        ]
          .map((s: any) => normalizeMovieBoxSubject(s))
          .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult))
          .map((x) => ({ ...x, isUpcoming: true }));

        const banners = dedupeMediaList(
          deprioritizeNollywood(rawBanners.filter((x) => (!safe || !x.isAdult) && x.hasResource !== false))
        ).slice(0, 10);

        const usedHomeKeys = new Set<string>();
        markMediaKeys(banners, usedHomeKeys);

        const opFreshPool: NormalizedMedia[] = [];
        for (const op of opList) {
          if (!Array.isArray(op?.subjects) || op.subjects.length === 0) continue;
          if (op.type === 'APPOINTMENT_LIST') continue;
          const secTitle = decodeHtmlEntities(String(op.title || '')).trim();
          if (safe && secTitle && ADULT_SECTION_TITLE_RE.test(secTitle)) continue;
          if (isNollywoodSectionMeta(secTitle, [])) continue;
          for (const s of op.subjects) {
            const norm = normalizeMovieBoxSubject(s);
            if (norm && norm.hasResource !== false && !norm.isUpcoming && (!safe || !norm.isAdult)) {
              opFreshPool.push(norm);
            }
          }
        }
        const updatesPool = [
          ...mbLatestPage1.items,
          ...mbLatestPage2.items,
          ...mbBangla.items,
          ...mbHindiDub.items,
          ...mbIndia.items,
          ...opFreshPool,
        ].filter((x) => !safe || !x.isAdult);
        recordDiscoveredReleases(updatesPool, 'home_updates');
        const nollywoodOverflow: NormalizedMedia[] = [];
        const nonNollyUpdates = updatesPool.filter((x) => {
          if (isNollywoodMedia(x)) {
            nollywoodOverflow.push(x);
            return false;
          }
          return true;
        });
        const updatesCandidatePool =
          nonNollyUpdates.length >= 12 ? nonNollyUpdates : deprioritizeNollywood(updatesPool);
        const nowUpdatesMs = Date.now();
        const updates24h = rankUpdatesByRealRecency(
          dedupeMediaList(updatesCandidatePool, usedHomeKeys),
          nowUpdatesMs,
          24
        );
        markMediaKeys(updates24h, usedHomeKeys);

        const trending = dedupeMediaList(deprioritizeNollywood(trendingRaw)).slice(0, 10);
        markMediaKeys(trending, usedHomeKeys);

        const mergedSections: Array<Record<string, unknown>> = [];
        const deferredNollywoodSections: Array<Record<string, unknown>> = [];
        const addSection = (title: string, badge: string, categoryPath: string, candidates: NormalizedMedia[], limit = 24) => {
          const safeCandidates = candidates.filter((x) => !safe || !x.isAdult);
          if (isNollywoodSectionMeta(title, safeCandidates)) {
            const cleanNolly = dedupeMediaList(safeCandidates, usedHomeKeys).slice(0, limit);
            if (cleanNolly.length === 0) return;
            markMediaKeys(cleanNolly, usedHomeKeys);
            deferredNollywoodSections.push({ title, badge: badge || 'NOLLYWOOD', categoryPath, items: cleanNolly });
            return;
          }
          const nonNolly = safeCandidates.filter((x) => {
            if (isNollywoodMedia(x)) {
              nollywoodOverflow.push(x);
              return false;
            }
            return true;
          });
          const clean = dedupeMediaList(nonNolly, usedHomeKeys).slice(0, limit);
          if (clean.length === 0) return;
          markMediaKeys(clean, usedHomeKeys);
          mergedSections.push({ title, badge, categoryPath, items: clean });
        };

        addSection('Bangla Movies & Series', 'BANGLADESH', '/language/bangla', mbBangla.items);
        addSection('Hindi Dubbed Hits', 'HINDI AUDIO', '/language/hindi-dubbed', mbHindiDub.items);
        addSection('Indian & Bollywood Hits', 'INDIA', '/bollywood', mbIndia.items);

        for (const op of opList) {
          if (!Array.isArray(op?.subjects) || op.subjects.length === 0) continue;
          if (op.type === 'APPOINTMENT_LIST') continue;
          const secTitle = decodeHtmlEntities(String(op.title || '')).trim();
          if (!secTitle) continue;
          if (safe && ADULT_SECTION_TITLE_RE.test(secTitle)) continue;
          const low = secTitle.toLowerCase();
          let catPath = '/all';
          if (low.includes('k-drama')) catPath = '/language/korean';
          else if (low.includes('c-drama')) catPath = '/language/chinese';
          else if (low.includes('anime')) catPath = '/anime';
          else if (low.includes('short drama')) catPath = '/short-drama';
          else if (low.includes('horror')) catPath = '/genre/horror';
          else if (low.includes('comedy')) catPath = '/genre/comedy';
          else if (low.includes('fantasy')) catPath = '/genre/fantasy';
          else if (low.includes('romance') || low.includes('romantic')) catPath = '/genre/romance';
          else if (low.includes('action') || low.includes('thriller')) catPath = '/genre/action';
          else if (low.includes('gangster') || low.includes('crime')) catPath = '/genre/crime';
          else if (low.includes('sci-fi')) catPath = '/genre/sci-fi';
          else if (low.includes('animation')) catPath = '/genre/animation';
          else if (low.includes('series') || low.includes('show')) catPath = '/type/series';
          else if (low.includes('movie')) catPath = '/type/movies';
          else if (low.includes('new release')) catPath = '/new';

          const opItems = op.subjects
            .map((s: any) => normalizeMovieBoxSubject(s))
            .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
          addSection(secTitle, op.type === 'SUBJECTS_MOVIE' ? 'LIVE' : '', catPath, opItems);
        }

        if (!safe) {
          const [mbEroticHome, mbHotHome] = await Promise.all([
            fetchMovieBoxFilterList({ page: 1, perPage: 20, channelId: 0, genre: 'Erotic', sort: 'Latest' }, lang),
            fetchMovieBoxFilterList({ page: 1, perPage: 20, channelId: 0, genre: 'Hot', sort: 'Latest' }, lang),
          ]);
          const liveAdult = [...mbEroticHome.items, ...mbHotHome.items].map((i) => ({
            ...i,
            isAdult: true,
          }));
          const adultItems = dedupeMediaList(
            [...liveAdult, ...ARCHIVE_ITEMS.filter((i) => i.isAdult)],
            usedHomeKeys
          ).slice(0, 48);
          if (adultItems.length > 0) {
            markMediaKeys(adultItems, usedHomeKeys);
            mergedSections.push({
              title: '18+ Adult Spotlight',
              badge: '18+',
              categoryPath: '/midnight',
              items: adultItems,
            });
          }
        }

        if (deferredNollywoodSections.length > 0 || nollywoodOverflow.length > 0) {
          const extraNolly = dedupeMediaList(nollywoodOverflow, usedHomeKeys).slice(0, 24);
          if (extraNolly.length > 0) {
            markMediaKeys(extraNolly, usedHomeKeys);
            if (deferredNollywoodSections.length > 0) {
              const firstSec = deferredNollywoodSections[0];
              const existing = Array.isArray(firstSec.items) ? (firstSec.items as NormalizedMedia[]) : [];
              firstSec.items = [...existing, ...extraNolly].slice(0, 36);
            } else {
              deferredNollywoodSections.push({
                title: 'Nollywood Movies',
                badge: 'NOLLYWOOD',
                categoryPath: '/type/movies',
                items: extraNolly,
              });
            }
          }
          mergedSections.push(...deferredNollywoodSections);
        }

        const upcoming = dedupeMediaList(deprioritizeNollywood(upcomingRaw), usedHomeKeys).slice(0, 20);
        markMediaKeys(upcoming, usedHomeKeys);

        const latestGridPool = [
          ...mbLatestPage1.items,
          ...mbLatestPage2.items,
          ...mbIndia.items,
          ...mbHindiDub.items,
          ...mbBangla.items,
          ...trendingRaw,
          ...filterBySafe(ARCHIVE_ITEMS, safe).slice(0, 60),
        ].filter((x) => !safe || !x.isAdult);
        const latestGrid = deprioritizeNollywood(dedupeMediaList(latestGridPool, usedHomeKeys)).slice(0, 120);

        builtPayload = {
          ok: true,
          banners,
          trending,
          upcoming,
          updates24h,
          sections: mergedSections,
          latestGrid,
          reels: reelsFromHome.length > 0 ? reelsFromHome : ARCHIVE_REELS.slice(0, 8),
          sports: directSports,
          platforms: Array.isArray(mbHome.platformList) ? mbHome.platformList : [],
          totalArchiveCount: ARCHIVE_ITEMS.length,
        };
      } else {
        const pool = filterBySafe(ARCHIVE_ITEMS, safe);
        const nonAdultPool = pool.filter((i) => !i.isAdult);
        const byViews = [...nonAdultPool].sort((a, b) => b.views - a.views);
        const byRecent = [...nonAdultPool].sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);
        const banners = dedupeMediaList(byViews.filter((i) => i.poster)).slice(0, 8);

        const usedArchiveKeys = new Set<string>();
        markMediaKeys(banners, usedArchiveKeys);

        const updates24h = dedupeMediaList(byRecent, usedArchiveKeys).slice(0, 24);
        markMediaKeys(updates24h, usedArchiveKeys);

        const trending = dedupeMediaList(byViews, usedArchiveKeys).slice(0, 20);
        markMediaKeys(trending, usedArchiveKeys);

        const makeUniqueSection = (
          title: string,
          badge: string,
          categoryPath: string,
          candidates: NormalizedMedia[],
          limit = 24
        ) => {
          const items = dedupeMediaList(candidates, usedArchiveKeys).slice(0, limit);
          if (items.length === 0) return null;
          markMediaKeys(items, usedArchiveKeys);
          return { title, badge, categoryPath, items };
        };

        const sections = [
          makeUniqueSection('Hindi Dubbed Hits', 'HINDI AUDIO', '/language/hindi-dubbed', nonAdultPool.filter((i) => i.isHindiDubbed)),
          makeUniqueSection('Trending Bengali Movies & Series', 'DHAKA & KOLKATA', '/language/bangla', filterByCategory(nonAdultPool, '/language/bangla')),
          makeUniqueSection('K-Drama Favorites', 'KOREAN SERIES', '/language/korean', filterByCategory(nonAdultPool, '/language/korean')),
          makeUniqueSection('South Indian Blockbusters', 'SOUTH INDIAN', '/southIndian', filterByCategory(nonAdultPool, '/southIndian')),
          makeUniqueSection('Bollywood Hits', 'INDIA TRENDING', '/bollywood', filterByCategory(nonAdultPool, '/bollywood')),
          makeUniqueSection('Hollywood Action & Sci-Fi', 'GLOBAL HITS', '/language/english', filterByCategory(nonAdultPool, '/language/english')),
          makeUniqueSection('Anime in Hindi & Sub', 'ANIME ZONE', '/anime', filterByCategory(nonAdultPool, '/anime')),
          !safe
            ? makeUniqueSection('18+ Adult Spotlight', '18+', '/adult18plus', pool.filter((i) => i.isAdult), 60)
            : null,
        ].filter((s): s is NonNullable<typeof s> => s !== null);

        const latestGrid = dedupeMediaList(byRecent, usedArchiveKeys).slice(0, 120);

        builtPayload = {
          ok: true,
          isFromArchive: true,
          totalArchiveCount: ARCHIVE_ITEMS.length,
          banners,
          trending,
          upcoming: [],
          updates24h,
          sections,
          latestGrid,
          reels: ARCHIVE_REELS.slice(0, 8),
          sports: directSports,
        };
      }

      assembledHomeCache.set(cacheKey, {
        payload: builtPayload,
        freshUntil: Date.now() + 25_000,
        staleUntil: Date.now() + 10 * 60_000,
      });
      return builtPayload;
    })().finally(() => {
      assembledHomeInflight.delete(cacheKey);
    });

    assembledHomeInflight.set(cacheKey, task);
    return task;
  }

  app.get('/api/movie-api/home', async (req: Request, res: Response) => {
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';
    const forceLive = req.query.retry === '1';
    const [payload, liveTop10Snap] = await Promise.all([
      buildHomePayload(lang, safe, forceLive),
      buildRealtimeTop10(lang, safe, forceLive).catch(() => null),
    ]);
    const finalPayload =
      liveTop10Snap && liveTop10Snap.items.length > 0
        ? {
            ...payload,
            trending: liveTop10Snap.items,
            trendingUpdatedAtMs: liveTop10Snap.updatedAtMs,
            trendingIsRealtime: liveTop10Snap.isRealtime,
          }
        : payload;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(finalPayload);
  });

  let knownUpstreamAdultPages = 0;
  let knownUpstreamAdultCount = 0;
  const upstreamAdultSeenKeys = new Set<string>();

  const isAdultCat = (c: string) =>
    [
      '/midnight',
      '/web/midnight',
      '/adult18plus',
      '/adult',
      '/18+',
      '/hot',
      '/genre/adult',
      '/genre/erotic',
      '/genre/hot',
    ].includes(c.toLowerCase());

  async function fetchMovieBoxMidnightCatalog(
    catLower: string,
    page: number,
    mbSort = 'Latest',
    lang = 'en',
    extraFilter?: { country?: string; year?: string; classify?: string }
  ): Promise<{ items: NormalizedMedia[]; totalCount: number; hasMore: boolean }> {
    const baseFilter: Record<string, unknown> = {
      page,
      channelId: 0,
      sort: mbSort,
    };
    if (extraFilter?.country) baseFilter.country = extraFilter.country;
    if (extraFilter?.year) baseFilter.year = extraFilter.year;
    if (extraFilter?.classify) baseFilter.classify = extraFilter.classify;

    if (catLower === '/genre/hot' || catLower === '/hot') {
      const r = await fetchMovieBoxFilterList({ ...baseFilter, perPage: 36, genre: 'Hot' }, lang);
      return {
        items: dedupeMediaList(r.items.map((i) => ({ ...i, isAdult: true }))),
        totalCount: r.hasMore ? Math.max(480, page * 36 + 36) : Math.max(r.items.length, (page - 1) * 36 + r.items.length),
        hasMore: r.hasMore,
      };
    }
    if (catLower === '/genre/erotic') {
      const r = await fetchMovieBoxFilterList({ ...baseFilter, perPage: 36, genre: 'Erotic' }, lang);
      return {
        items: dedupeMediaList(r.items.map((i) => ({ ...i, isAdult: true }))),
        totalCount: r.hasMore ? Math.max(540, page * 36 + 36) : Math.max(r.items.length, (page - 1) * 36 + r.items.length),
        hasMore: r.hasMore,
      };
    }

    const calls: Array<Promise<{ items: NormalizedMedia[]; totalCount: number; hasMore: boolean }>> = [
      fetchMovieBoxFilterList({ ...baseFilter, perPage: 24, genre: 'Erotic' }, lang),
      fetchMovieBoxFilterList({ ...baseFilter, perPage: 24, genre: 'Hot' }, lang),
      fetchMovieBoxFilterList({ ...baseFilter, perPage: 24, genre: 'Adult' }, lang),
    ];
    if (page === 1 && !extraFilter?.country && !extraFilter?.year && !extraFilter?.classify) {
      calls.push(
        fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 0, genre: 'Adult', sort: 'ForYou' }, lang)
      );
    }

    const [eroticRes, hotRes, adultRes, adultForYouRes] = await Promise.all(calls);
    const mergedRaw: NormalizedMedia[] = [];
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
    const items = dedupeMediaList(mergedRaw);
    const hasMore = Boolean(eroticRes?.hasMore || hotRes?.hasMore || adultRes?.hasMore);
    const estimatedTotal = hasMore
      ? Math.max(1200, page * 48 + 48)
      : Math.max(items.length, (page - 1) * 48 + items.length);
    return { items, totalCount: estimatedTotal, hasMore };
  }

  app.get('/api/movie-api/catalog', async (req: Request, res: Response) => {
    const rawCat = cleanStr(req.query.category, 80) || '/all';
    const category = rawCat.toLowerCase() === '/web/midnight' ? '/midnight' : rawCat;
    const page = cleanInt(req.query.page, 1, 1, 5000);
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';
    const catLower = category.toLowerCase();

    if (catLower === '/archive') {
      res.json(paginate(filterBySafe(ARCHIVE_ITEMS, safe), page));
      return;
    }

    const effectiveSafe = isAdultCat(catLower) ? false : safe;
    const archivePool = filterBySafe(ARCHIVE_ITEMS, effectiveSafe);
    const archiveMatched = filterByCategory(archivePool, category);

    if (isAdultCat(catLower)) {
      const allAdultArchive = filterByCategory(ARCHIVE_ITEMS, '/adult18plus');
      const mbMidnight = await fetchMovieBoxMidnightCatalog(catLower, page, 'Latest', lang);

      if (mbMidnight.items.length > 0) {
        let pageItems = mbMidnight.items;
        if (page === 1) {
          const seen = new Set<string>();
          markMediaKeys(pageItems, seen);
          const archiveExtras = dedupeMediaList(allAdultArchive, seen);
          pageItems = [...pageItems, ...archiveExtras];
        }
        const totalCount = Math.max(mbMidnight.totalCount + allAdultArchive.length, pageItems.length);
        const totalPages = Math.max(
          page + (mbMidnight.hasMore ? 1 : 0),
          Math.ceil(totalCount / 48)
        );
        res.json({
          ok: true,
          items: pageItems,
          page,
          totalPages,
          totalCount,
          hasMore: mbMidnight.hasMore || page < totalPages,
        });
        return;
      }

      if (knownUpstreamAdultPages > 0 && page > knownUpstreamAdultPages) {
        const dedupedArchAdult = dedupeMediaList(allAdultArchive, upstreamAdultSeenKeys);
        const archSlice = paginate(dedupedArchAdult, page - knownUpstreamAdultPages, PAGE_SIZE);
        const archAdultPages = Math.max(1, Math.ceil(dedupedArchAdult.length / PAGE_SIZE));
        res.json({
          ...archSlice,
          page,
          totalPages: knownUpstreamAdultPages + archAdultPages,
          totalCount: knownUpstreamAdultCount + dedupedArchAdult.length,
          hasMore: page < knownUpstreamAdultPages + archAdultPages,
        });
        return;
      }

      let upAdult = await tryUpstreamJson(
        '/api/movie-api/catalog',
        new URLSearchParams({ category: catLower, page: String(page) }),
        { freshMs: 180_000, staleMs: 25 * 60_000, timeoutMs: UPSTREAM_BROWSE_TIMEOUT_MS }
      );
      let upItems = extractUpstreamList(upAdult);
      if ((!upAdult || upItems.length === 0) && catLower !== '/adult18plus') {
        upAdult = await tryUpstreamJson(
          '/api/movie-api/catalog',
          new URLSearchParams({ category: '/adult18plus', page: String(page) }),
          { freshMs: 180_000, staleMs: 25 * 60_000, timeoutMs: UPSTREAM_BROWSE_TIMEOUT_MS }
        );
        upItems = extractUpstreamList(upAdult);
      }

      if (upAdult && upItems.length > 0) {
        const cleaned = dedupeCatalogResponse(upAdult);
        const cleanedItems = extractUpstreamList(cleaned);
        markMediaKeys(cleanedItems, upstreamAdultSeenKeys);
        const upPages = Math.max(1, Number(cleaned.totalPages || cleaned.maxPage || 1));
        const upItemsLen = cleanedItems.length || PAGE_SIZE;
        const baseTotal =
          Number(cleaned.totalCount || cleaned.totalItems) || upPages * Math.max(PAGE_SIZE, upItemsLen);
        knownUpstreamAdultPages = upPages;
        knownUpstreamAdultCount = baseTotal;

        const dedupedArchAdult = dedupeMediaList(allAdultArchive, upstreamAdultSeenKeys);
        const archAdultPages = Math.ceil(dedupedArchAdult.length / PAGE_SIZE);
        const totalPages = upPages + archAdultPages;
        if (page <= upPages) {
          res.json({
            ...cleaned,
            page,
            totalPages,
            totalCount: baseTotal + dedupedArchAdult.length,
            hasMore: page < totalPages,
          });
          return;
        }
        const archSlice = paginate(dedupedArchAdult, page - upPages, PAGE_SIZE);
        res.json({
          ...archSlice,
          page,
          totalPages,
          totalCount: baseTotal + dedupedArchAdult.length,
          hasMore: page < totalPages,
        });
        return;
      }

      res.json(paginate(allAdultArchive, page, PAGE_SIZE));
      return;
    }

    // Map category paths directly to MovieBox APIs (Endpoint #5, #7, #2, #16)
    let mbResult: { items: NormalizedMedia[]; totalCount: number; hasMore: boolean } | null = null;
    if (catLower === '/mostwatch/7d') {
      const tr = await mbFetchCached(
        `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=28`,
        { lang, freshMs: 180_000, staleMs: 20 * 60_000 }
      );
      const trItems = (Array.isArray(tr?.subjectList) ? tr.subjectList : [])
        .map((s: any) => normalizeMovieBoxSubject(s))
        .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
      if (trItems.length > 0) {
        mbResult = {
          items: trItems,
          totalCount: Number(tr?.pager?.totalCount || trItems.length * 10),
          hasMore: Boolean(tr?.pager?.hasMore ?? trItems.length >= 20),
        };
      }
    } else if (catLower === '/upcoming') {
      const up = await mbFetchCached(
        `/wefeed-h5api-bff/upcoming-subject-list?page=${page}&perPage=24`,
        { lang, freshMs: 300_000, staleMs: 30 * 60_000 }
      );
      let rawUpcoming = Array.isArray(up?.subjects) ? up.subjects : [];
      if (rawUpcoming.length === 0 && page === 1) {
        const mbHome = await mbFetchCached('/wefeed-h5api-bff/home?host=movie-box.co', {
          lang,
          freshMs: 180_000,
          staleMs: 25 * 60_000,
        });
        const ops = Array.isArray(mbHome?.operatingList) ? mbHome.operatingList : [];
        rawUpcoming = ops
          .filter((op: any) => op?.type === 'APPOINTMENT_LIST' && Array.isArray(op?.subjects))
          .flatMap((op: any) => op.subjects);
      }
      const upItems = rawUpcoming
        .map((s: any) => normalizeMovieBoxSubject(s))
        .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null)
        .map((x: NormalizedMedia) => ({ ...x, isUpcoming: true }));
      if (upItems.length > 0) {
        mbResult = {
          items: upItems,
          totalCount: Number(up?.pager?.totalCount || upItems.length),
          hasMore: Boolean(up?.pager?.hasMore),
        };
      }
    } else if (catLower.includes('mcu') || catLower.includes('marvel')) {
      mbResult = await fetchMovieBoxSearchList('Marvel', page, 24, 0, lang);
    } else if (catLower.includes('dc-universe')) {
      mbResult = await fetchMovieBoxSearchList('Batman', page, 24, 0, lang);
    } else if (catLower === '/category/wwe') {
      mbResult = await fetchMovieBoxSearchList('WWE', page, 24, 0, lang);
    } else if (catLower.startsWith('/ott/')) {
      const ottSlug = catLower.replace('/ott/', '').trim();
      const ottPlatformMap: Record<string, string> = {
        netflix: 'Netflix',
        'prime-video': 'PrimeVideo',
        primevideo: 'PrimeVideo',
        disney: 'Disney',
        'disney-plus': 'Disney',
        'apple-tv': 'AppleTV',
        appletv: 'AppleTV',
        viu: 'Viu',
        hulu: 'Hulu',
        zee5: 'Zee5',
        vivamax: 'Vivamax',
        hoichoi: 'Hoichoi',
        showmax: 'Showmax',
      };
      const mbPlat = ottPlatformMap[ottSlug];
      if (mbPlat) {
        const plData = await mbFetchCached(
          `/wefeed-h5api-bff/platform/play-list?page=${page}&perPage=6&platform=${encodeURIComponent(mbPlat)}`,
          { method: 'GET', lang, freshMs: 180_000, staleMs: 25 * 60_000 }
        );
        const months = Array.isArray(plData?.monthList) ? plData.monthList : [];
        const subjects: any[] = months.flatMap((m: any) => (Array.isArray(m?.subjects) ? m.subjects : []));
        const plItems: NormalizedMedia[] = dedupeMediaList<NormalizedMedia>(
          subjects
            .map((s: any): NormalizedMedia | null => normalizeMovieBoxSubject(s))
            .filter((x): x is NormalizedMedia => x !== null)
        );
        if (plItems.length > 0) {
          const hasMore = Boolean(plData?.pager?.hasMore ?? months.length >= 6);
          mbResult = {
            items: plItems,
            totalCount: Math.max(Number(plData?.pager?.totalCount || 0), plItems.length * (hasMore ? page + 1 : page)),
            hasMore,
          };
        }
      }
      if (!mbResult || mbResult.items.length === 0) {
        const ottFilter: Record<string, unknown> =
          ottSlug === 'chorki' || ottSlug === 'bongo' || ottSlug === 'bioscope' || ottSlug === 'deepto'
            ? { page, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }
            : ottSlug === 'crunchyroll'
              ? { page, perPage: 24, channelId: 1, genre: 'Animation', sort: 'Hottest' }
              : ottSlug === 'hoichoi' || ottSlug === 'zee5' || ottSlug === 'sonyliv' || ottSlug === 'jiocinema' || ottSlug === 'hotstar'
                ? { page, perPage: 24, channelId: 1, country: 'India', sort: 'Latest' }
                : { page, perPage: 24, channelId: 1, country: 'United States', sort: 'Hottest' };
        mbResult = await fetchMovieBoxFilterList(ottFilter, lang);
        if ((ottSlug === 'chorki' || ottSlug === 'bongo') && mbResult.items.length < 12 && page === 1) {
          const bdSeries = await fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 2, country: 'Bangladesh', sort: 'Latest' }, lang);
          mbResult = {
            items: dedupeMediaList([...mbResult.items, ...bdSeries.items]),
            totalCount: mbResult.totalCount + bdSeries.totalCount,
            hasMore: mbResult.hasMore || bdSeries.hasMore,
          };
        }
      }
    } else {
      const filterBody: Record<string, unknown> = { page, perPage: 24, channelId: 1, sort: 'Latest' };
      if (catLower === '/type/movies' || catLower === '/movies') {
        filterBody.channelId = 1;
        filterBody.sort = 'Hottest';
      } else if (catLower === '/type/series' || catLower === '/series' || catLower === '/drama') {
        filterBody.channelId = 2;
        filterBody.sort = 'Hottest';
      } else if (catLower === '/ongoing') {
        filterBody.channelId = 2;
        filterBody.sort = 'Latest';
      } else if (catLower === '/short-drama' || catLower === '/shorttv') {
        filterBody.channelId = 7;
        filterBody.sort = 'Hottest';
      } else if (catLower === '/anime' || catLower === '/genre/animation') {
        filterBody.channelId = 1;
        filterBody.genre = 'Animation';
        filterBody.sort = 'Hottest';
      } else if (catLower === '/genre/horror') {
        filterBody.channelId = 1;
        filterBody.genre = 'Horror';
        filterBody.sort = 'Hottest';
      } else if (catLower === '/language/bangla' || catLower === '/language/bengali' || catLower === '/bangla' || catLower === '/bengali') {
        filterBody.channelId = 1;
        filterBody.country = 'Bangladesh';
      } else if (catLower === '/language/bangla-dubbed' || catLower === '/bangla-dubbed') {
        filterBody.channelId = 1;
        filterBody.classify = 'Bengali dub';
      } else if (catLower === '/language/hindi-dubbed' || catLower === '/language/dual-audio' || catLower === '/hindi') {
        filterBody.channelId = 1;
        filterBody.classify = 'Hindi dub';
      } else if (catLower === '/bollywood' || catLower === '/southindian') {
        filterBody.channelId = 1;
        filterBody.country = 'India';
      } else if (catLower === '/language/english' || catLower === '/english') {
        filterBody.channelId = 1;
        filterBody.country = 'United States';
      } else if (catLower === '/language/korean' || catLower === '/korean' || catLower === '/kdrama') {
        filterBody.channelId = 2;
        filterBody.country = 'Korea';
      } else if (catLower === '/language/chinese' || catLower === '/cdrama') {
        filterBody.channelId = 2;
        filterBody.country = 'China';
      } else if (catLower === '/language/japanese-drama') {
        filterBody.channelId = 2;
        filterBody.country = 'Japan';
      } else if (catLower === '/language/turkish' || catLower === '/turkish') {
        filterBody.channelId = 2;
        filterBody.country = 'Turkey';
      } else if (catLower.startsWith('/genre/')) {
        const g = catLower.replace('/genre/', '').replace(/-/g, ' ').trim();
        filterBody.genre = g === 'sci fi' ? 'Sci-Fi' : g.replace(/\b\w/g, (c) => c.toUpperCase());
        filterBody.sort = 'Hottest';
      }

      mbResult = await fetchMovieBoxFilterList(filterBody, lang);
      if (catLower === '/all' || catLower === '/new' || catLower === '/updates-24h') {
        const seriesRes = await fetchMovieBoxFilterList({ page, perPage: 16, channelId: 2, sort: 'Latest' }, lang);
        const combined = dedupeMediaList([...mbResult.items, ...seriesRes.items]);
        mbResult = {
          items:
            catLower === '/updates-24h'
              ? rankUpdatesByRealRecency(combined, Date.now(), combined.length)
              : combined,
          totalCount: Math.max(mbResult.totalCount, seriesRes.totalCount),
          hasMore: mbResult.hasMore || seriesRes.hasMore,
        };
      } else if (catLower === '/anime' && mbResult.items.length < 18) {
        const animeSeries = await fetchMovieBoxFilterList({ page, perPage: 24, channelId: 2, genre: 'Animation', sort: 'Hottest' }, lang);
        mbResult = {
          items: dedupeMediaList([...mbResult.items, ...animeSeries.items]),
          totalCount: mbResult.totalCount + animeSeries.totalCount,
          hasMore: mbResult.hasMore || animeSeries.hasMore,
        };
      } else if ((catLower === '/language/bangla' || catLower === '/language/bengali') && mbResult.items.length < 12 && page === 1) {
        const bdSeries = await fetchMovieBoxFilterList({ page: 1, perPage: 24, channelId: 2, country: 'Bangladesh', sort: 'Latest' }, lang);
        mbResult = {
          items: dedupeMediaList([...mbResult.items, ...bdSeries.items]),
          totalCount: mbResult.totalCount + bdSeries.totalCount,
          hasMore: mbResult.hasMore || bdSeries.hasMore,
        };
      }
    }

    if (mbResult && mbResult.items.length > 0) {
      const safeItems = effectiveSafe ? mbResult.items.filter((i) => !i.isAdult) : mbResult.items;
      const orderedItems = /nollywood|nigeria/i.test(catLower) ? safeItems : deprioritizeNollywood(safeItems);
      const totalCount = Math.max(mbResult.totalCount, orderedItems.length);
      const totalPages = Math.max(page + (mbResult.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
      res.json({
        ok: true,
        items: orderedItems,
        page,
        totalPages,
        totalCount,
        hasMore: mbResult.hasMore || page < totalPages,
      });
      return;
    }

    res.json(paginate(archiveMatched, page));
  });

  app.get('/api/movie-api/ranking', async (req: Request, res: Response) => {
    const list = cleanStr(req.query.list, 40) || 'top';
    const page = cleanInt(req.query.page, 1, 1, 5000);
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';

    let items: NormalizedMedia[] = [];
    let totalCount = 0;
    let hasMore = false;

    if ((list === 'top' || list === 'trending') && page === 1) {
      const snap = await buildRealtimeTop10(lang, safe, req.query.live === '1');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.json({
        ok: true,
        items: snap.items,
        page: 1,
        totalPages: 1,
        totalCount: snap.items.length,
        hasMore: false,
        updatedAtMs: snap.updatedAtMs,
      });
      return;
    }

    if (list === 'top' || list === 'popular') {
      // Endpoint #6: Official Ranking List
      const rk = await mbFetchCached(
        `/wefeed-h5api-bff/ranking-list/content?id=872031290915189720&page=${page}&perPage=20`,
        { lang, freshMs: 20_000, staleMs: 5 * 60_000 }
      );
      items = (Array.isArray(rk?.subjectList) ? rk.subjectList : [])
        .map((s: any) => normalizeMovieBoxSubject(s))
        .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
      totalCount = Number(rk?.pager?.totalCount || items.length);
      hasMore = Boolean(rk?.pager?.hasMore);
      if (list === 'top' && page === 1) {
        items = items.slice(0, 10);
        hasMore = false;
      }
    } else if (list === 'trending') {
      // Endpoint #5: Global Trending Now
      const tr = await mbFetchCached(
        `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=28`,
        { lang, freshMs: 20_000, staleMs: 5 * 60_000 }
      );
      items = (Array.isArray(tr?.subjectList) ? tr.subjectList : [])
        .map((s: any) => normalizeMovieBoxSubject(s))
        .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
      totalCount = Number(tr?.pager?.totalCount || items.length);
      hasMore = Boolean(tr?.pager?.hasMore);
    } else {
      const sortVal = list === 'top-rated' ? 'Rating' : 'Latest';
      const fl = await fetchMovieBoxFilterList({ page, perPage: 24, channelId: 1, sort: sortVal }, lang);
      items = fl.items;
      totalCount = fl.totalCount;
      hasMore = fl.hasMore;
    }

    if (items.length > 0) {
      const safeItems = deprioritizeNollywood(safe ? items.filter((i) => !i.isAdult) : items);
      const totalPages = Math.max(page + (hasMore ? 1 : 0), Math.ceil(Math.max(totalCount, safeItems.length) / 20));
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.json({
        ok: true,
        items: safeItems,
        page,
        totalPages,
        totalCount: Math.max(totalCount, safeItems.length),
        hasMore,
      });
      return;
    }

    const pool = [...filterBySafe(ARCHIVE_ITEMS, safe)];
    if (list === 'top-rated') {
      pool.sort((a, b) => (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0) || b.views - a.views);
    } else if (list === 'recently-updated') {
      pool.sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);
    } else if (list === 'trending') {
      pool.sort((a, b) => b.uploadedAtMs * 0.4 + b.views * 1e5 - (a.uploadedAtMs * 0.4 + a.views * 1e5));
    } else {
      pool.sort((a, b) => b.views - a.views);
    }
    const resultList = list === 'top' ? pool.slice(0, 10) : pool;
    res.json(paginate(resultList, page));
  });

  app.get('/api/movie-api/filter', async (req: Request, res: Response) => {
    const source = cleanStr(req.query.source, 40);
    const cat = cleanStr(req.query.cat, 40);
    const genre = cleanStr(req.query.genre, 40);
    const year = cleanStr(req.query.year, 10);
    const country = cleanStr(req.query.country, 40);
    const sort = cleanStr(req.query.sort, 24);
    const language = cleanStr(req.query.language, 40);
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';
    const page = cleanInt(req.query.page, 1, 1, 5000);

    if (isAdultCat(cat)) {
      const mbSort =
        sort === 'popular'
          ? 'Hottest'
          : sort === 'rating'
            ? 'Rating'
            : sort === 'latest' || sort === 'year'
              ? 'Latest'
              : 'ForYou';
      const extra: { country?: string; year?: string; classify?: string } = {};
      if (year && year.toLowerCase() !== 'all') extra.year = year;
      if (country && country.toLowerCase() !== 'all') extra.country = country === 'South Korea' ? 'Korea' : country;
      if (language && language.toLowerCase() !== 'all') {
        if (/dub/i.test(language)) extra.classify = language;
        else if (/hindi/i.test(language)) extra.classify = 'Hindi dub';
        else if (/bengali|bangla/i.test(language)) extra.classify = 'Bengali dub';
        else if (/english/i.test(language)) extra.classify = 'English dub';
      }
      const mbMidnight = await fetchMovieBoxMidnightCatalog(cat.toLowerCase(), page, mbSort, lang, extra);
      if (mbMidnight.items.length > 0) {
        let items = mbMidnight.items;
        if (source) {
          const s = source.toLowerCase();
          items = items.filter((i) => i.type.toLowerCase() === s || i.typeBadge.toLowerCase().includes(s));
        }
        if (genre && !['all', 'adult', 'erotic', 'hot'].includes(genre.toLowerCase())) {
          const g = genre.toLowerCase();
          items = items.filter((i) => i.genre.toLowerCase().includes(g));
        }
        if (sort === 'title') items = [...items].sort((a, b) => a.title.localeCompare(b.title));
        const totalCount = Math.max(mbMidnight.totalCount, items.length);
        const totalPages = Math.max(page + (mbMidnight.hasMore ? 1 : 0), Math.ceil(totalCount / 48));
        res.json({
          ok: true,
          items,
          page,
          totalPages,
          totalCount,
          hasMore: mbMidnight.hasMore || page < totalPages,
        });
        return;
      }
    }

    if (!isAdultCat(cat)) {
      let channelId = 1;
      const srcLow = `${source} ${cat}`.toLowerCase();
      if (srcLow.includes('series') || srcLow.includes('drama') || srcLow.includes('korean') || srcLow.includes('chinese')) {
        channelId = 2;
      } else if (srcLow.includes('short')) {
        channelId = 7;
      }

      const mbSort =
        sort === 'popular'
          ? 'Hottest'
          : sort === 'rating'
            ? 'Rating'
            : sort === 'latest' || sort === 'year'
              ? 'Latest'
              : 'ForYou';

      const body: Record<string, unknown> = {
        page,
        perPage: 24,
        channelId,
        sort: mbSort,
      };
      if (genre && genre.toLowerCase() !== 'all') body.genre = genre;
      if (year && year.toLowerCase() !== 'all') body.year = year;
      if (country && country.toLowerCase() !== 'all') {
        body.country = country === 'South Korea' ? 'Korea' : country;
      }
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

      if (cat === '/anime') body.genre = body.genre || 'Animation';
      else if (cat === '/bollywood' || cat === '/southIndian') body.country = body.country || 'India';
      else if (cat === '/language/bangla') body.country = body.country || 'Bangladesh';
      else if (cat === '/language/hindi-dubbed') body.classify = body.classify || 'Hindi dub';
      else if (cat === '/language/korean') body.country = body.country || 'Korea';
      else if (cat === '/language/english') body.country = body.country || 'United States';

      const mbFiltered = await fetchMovieBoxFilterList(body, lang);
      if (mbFiltered.items.length > 0) {
        const safeItems = safe ? mbFiltered.items.filter((i) => !i.isAdult) : mbFiltered.items;
        const explicitNolly = /nollywood|nigeria/i.test(`${cat} ${country} ${genre}`);
        const orderedItems = explicitNolly ? safeItems : deprioritizeNollywood(safeItems);
        const totalCount = Math.max(mbFiltered.totalCount, orderedItems.length);
        const totalPages = Math.max(page + (mbFiltered.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
        res.json({
          ok: true,
          items: orderedItems,
          page,
          totalPages,
          totalCount,
          hasMore: mbFiltered.hasMore || page < totalPages,
        });
        return;
      }
    }

    const effectiveSafe = isAdultCat(cat) ? false : safe;
    let pool = filterBySafe(ARCHIVE_ITEMS, effectiveSafe);
    if (cat) {
      if (cat.startsWith('/')) {
        pool = filterByCategory(pool, cat);
      } else {
        const c = cat.toLowerCase();
        pool = pool.filter((i) => i.type.toLowerCase() === c || i.typeBadge.toLowerCase().includes(c));
      }
    }
    if (source) {
      const s = source.toLowerCase();
      pool = pool.filter((i) => i.type.toLowerCase() === s || i.typeBadge.toLowerCase().includes(s));
    }
    if (language) {
      const l = language.toLowerCase();
      pool = pool.filter((i) => i.language.toLowerCase().includes(l) || i.audioLanguage.toLowerCase().includes(l));
    }
    if (genre) {
      const g = genre.toLowerCase();
      pool = pool.filter((i) => i.genre.toLowerCase().includes(g));
    }
    if (year) {
      pool = pool.filter((i) => i.year === year);
    }
    if (country) {
      const co = country.toLowerCase();
      pool = pool.filter((i) => i.country.toLowerCase().includes(co));
    }
    const sorted = [...pool];
    if (sort === 'popular') sorted.sort((a, b) => b.views - a.views);
    else if (sort === 'rating') sorted.sort((a, b) => (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0));
    else if (sort === 'year') sorted.sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0));
    else if (sort === 'title') sorted.sort((a, b) => a.title.localeCompare(b.title));
    else sorted.sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);

    res.json(paginate(sorted, page));
  });

  app.get('/api/movie-api/filter-options', async (_req: Request, res: Response) => {
    const mbFilter = await mbFetchCached('/wefeed-h5api-bff/filter?channelId=1', {
      method: 'GET',
      freshMs: 600_000,
      staleMs: 60 * 60_000,
    });
    const filterGroups = mbFilter?.filterItemsData?.typeList?.[0]?.items;
    if (Array.isArray(filterGroups) && filterGroups.length > 0) {
      const getVals = (ft: string) => {
        const g = filterGroups.find((x: any) => x?.filterType === ft);
        return (Array.isArray(g?.filterVals) ? g.filterVals : [])
          .map((v: any) => String(v?.name || v?.id || '').trim())
          .filter((n: string) => n && n.toLowerCase() !== 'all');
      };
      const genres = getVals('genre');
      const countries = getVals('country');
      const years = getVals('year');
      const languages = getVals('classify');
      res.json({
        ok: true,
        languages: languages.length ? languages : ['Original Audio', 'Hindi dub', 'Bengali dub', 'English dub', 'Tamil dub', 'Telugu dub', 'Urdu dub'],
        types: ['Movie', 'Series', 'Anime', 'Short Drama'],
        genres: genres.length ? genres : ['Action', 'Drama', 'Thriller', 'Romance', 'Mystery', 'Crime', 'Comedy', 'Sci-Fi', 'Horror', 'Fantasy', 'Animation'],
        years: years.length ? years : ['2026', '2025', '2024', '2023', '2022', '2021', '2020'],
        countries: countries.length ? countries : ['Bangladesh', 'India', 'Korea', 'United States', 'Japan', 'China', 'United Kingdom'],
      });
      return;
    }

    res.json({
      ok: true,
      languages: ['Hindi dub', 'Bengali dub', 'Original Audio', 'English dub', 'Tamil dub', 'Telugu dub', 'Urdu dub'],
      types: ['Movie', 'Series', 'Anime', 'Short Drama'],
      genres: ['Action', 'Drama', 'Thriller', 'Romance', 'Mystery', 'Crime', 'Comedy', 'Sci-Fi', 'Horror', 'Fantasy', 'Animation'],
      years: ['2026', '2025', '2024', '2023', '2022', '2021', '2020'],
      countries: ['Bangladesh', 'India', 'Korea', 'China', 'Japan', 'United States', 'Turkey', 'Pakistan'],
    });
  });

  function normalizeSearchText(input: string): string {
    return decodeHtmlEntities(String(input || ''))
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function compactSearchText(input: string): string {
    return normalizeSearchText(input).replace(/\s+/g, '');
  }

  function isSubsequenceMatch(needle: string, haystack: string): boolean {
    if (!needle || needle.length < 3 || haystack.length < needle.length) return false;
    let i = 0;
    for (let j = 0; j < haystack.length && i < needle.length; j++) {
      if (haystack[j] === needle[i]) i++;
    }
    return i === needle.length;
  }

  function fuzzyWordMatch(token: string, words: string[]): boolean {
    if (token.length < 4) return false;
    for (const w of words) {
      if (w.startsWith(token) || (w.length >= 4 && token.startsWith(w))) return true;
      if (Math.abs(w.length - token.length) > 1) continue;
      let diffs = 0;
      if (w.length === token.length) {
        for (let i = 0; i < w.length; i++) {
          if (w[i] !== token[i] && ++diffs > 1) break;
        }
        if (diffs <= 1) return true;
      } else {
        const longer = w.length > token.length ? w : token;
        const shorter = w.length > token.length ? token : w;
        let li = 0;
        let si = 0;
        while (li < longer.length && si < shorter.length) {
          if (longer[li] === shorter[si]) {
            li++;
            si++;
          } else {
            if (++diffs > 1) break;
            li++;
          }
        }
        if (diffs <= 1) return true;
      }
    }
    return false;
  }

  function scoreSearchMatch(item: NormalizedMedia, normQ: string, compactQ: string, qTokens: string[]): number {
    const cleanTitle = decodeHtmlEntities(item.title)
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ');
    const normTitle = normalizeSearchText(cleanTitle);
    const fullNormTitle = normalizeSearchText(item.title);
    const compactTitle = normTitle.replace(/\s+/g, '');
    const titleWords = normTitle ? normTitle.split(' ') : [];
    const metaNorm = normalizeSearchText(`${item.genre} ${item.language} ${item.country} ${item.platform} ${item.year}`);

    let score = 0;
    if (normQ && (normTitle === normQ || fullNormTitle === normQ || (compactQ && compactTitle === compactQ))) {
      score += 1200;
    } else if (normQ && (normTitle.startsWith(`${normQ} `) || (compactQ && compactTitle.startsWith(compactQ)))) {
      score += 750;
    } else if (normQ && normTitle.includes(normQ)) {
      score += 520;
    } else if (compactQ.length >= 4 && compactTitle.includes(compactQ)) {
      score += 420;
    }

    if (qTokens.length > 0) {
      let exactWordHits = 0;
      let partialHits = 0;
      let metaHits = 0;
      for (const tok of qTokens) {
        if (titleWords.includes(tok)) {
          exactWordHits++;
        } else if (normTitle.includes(tok) || (tok.length >= 2 && compactTitle.includes(tok))) {
          partialHits++;
        } else if (fuzzyWordMatch(tok, titleWords)) {
          partialHits += 0.65;
        } else if (metaNorm.includes(tok)) {
          metaHits++;
        }
      }
      const titleHitSum = exactWordHits + partialHits;
      if (exactWordHits === qTokens.length) {
        score += 360;
      } else if (titleHitSum >= qTokens.length) {
        score += 240;
      } else if (titleHitSum > 0) {
        score += Math.round((titleHitSum / qTokens.length) * 150);
      }
      if (metaHits > 0) {
        score += metaHits * 25;
      }
    }

    if (score === 0) return 0;

    // Demote music/song/lyrical/fan-edit clips and prioritize actual movies & series
    const looksLikeClip =
      /\b(lyrical\s*video|official\s*(?:audio|video|song|teaser|trailer|clip)|title\s*track|video\s*song|dance\s*cover|bangla\s*rap|rock\s*fest|clip\s*officiel|status\s*video|mashup|jukebox|full\s*video\s*song|audio\s*song|live\s*at|from\s+"[^"]+"|editz)\b/i.test(
        item.title
      ) || item.title.includes('|');
    if (looksLikeClip) {
      score -= 420;
    } else if (item.type === 'movie' || item.type === 'series') {
      score += 90;
    }

    // Prefer live MovieBox records (with real CDN streams) & newer/popular titles
    const isLiveMb = /^\d{6,}$/.test(String(item.subjectId || '')) && item.path.startsWith('/mb/');
    if (isLiveMb) score += 30;
    if (item.hasResource === false) score -= 140;
    const yr = parseInt(item.year || '0', 10);
    if (Number.isFinite(yr) && yr >= 1950) score += Math.max(0, yr - 1990) * 0.4;
    score += Math.min(25, Math.log10(Math.max(10, item.views || 10)) * 3);
    return score;
  }

  function searchArchiveItems(
    q: string,
    type: string,
    safe: boolean,
    limit = 180
  ): NormalizedMedia[] {
    const normQ = normalizeSearchText(q);
    const compactQ = normQ.replace(/\s+/g, '');
    const qTokens = normQ ? normQ.split(' ').filter(Boolean) : [];

    let pool = filterBySafe(ARCHIVE_ITEMS, safe);
    if (type === '1') pool = pool.filter((i) => i.type === 'movie');
    else if (type === '2') pool = pool.filter((i) => i.type === 'series');
    else if (type === '6') pool = pool.filter((i) => i.isAnime);
    else if (type === '2,7') pool = pool.filter((i) => i.type === 'series' || i.typeBadge.toLowerCase() === 'drama');

    if (qTokens.length === 0) return pool.slice(0, limit);

    const exactMatches: Array<{ item: NormalizedMedia; score: number }> = [];
    const fuzzyCandidates: NormalizedMedia[] = [];

    for (const item of pool) {
      const hay = normalizeSearchText(
        `${item.title} ${item.genre} ${item.language} ${item.country} ${item.platform} ${item.year}`
      );
      const compactTitle = compactSearchText(item.title);
      const allInHay = qTokens.every((tok) => hay.includes(tok) || compactTitle.includes(tok));
      const compactHit = compactQ.length >= 4 && compactTitle.includes(compactQ);
      if (allInHay || compactHit) {
        const sc = scoreSearchMatch(item, normQ, compactQ, qTokens);
        if (sc > 0) exactMatches.push({ item, score: sc });
      } else if (exactMatches.length < 15) {
        fuzzyCandidates.push(item);
      }
    }

    if (exactMatches.length < 10 && compactQ.length >= 4) {
      for (const item of fuzzyCandidates) {
        const normTitle = normalizeSearchText(item.title);
        const titleWords = normTitle.split(' ');
        const hitCount = qTokens.filter(
          (tok) => normTitle.includes(tok) || fuzzyWordMatch(tok, titleWords)
        ).length;
        if (
          hitCount >= Math.max(1, Math.ceil(qTokens.length * 0.7)) ||
          isSubsequenceMatch(compactQ, normTitle.replace(/\s+/g, ''))
        ) {
          const sc = scoreSearchMatch(item, normQ, compactQ, qTokens);
          if (sc > 0) exactMatches.push({ item, score: sc });
        }
      }
    }

    exactMatches.sort((a, b) => b.score - a.score);
    return exactMatches.slice(0, limit).map((e) => e.item);
  }

  app.get('/api/movie-api/search', async (req: Request, res: Response) => {
    const q = cleanStr(req.query.q || req.query.keyword, 120);
    const type = cleanStr(req.query.type, 16);
    const page = cleanInt(req.query.page, 1, 1, 5000);
    const safe = req.query.safe === '1';
    const lang = cleanStr(req.query.lang, 10) || 'en';

    const subjectType =
      type === '1' ? 1 : type === '2' ? 2 : type === '6' ? 6 : type === '7' || type === '2,7' ? 2 : 0;

    if (q.trim().length > 0) {
      const normQ = normalizeSearchText(q);
      const compactQ = normQ.replace(/\s+/g, '');
      const qTokens = normQ ? normQ.split(' ').filter(Boolean) : [];

      const fetchMoviesAndSeriesToo = page === 1 && subjectType === 0;
      const [mbSearch, mbMovies, mbSeries, archHits] = await Promise.all([
        fetchMovieBoxSearchList(q, page, 24, subjectType, lang),
        fetchMoviesAndSeriesToo
          ? fetchMovieBoxSearchList(q, 1, 16, 1, lang)
          : Promise.resolve({ items: [] as NormalizedMedia[], totalCount: 0, hasMore: false }),
        fetchMoviesAndSeriesToo
          ? fetchMovieBoxSearchList(q, 1, 12, 2, lang)
          : Promise.resolve({ items: [] as NormalizedMedia[], totalCount: 0, hasMore: false }),
        Promise.resolve(page === 1 ? searchArchiveItems(q, type, safe, 120) : []),
      ]);

      let mbItems = dedupeMediaList([...mbMovies.items, ...mbSeries.items, ...mbSearch.items]);
      if (safe) mbItems = mbItems.filter((i) => !i.isAdult);
      if (type === '1') mbItems = mbItems.filter((i) => i.type === 'movie');
      else if (type === '2') mbItems = mbItems.filter((i) => i.type === 'series');
      else if (type === '6') mbItems = mbItems.filter((i) => i.isAnime);
      else if (type === '2,7') {
        mbItems = mbItems.filter((i) => i.type === 'series' || i.typeBadge.toLowerCase() === 'drama' || i.typeBadge.toLowerCase() === 'short drama');
      }

      if (page === 1) {
        // Merge live MovieBox + Archive results (preferring MovieBox records on canonical title overlap), then sort by relevance
        const merged = dedupeMediaList([...mbItems, ...archHits]);
        const scored = merged
          .map((item, idx) => ({
            item,
            score: scoreSearchMatch(item, normQ, compactQ, qTokens) || Math.max(1, 50 - idx),
          }))
          .sort((a, b) => b.score - a.score)
          .map((x) => x.item);

        const totalCount = Math.max(mbSearch.totalCount, scored.length);
        const totalPages = Math.max(mbSearch.hasMore ? page + 1 : 1, Math.ceil(totalCount / 24));
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
        res.json({
          ok: true,
          items: scored.slice(0, 36),
          page,
          totalPages,
          totalCount,
          hasMore: mbSearch.hasMore || scored.length > 36 || page < totalPages,
        });
        return;
      }

      if (mbItems.length > 0) {
        const totalCount = Math.max(mbSearch.totalCount, mbItems.length);
        const totalPages = Math.max(page + (mbSearch.hasMore ? 1 : 0), Math.ceil(totalCount / 24));
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
        res.json({
          ok: true,
          items: dedupeMediaList(mbItems),
          page,
          totalPages,
          totalCount,
          hasMore: mbSearch.hasMore || page < totalPages,
        });
        return;
      }
    }

    const fallbackMatches = searchArchiveItems(q, type, safe, 500);
    res.json(paginate(fallbackMatches, page));
  });

  app.get('/api/movie-api/search-suggest', async (req: Request, res: Response) => {
    const q = cleanStr(req.query.q || req.query.keyword, 120);
    const lang = cleanStr(req.query.lang, 10) || 'en';
    if (!q) {
      res.json({ ok: true, keywords: [], items: [] });
      return;
    }
    const data = await mbFetchCached('/wefeed-h5api-bff/subject/search-suggest', {
      method: 'POST',
      body: { keyword: q, perPage: 10 },
      lang,
      freshMs: 120_000,
      staleMs: 10 * 60_000,
    });
    const rawSuggest = Array.isArray(data?.items) ? data.items : [];
    const keywords = rawSuggest
      .map((s: any) => decodeHtmlEntities(String(s?.word || s?.title || '')).trim())
      .filter(Boolean);
    let items = rawSuggest
      .map((s: any) => normalizeMovieBoxSubject(s?.subject || (s?.subjectId ? s : null)))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
    if (items.length === 0) {
      const searchRes = await fetchMovieBoxSearchList(keywords[0] || q, 1, 10, 0, lang);
      items = searchRes.items;
    }
    const archSuggest = searchArchiveItems(q, '0', false, 6);
    const mergedItems = dedupeMediaList([...items, ...archSuggest]).slice(0, 12);
    const mergedKeywords = [
      ...new Set([
        ...keywords,
        ...archSuggest.map((i) => i.title.replace(/\s*\(\d{4}\).*$/, '').replace(/\s*\[[^\]]*\].*$/, '').trim()),
      ]),
    ].slice(0, 12);
    res.json({ ok: true, keywords: mergedKeywords, items: mergedItems });
  });

  const assembledHotSearchCache = new Map<string, { payload: any; freshUntil: number; staleUntil: number }>();

  async function buildHotSearchPayload(safe: boolean, forceLive = false): Promise<any> {
    const cacheKey = safe ? '1' : '0';
    const now = Date.now();
    if (!forceLive) {
      const hit = assembledHotSearchCache.get(cacheKey);
      if (hit) {
        if (hit.freshUntil > now) return hit.payload;
        if (hit.staleUntil > now) {
          void buildHotSearchPayload(safe, true).catch(() => {});
          return hit.payload;
        }
      }
    }

    const [everyone, trending, moviesRes, seriesRes, animeRes, dramaRes] = await Promise.all([
      mbFetchCached('/wefeed-h5api-bff/subject/everyone-search', {
        method: 'GET',
        freshMs: 300_000,
        staleMs: 30 * 60_000,
      }),
      mbFetchCached('/wefeed-h5api-bff/subject/trending?page=1&perPage=18', {
        method: 'GET',
        freshMs: 300_000,
        staleMs: 30 * 60_000,
      }),
      fetchMovieBoxFilterList({ page: 1, perPage: 10, channelId: 1, sort: 'Hottest' }),
      fetchMovieBoxFilterList({ page: 1, perPage: 10, channelId: 2, sort: 'Hottest' }),
      fetchMovieBoxFilterList({ page: 1, perPage: 10, channelId: 1, genre: 'Animation', sort: 'Hottest' }),
      fetchMovieBoxFilterList({ page: 1, perPage: 10, channelId: 7, sort: 'Hottest' }),
    ]);

    const kwRaw = Array.isArray(everyone?.everyoneSearch) ? everyone.everyoneSearch : [];
    const keywords = kwRaw
      .map((e: any) => decodeHtmlEntities(String(e?.title || '')).trim())
      .filter(Boolean)
      .slice(0, 12);
    const subjects = (Array.isArray(trending?.subjectList) ? trending.subjectList : [])
      .map((s: any) => normalizeMovieBoxSubject(s))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult))
      .slice(0, 10);

    let payload: any;
    if (keywords.length > 0 || subjects.length > 0) {
      payload = {
        ok: true,
        items: keywords,
        subjects,
        rankings: {
          movie: moviesRes.items.filter((x) => !safe || !x.isAdult).slice(0, 10),
          series: seriesRes.items.filter((x) => !safe || !x.isAdult).slice(0, 10),
          anime: animeRes.items.filter((x) => !safe || !x.isAdult).slice(0, 10),
          drama: dramaRes.items.filter((x) => !safe || !x.isAdult).slice(0, 10),
        },
      };
    } else {
      const pool = [...filterBySafe(ARCHIVE_ITEMS, safe)].sort((a, b) => b.views - a.views);
      const cleanKeyword = (t: string) => t.replace(/\s*\(\d{4}\).*$/, '').replace(/\s*\[[^\]]*\].*$/, '').trim();
      const fallbackKeywords = [...new Set(pool.slice(0, 20).map((i) => cleanKeyword(i.title)).filter(Boolean))].slice(0, 10);
      payload = {
        ok: true,
        items: fallbackKeywords,
        subjects: pool.slice(0, 8),
        rankings: {
          movie: pool.filter((i) => i.type === 'movie').slice(0, 10),
          series: pool.filter((i) => i.type === 'series').slice(0, 10),
          anime: pool.filter((i) => i.isAnime).slice(0, 10),
          drama: pool.filter((i) => i.categories.includes('/drama') || i.typeBadge.toLowerCase() === 'drama').slice(0, 10),
        },
      };
    }

    assembledHotSearchCache.set(cacheKey, {
      payload,
      freshUntil: Date.now() + 180_000,
      staleUntil: Date.now() + 20 * 60_000,
    });
    return payload;
  }

  app.get('/api/movie-api/hot-search', async (req: Request, res: Response) => {
    const safe = req.query.safe === '1';
    const payload = await buildHotSearchPayload(safe);
    res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
    res.json(payload);
  });

  app.get('/api/movie-api/platform', async (req: Request, res: Response) => {
    const name = cleanStr(req.query.platform || req.query.name, 40) || 'Netflix';
    const page = cleanInt(req.query.page, 1, 1, 5000);
    const safe = req.query.safe === '1';

    const platformMap: Record<string, string> = {
      netflix: 'Netflix',
      'prime video': 'PrimeVideo',
      primevideo: 'PrimeVideo',
      'disney+': 'Disney',
      disney: 'Disney',
      'apple tv+': 'AppleTV',
      appletv: 'AppleTV',
      viu: 'Viu',
      hulu: 'Hulu',
      zee5: 'Zee5',
      vivamax: 'Vivamax',
      hoichoi: 'Hoichoi',
      showmax: 'Showmax',
    };
    const mbPlatform = platformMap[name.toLowerCase()];
    if (mbPlatform) {
      // Endpoint #9: IMPORTANT — perPage must be <= 6 (400 error if > 6!)
      const plData = await mbFetchCached(
        `/wefeed-h5api-bff/platform/play-list?page=${page}&perPage=6&platform=${encodeURIComponent(mbPlatform)}`,
        { method: 'GET', freshMs: 180_000, staleMs: 25 * 60_000 }
      );
      const months = Array.isArray(plData?.monthList) ? plData.monthList : [];
      const subjects = months.flatMap((m: any) => (Array.isArray(m?.subjects) ? m.subjects : []));
      const items = dedupeMediaList(
        subjects
          .map((s: any) => normalizeMovieBoxSubject(s))
          .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null && (!safe || !x.isAdult))
      );
      if (items.length > 0) {
        const hasMore = Boolean(plData?.pager?.hasMore ?? months.length >= 6);
        const totalCount = Math.max(Number(plData?.pager?.totalCount || 0), items.length * (hasMore ? page + 1 : page));
        const totalPages = Math.max(page + (hasMore ? 1 : 0), Math.ceil(totalCount / Math.max(1, items.length)));
        res.json({
          ok: true,
          items,
          page,
          totalPages,
          totalCount,
          hasMore,
        });
        return;
      }
    }

    // Fallback for platforms outside MovieBox's 10 (Chorki, Bongo, Max, Crunchyroll)
    const lowName = name.toLowerCase();
    const fallbackBody: Record<string, unknown> =
      lowName === 'chorki' || lowName === 'bongo'
        ? { page, perPage: 24, channelId: 1, country: 'Bangladesh', sort: 'Latest' }
        : lowName === 'crunchyroll'
          ? { page, perPage: 24, channelId: 1, genre: 'Animation', sort: 'Hottest' }
          : { page, perPage: 24, channelId: 1, country: 'United States', sort: 'Hottest' };

    const mbFallback = await fetchMovieBoxFilterList(fallbackBody);
    if (mbFallback.items.length > 0) {
      const safeItems = safe ? mbFallback.items.filter((i) => !i.isAdult) : mbFallback.items;
      res.json({
        ok: true,
        items: safeItems,
        page,
        totalPages: Math.max(page + (mbFallback.hasMore ? 1 : 0), Math.ceil(mbFallback.totalCount / 24)),
        totalCount: mbFallback.totalCount,
        hasMore: mbFallback.hasMore,
      });
      return;
    }

    const pool = filterBySafe(ARCHIVE_ITEMS, safe);
    const target = PLATFORM_NAMES.find((p) => p.toLowerCase() === name.toLowerCase()) || name;
    const matched = pool.filter(
      (i) => i.platform.toLowerCase() === target.toLowerCase() || i.title.toLowerCase().includes(target.toLowerCase())
    );
    res.json(paginate(matched.length > 0 ? matched : pool.slice(0, 30), page));
  });

  app.get('/api/movie-api/details', async (req: Request, res: Response) => {
    const itemPath = cleanStr(req.query.path, 200);
    const title = cleanStr(req.query.title, 200);
    const subjectId = cleanStr(req.query.subjectId || req.query.id, 60);
    const lang = cleanStr(req.query.lang, 10) || 'en';

    const target = await resolveMovieBoxTarget(itemPath, title, subjectId);
    const isDirectTarget = Boolean(parseMovieBoxPathParts(itemPath) || /^\d{5,}$/.test(subjectId));
    if (target) {
      const mbDet = await fetchMovieBoxDetailPayload(target.subjectId, target.detailPath, lang);
      if (mbDet) {
        const detTitle = String(mbDet.detail?.title || '');
        const reqCanon = canonicalVideoKey(title);
        const detCanon = canonicalVideoKey(detTitle);
        const titleOk =
          isDirectTarget ||
          !reqCanon ||
          !detCanon ||
          detCanon === reqCanon ||
          exactTitleKey(detTitle) === exactTitleKey(title);
        if (titleOk) {
          recordRealtimeTrendingHit(
            findKnownMediaByHint(mbDet.path || itemPath, mbDet.title || title, mbDet.subjectId || target.subjectId),
            1.5,
            cleanStr(req.ip || 'anon', 64)
          );
          res.json(mbDet);
          return;
        }
      }
    }

    const params = new URLSearchParams({ path: itemPath, title });
    const upstream = await tryUpstreamJson('/api/movie-api/details', params, {
      freshMs: 90_000,
      staleMs: 15 * 60_000,
      timeoutMs: 6000,
    });
    if (upstream) {
      registerMediaFromUpstreamPayload(upstream);
      res.json(upstream);
      return;
    }

    const reqCanonFallback = canonicalVideoKey(title);
    const found =
      (itemPath ? ARCHIVE_BY_PATH.get(itemPath) : undefined) ||
      (subjectId ? ARCHIVE_ITEMS.find((i) => i.subjectId === subjectId || i.id === subjectId) : undefined) ||
      (title ? ARCHIVE_ITEMS.find((i) => exactTitleKey(i.title) === exactTitleKey(title)) : undefined) ||
      (reqCanonFallback ? ARCHIVE_ITEMS.find((i) => canonicalVideoKey(i.title) === reqCanonFallback) : undefined);

    if (!found) {
      res.status(404).json({ ok: false, error: 'Title not found' });
      return;
    }

    const seasonMatch = found.title.match(/\bS0*(\d+)\b/i);
    const seasonCount = found.type === 'movie' ? 0 : Math.min(4, Math.max(1, seasonMatch ? parseInt(seasonMatch[1], 10) : 1));
    const epCount = found.type === 'movie' ? 1 : Math.max(1, Math.min(24, found.totalEpisodes || 8));

    const episodes: Array<{
      label: string;
      number: number;
      seasonNumber: number;
      episodeNumber: number;
      thumbnail: string;
      kind: string;
      sources: unknown[];
    }> = [];

    if (found.type === 'movie') {
      episodes.push({
        label: `${found.title.replace(/\s*\[[^\]]*\]\s*/g, '')} (${found.quality})`,
        number: 1,
        seasonNumber: 0,
        episodeNumber: 1,
        thumbnail: found.poster,
        kind: 'Feature Film',
        sources: [],
      });
    } else {
      for (let s = 1; s <= seasonCount; s++) {
        const countForSeason = s === seasonCount ? epCount : Math.min(8, epCount);
        for (let e = 1; e <= countForSeason; e++) {
          episodes.push({
            label: seasonCount > 1 ? `S${s} · Ep ${e}` : `Episode ${e}`,
            number: episodes.length + 1,
            seasonNumber: s,
            episodeNumber: e,
            thumbnail: found.poster,
            kind: `Season ${s} · Episode ${e}`,
            sources: [],
          });
        }
      }
    }

    const foundCanon = canonicalVideoKey(found.title);
    const archiveSiblings = ARCHIVE_ITEMS.filter(
      (x) => x.path === found.path || (foundCanon && canonicalVideoKey(x.title) === foundCanon)
    );
    const dubMap = new Map<string, { language: string; label: string; path: string }>();
    for (const sib of archiveSiblings) {
      const langLabel = sib.language || sib.audioLanguage || (sib.isHindiDubbed ? 'Hindi Dubbed' : 'Original Audio');
      const dk = langLabel.toLowerCase();
      if (!dubMap.has(dk)) {
        dubMap.set(dk, {
          language: sib.audioLanguage || langLabel,
          label: langLabel,
          path: sib.path,
        });
      }
    }
    const dubs = [...dubMap.values()];
    if (dubs.length === 0) {
      dubs.push({
        language: found.audioLanguage || 'Hindi',
        label: found.language || 'Original Audio',
        path: found.path,
      });
    }

    res.json({
      ok: true,
      detail: {
        ...found,
        episodes,
        dubs,
        staff: [
          { staffId: 'st-1', name: 'A. Rahman', role: 'Director', avatar: '' },
          { staffId: 'st-2', name: 'N. Sultana', role: 'Lead Cast', avatar: '' },
          { staffId: 'st-3', name: 'K. Min-ho', role: 'Screenplay', avatar: '' },
        ],
      },
    });
  });

  const probedStreamCache = new Map<string, { data: any; expiresAt: number }>();

  async function verifyHlsVariantAlive(
    absVarUrl: string,
    withUpstreamRef: boolean
  ): Promise<boolean> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const baseHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      if (withUpstreamRef || absVarUrl.startsWith(UPSTREAM_ORIGIN)) {
        baseHeaders.Referer = `${UPSTREAM_ORIGIN}/`;
        baseHeaders.Origin = UPSTREAM_ORIGIN;
      }
      const { response: vr, finalUrl: varFinalUrl } = await fetchDirectMediaWithSafeRedirects(
        absVarUrl,
        { method: 'GET', headers: baseHeaders, signal: ctrl.signal },
        2
      );
      if (!vr.ok) return false;
      const vText = (await vr.text()).replace(/^\uFEFF/, '').trimStart();
      if (!vText.startsWith('#EXTM3U') || vText.includes('#EXT-X-ERROR:')) return false;

      // Verify first video segment (#EXT-X-MAP or first segment URI) is accessible (not 401/403/502)
      const mapMatch = vText.match(/#EXT-X-MAP:[^\r\n]*URI="([^"]+)"/i);
      const firstSegLine = vText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      const segTarget = mapMatch?.[1] || firstSegLine;
      if (!segTarget) return true;

      let absSeg = new URL(segTarget, varFinalUrl).toString();
      if (
        absSeg.startsWith(UPSTREAM_ORIGIN) &&
        absSeg.includes('/api/mlbd-stream.mp4') &&
        absSeg.includes('t=')
      ) {
        try {
          const tParam = new URL(absSeg).searchParams.get('t') || '';
          const decSeg = resolveDirectMediaFromToken(tParam);
          if (decSeg) absSeg = decSeg;
        } catch {
          // keep absSeg
        }
      }
      const segHeaders: Record<string, string> = {
        'User-Agent': baseHeaders['User-Agent'],
        Accept: '*/*',
        Range: 'bytes=0-63',
      };
      if (absSeg.startsWith(UPSTREAM_ORIGIN)) {
        segHeaders.Referer = `${UPSTREAM_ORIGIN}/`;
        segHeaders.Origin = UPSTREAM_ORIGIN;
      }
      const { response: sr } = await fetchDirectMediaWithSafeRedirects(
        absSeg,
        { method: 'GET', headers: segHeaders, signal: ctrl.signal },
        2
      );
      const sct = (sr.headers.get('content-type') || '').toLowerCase();
      if (sr.body) void sr.body.cancel().catch(() => {});
      return (
        (sr.status === 200 || sr.status === 206) &&
        !sct.includes('text/html') &&
        !sct.includes('xml') &&
        !sct.includes('json')
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function filterWorkingMasterHls(
    playlistText: string,
    baseUrl: string,
    withUpstreamRef: boolean
  ): Promise<string | null> {
    if (!playlistText.includes('#EXT-X-STREAM-INF:')) {
      return playlistText;
    }
    const lines = playlistText.split(/\r?\n/);
    const variants: Array<{ infIdx: number; uriIdx: number; absUrl: string }> = [];
    let pendingInfIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) continue;
      if (t.startsWith('#EXT-X-STREAM-INF:')) {
        pendingInfIdx = i;
        continue;
      }
      if (pendingInfIdx >= 0 && !t.startsWith('#')) {
        try {
          variants.push({
            infIdx: pendingInfIdx,
            uriIdx: i,
            absUrl: new URL(t, baseUrl).toString(),
          });
        } catch {
          // invalid URI
        }
        pendingInfIdx = -1;
      }
    }
    if (variants.length === 0) return playlistText;

    const checks = await Promise.all(
      variants.map((v) => verifyHlsVariantAlive(v.absUrl, withUpstreamRef))
    );
    const deadLineIndices = new Set<number>();
    let aliveCount = 0;
    variants.forEach((v, idx) => {
      if (checks[idx]) {
        aliveCount += 1;
      } else {
        deadLineIndices.add(v.infIdx);
        deadLineIndices.add(v.uriIdx);
      }
    });
    if (aliveCount === 0) return null;
    if (deadLineIndices.size === 0) return playlistText;
    return lines.filter((_, idx) => !deadLineIndices.has(idx)).join('\n');
  }

  async function probeSingleStreamSource(src: any): Promise<any> {
    if (!src || typeof src !== 'object') return src;
    if (src.skipProbe) return src;
    const rawUrl = String(src.proxyUrl || src.directUrl || src.url || src.downloadUrl || '').trim();
    if (!rawUrl || /\/api\/go(?:\?|$)/i.test(rawUrl)) return src;

    const isHls =
      rawUrl.toLowerCase().includes('.m3u8') ||
      rawUrl.toLowerCase().includes('mlbd-hls') ||
      String(src.format || '').toLowerCase() === 'hls' ||
      String(src.mime || '').toLowerCase().includes('mpegurl');

    let tokenParam = '';
    let keyParam = '';
    try {
      const parsedRaw = new URL(rawUrl, UPSTREAM_ORIGIN);
      tokenParam = parsedRaw.searchParams.get('t') || '';
      keyParam = parsedRaw.searchParams.get('k') || '';
    } catch {
      // ignore
    }
    const decodedDirect = keyParam
      ? lookupRegisteredMediaUrl(keyParam)
      : tokenParam
        ? resolveDirectMediaFromToken(tokenParam)
        : /^https:\/\//i.test(rawUrl) && isSafePublicHttpsUrl(rawUrl)
          ? rawUrl
          : null;

    const startedAt = Date.now();
    const probeTarget = async (urlStr: string, withUpstreamRef: boolean, rangeBytes?: string) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3200);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
        };
        if (rangeBytes) headers.Range = rangeBytes;
        if (withUpstreamRef) {
          headers.Referer = `${UPSTREAM_ORIGIN}/`;
          headers.Origin = UPSTREAM_ORIGIN;
        }
        return await fetchDirectMediaWithSafeRedirects(
          urlStr,
          { method: 'GET', headers, signal: ctrl.signal },
          2
        );
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      if (isHls) {
        const candidates: Array<{ url: string; ref: boolean }> = [];
        if (decodedDirect) candidates.push({ url: decodedDirect, ref: false });
        if (tokenParam) {
          candidates.push({
            url: new URL(`/api/mlbd-hls.m3u8?t=${encodeURIComponent(tokenParam)}`, UPSTREAM_ORIGIN).toString(),
            ref: true,
          });
        }

        let hlsWorking = false;
        for (const cand of candidates) {
          try {
            const { response: r, finalUrl } = await probeTarget(cand.url, cand.ref);
            if (!r.ok) continue;
            const body = await r.text();
            const trimmed = body.replace(/^\uFEFF/, '').trimStart();
            if (!trimmed.startsWith('#EXTM3U') || trimmed.includes('#EXT-X-ERROR:')) continue;

            const filtered = await filterWorkingMasterHls(trimmed, finalUrl, cand.ref);
            if (!filtered) continue;

            hlsWorking = true;
            break;
          } catch {
            // try next candidate
          }
        }

        const latency = Date.now() - startedAt;
        return {
          ...src,
          serverOk: hlsWorking,
          autoFast: hlsWorking,
          serverLatencyMs: latency,
        };
      }

      // MP4 / direct stream probe
      const mp4Candidates: Array<{ url: string; ref: boolean }> = [];
      if (decodedDirect) mp4Candidates.push({ url: decodedDirect, ref: false });
      if (tokenParam) {
        mp4Candidates.push({
          url: new URL(`/api/mlbd-stream.mp4?t=${encodeURIComponent(tokenParam)}`, UPSTREAM_ORIGIN).toString(),
          ref: true,
        });
      }

      let mp4Working = false;
      for (const cand of mp4Candidates) {
        try {
          const { response: r } = await probeTarget(cand.url, cand.ref, 'bytes=0-63');
          const ct = (r.headers.get('content-type') || '').toLowerCase();
          if (r.body) void r.body.cancel().catch(() => {});
          if ((r.status === 200 || r.status === 206) && !ct.includes('text/html') && !ct.includes('application/json')) {
            mp4Working = true;
            break;
          }
        } catch {
          // try next candidate
        }
      }

      const latency = Date.now() - startedAt;
      return {
        ...src,
        serverOk: mp4Working,
        autoFast: false,
        serverLatencyMs: latency,
      };
    } catch {
      return src;
    }
  }

  async function probeAndSortStreamSources(payload: any): Promise<any> {
    if (!payload || typeof payload !== 'object') return payload;
    const clone = { ...payload };
    const hasStreamObj = Boolean(clone.stream && typeof clone.stream === 'object');
    const streamTarget = hasStreamObj ? { ...clone.stream } : null;
    if (streamTarget) {
      clone.stream = streamTarget;
    }
    const streamSources = Array.isArray(streamTarget?.sources) ? streamTarget.sources : [];
    const rootSources = Array.isArray(clone.sources) ? clone.sources : [];
    const rawSources: any[] = streamSources.length > 0 ? streamSources : rootSources;
    if (rawSources.length === 0) return clone;

    const probed = await Promise.all(rawSources.slice(0, 6).map(probeSingleStreamSource));
    const remainder = rawSources.slice(6);
    const merged = [...probed, ...remainder];

    merged.sort((a, b) => {
      const rank = (s: any) => {
        if (!s || typeof s !== 'object') return -1000;
        const okScore = s.serverOk === true ? 200 : s.serverOk === false ? -1000 : 0;
        const u = String(s.proxyUrl || s.url || '').toLowerCase();
        const isHls =
          u.includes('.m3u8') ||
          u.includes('mlbd-hls') ||
          String(s.format || '').toLowerCase() === 'hls';
        // Healthy adaptive HLS ranks above massive single-file MP4s so playback never stalls
        const protoScore = isHls ? 80 : 30;
        return okScore + protoScore;
      };
      return rank(b) - rank(a);
    });

    clone.sources = merged;
    if (streamTarget) {
      streamTarget.sources = merged;
    }
    return clone;
  }

  app.get('/api/movie-api/stream', async (req: Request, res: Response) => {
    const itemPath = cleanStr(req.query.path, 200);
    const title = cleanStr(req.query.title, 200);
    const subjectId = cleanStr(req.query.subjectId || req.query.id, 60);
    const se = cleanInt(req.query.se, 0, 0, 50);
    const ep = cleanInt(req.query.ep, 1, 1, 500);
    const bypassCache = req.query.retry === '1';

    const probeCacheKey = `${itemPath}::${subjectId}::${title.toLowerCase()}::${se}::${ep}`;
    if (bypassCache) {
      // Fall through to live MovieBox stream fetch
    } else {
      const hit = probedStreamCache.get(probeCacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        registerMediaFromUpstreamPayload(hit.data);
        res.setHeader('Cache-Control', 'public, max-age=45, stale-while-revalidate=120');
        res.json(hit.data);
        return;
      }
    }

    // Primary: MovieBox Direct MP4 Streams + Official Captions (Endpoints #11 & #12)
    const mbTarget = await resolveMovieBoxTarget(itemPath, title, subjectId);
    let mbVipLockedOnly = false;
    const parseStreamHeight = (q: unknown): number => {
      const s = String(q || '').toLowerCase();
      if (/\b4k\b|2160/.test(s)) return 2160;
      if (/1440|2k/.test(s)) return 1440;
      const m = s.match(/(\d{3,4})/);
      return m ? Number(m[1]) : 0;
    };
    const knownMeta = findKnownMediaByHint(itemPath, title, mbTarget?.subjectId || subjectId);
    const lookupTitle = title || knownMeta?.title || '';
    const lookupYear = knownMeta?.year || '';
    const isSeriesTitle = se > 0 || knownMeta?.type === 'series' || knownMeta?.type === 'anime';

    if (mbTarget) {
      const mbPlay = await fetchMovieBoxStreamsAndCaptions(
        mbTarget.subjectId,
        mbTarget.detailPath,
        se,
        ep,
        bypassCache
      );
      if (mbPlay?.vipLockedOnly) {
        mbVipLockedOnly = true;
      }

      const mbSources = mbPlay?.sources || [];
      const mbDownloads = mbPlay?.downloads || [];
      const mbSubtitles = mbPlay?.subtitles || [];
      const maxMbQuality = mbSources.reduce(
        (mx, s) => Math.max(mx, parseStreamHeight(s?.quality)),
        0
      );

      // When MovieBox caps a title at 360p/480p or VIP-locks 1080p, enrich with unlocked HD mirrors (720p/1080p/4K)
      let mergedSources = [...mbSources];
      let mergedDownloads = [...mbDownloads];
      if (lookupTitle && (maxMbQuality < 1080 || mbPlay?.hasVipLockedHd || mbVipLockedOnly)) {
        try {
          const hdFallback = await Promise.race([
            fetchMlbdHdFallback({
              title: lookupTitle,
              se,
              ep,
              year: lookupYear,
              isSeries: isSeriesTitle,
            }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
          ]);
          if (hdFallback) {
            const extraSources = hdFallback.sources.filter(
              (s) => parseStreamHeight(s.quality) > maxMbQuality || mbSources.length === 0
            );
            if (extraSources.length > 0) {
              mergedSources = [...extraSources, ...mbSources];
            }
            const extraDownloads = hdFallback.downloads.filter(
              (d) => parseStreamHeight(d.quality) > maxMbQuality || mbDownloads.length === 0
            );
            if (extraDownloads.length > 0) {
              mergedDownloads = [...extraDownloads, ...mbDownloads];
            }
          }
        } catch {
          // keep MovieBox streams if HD enrichment fails
        }
      }

      if (mergedSources.length > 0) {
        mergedSources.sort((a, b) => {
          const qa = parseStreamHeight(a?.quality);
          const qb = parseStreamHeight(b?.quality);
          if (qb !== qa) return qb - qa;
          const aHls = String(a?.format || '').toLowerCase() === 'hls' ? 1 : 0;
          const bHls = String(b?.format || '').toLowerCase() === 'hls' ? 1 : 0;
          return bHls - aHls;
        });
        recordRealtimeTrendingHit(knownMeta, 4, cleanStr(req.ip || 'anon', 64));
        const payload = {
          ok: true,
          sources: mergedSources,
          downloads: mergedDownloads,
          subtitles: mbSubtitles,
        };
        probedStreamCache.set(probeCacheKey, { data: payload, expiresAt: Date.now() + 180_000 });
        res.setHeader('Cache-Control', 'public, max-age=45, stale-while-revalidate=120');
        res.json(payload);
        return;
      }
    }

    const isDirectPlayableLink = (entry: any): boolean => {
      if (!entry || typeof entry !== 'object') return false;
      const t = String(entry.type || '').toLowerCase();
      if (t === 'gateway' || t === 'redirect') return false;
      const u = String(entry.proxyUrl || entry.directUrl || entry.url || entry.downloadUrl || '').toLowerCase();
      if (!u || /\/api\/go(?:\?|$)/i.test(u)) return false;
      return (
        /\.(mp4|m3u8|mkv|webm)(\?|#|$)/i.test(u) ||
        u.includes('mlbd-stream') ||
        u.includes('mlbd-hls') ||
        u.includes('workers.dev') ||
        u.includes('fsl-cdn')
      );
    };

    const promoteDownloadsIfNeeded = (obj: any): any => {
      if (!obj || typeof obj !== 'object') return obj;
      const target = obj.stream && typeof obj.stream === 'object' ? obj.stream : obj;
      const existingSources = Array.isArray(target.sources) ? target.sources : [];
      if (existingSources.length > 0) return obj;
      const dlPool = [
        ...(Array.isArray(target.downloads) ? target.downloads : []),
        ...(Array.isArray(target.downloadLinks) ? target.downloadLinks : []),
        ...(Array.isArray(target.downloadButtons) ? target.downloadButtons : []),
        ...(Array.isArray(obj.downloads) ? obj.downloads : []),
        ...(Array.isArray(obj.downloadLinks) ? obj.downloadLinks : []),
        ...(Array.isArray(obj.downloadButtons) ? obj.downloadButtons : []),
      ].filter(isDirectPlayableLink);
      if (dlPool.length > 0) {
        target.sources = dlPool;
      }
      return obj;
    };

    const hasPlayableSources = (obj: any): boolean => {
      if (!obj || typeof obj !== 'object') return false;
      const list = Array.isArray(obj.sources)
        ? obj.sources
        : Array.isArray(obj.stream?.sources)
          ? obj.stream.sources
          : [];
      return list.length > 0;
    };

    const params = new URLSearchParams({ path: itemPath, title, se: String(se), ep: String(ep) });
    let upstream = promoteDownloadsIfNeeded(
      await tryUpstreamJson('/api/movie-api/stream', params, {
        freshMs: 120_000,
        staleMs: 5 * 60_000,
        timeoutMs: 12_000,
        bypassCache,
      })
    );
    // Retry once with alternate season index (0 vs 1) if first call returned no playable streams
    if (!hasPlayableSources(upstream) && itemPath && (se === 0 || se === 1)) {
      const altSe = se === 0 ? 1 : 0;
      const altParams = new URLSearchParams({ path: itemPath, title, se: String(altSe), ep: String(ep) });
      const altUpstream = promoteDownloadsIfNeeded(
        await tryUpstreamJson('/api/movie-api/stream', altParams, {
          freshMs: 120_000,
          staleMs: 5 * 60_000,
          timeoutMs: 8000,
          bypassCache,
        })
      );
      if (hasPlayableSources(altUpstream)) {
        upstream = altUpstream;
      }
    }

    if (upstream) {
      registerMediaFromUpstreamPayload(upstream);
      const enriched = hasPlayableSources(upstream)
        ? await probeAndSortStreamSources(upstream)
        : upstream;
      probedStreamCache.set(probeCacheKey, { data: enriched, expiresAt: Date.now() + 90_000 });
      if (probedStreamCache.size > 400) {
        const oldestKey = probedStreamCache.keys().next().value;
        if (oldestKey) probedStreamCache.delete(oldestKey);
      }
      res.setHeader('Cache-Control', 'public, max-age=45, stale-while-revalidate=120');
      res.json(enriched);
      return;
    }

    // Never substitute unrelated placeholder videos across different titles
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      sources: [],
      downloads: [],
      subtitles: [],
      message: mbVipLockedOnly
        ? 'Only a VIP-locked 1080p source is currently available on the upstream server for this title.'
        : 'No working stream source available right now. Please tap Retry or check Download Links.',
    });
  });

  async function streamRegisteredDirectMp4(
    req: Request,
    res: Response,
    directUrl: string,
    wantDownload: boolean,
    filenameParam: string
  ) {
    const rangeHeader = buildCappedRangeHeader(req.headers.range, req.method, wantDownload);
    const cacheKey = `${directUrl}::${rangeHeader || 'FULL'}`;

    // Instant <1ms serve for small cached header/probe/seek-table range requests
    if (!wantDownload && req.method === 'GET' && rangeHeader) {
      const cached = mediaRangeChunkCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.status(cached.status);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader(
          'Access-Control-Expose-Headers',
          'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
        );
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Content-Length', String(cached.body.length));
        if (cached.contentRange) res.setHeader('Content-Range', cached.contentRange);
        res.setHeader('Accept-Ranges', cached.acceptRanges);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.end(cached.body);
        return;
      }
    }

    if (wantDownload) {
      req.setTimeout(0);
      res.setTimeout(0);
      res.socket?.setKeepAlive?.(true, 30_000);
      res.socket?.setNoDelay?.(true);
    }

    let clientClosed = false;
    let controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), 16_000);
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        controller.abort();
      }
    });

    const directHost = (() => {
      try {
        return new URL(directUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    const needsMovieBoxReferer =
      directHost === 'hakunaymatata.com' ||
      directHost.endsWith('.hakunaymatata.com') ||
      directHost === 'aoneroom.com' ||
      directHost.endsWith('.aoneroom.com');

    const baseReqHeaders: Record<string, string> = {
      'User-Agent': MOVIEBOX_UA,
      Accept: '*/*',
    };
    if (needsMovieBoxReferer) {
      baseReqHeaders.Referer = MOVIEBOX_PLAYER_REFERER;
    }
    const reqHeaders: Record<string, string> = { ...baseReqHeaders };
    if (rangeHeader) reqHeaders.Range = rangeHeader;

    try {
      const { response: upstreamResp } = await fetchDirectMediaWithSafeRedirects(directUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: reqHeaders,
        signal: controller.signal,
      });
      clearTimeout(connectTimer);

      const rawCt = (upstreamResp.headers.get('content-type') || '').toLowerCase();
      if (!upstreamResp.ok || rawCt.includes('text/html')) {
        if (upstreamResp.body) {
          void upstreamResp.body.cancel().catch(() => {});
        }
        res.status(upstreamResp.ok ? 502 : upstreamResp.status).json({
          ok: false,
          error: 'Stream source unavailable.',
        });
        return;
      }

      const outCt = inferMediaMimeType(
        filenameParam,
        directUrl,
        upstreamResp.headers.get('content-type') || ''
      );
      const cl = upstreamResp.headers.get('content-length');
      const cr = upstreamResp.headers.get('content-range');
      const ar = upstreamResp.headers.get('accept-ranges') || 'bytes';
      const clNum = cl ? Number(cl) : 0;

      // Cache small closed-range header/moov chunks (<= 2 MB) in memory for instant repeat probes/seeks
      if (
        !wantDownload &&
        req.method === 'GET' &&
        rangeHeader &&
        upstreamResp.body &&
        clNum > 0 &&
        clNum <= MEDIA_SMALL_RANGE_CACHE_MAX_BYTES
      ) {
        const buf = Buffer.from(await upstreamResp.arrayBuffer());
        storeMediaRangeCache(cacheKey, {
          status: upstreamResp.status,
          contentType: outCt,
          contentRange: cr,
          acceptRanges: ar,
          body: buf,
          expiresAt: Date.now() + MEDIA_SMALL_RANGE_CACHE_TTL_MS,
        });
        res.status(upstreamResp.status);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader(
          'Access-Control-Expose-Headers',
          'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
        );
        res.setHeader('Content-Type', outCt);
        res.setHeader('Content-Length', String(buf.length));
        if (cr) res.setHeader('Content-Range', cr);
        res.setHeader('Accept-Ranges', ar);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.end(buf);
        return;
      }

      res.status(upstreamResp.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
      );
      res.setHeader('Content-Type', outCt);
      if (cl) res.setHeader('Content-Length', cl);
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Accept-Ranges', ar);
      res.setHeader('Cache-Control', wantDownload ? 'no-store' : 'private, max-age=300');
      if (wantDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="${filenameParam}"`);
      }

      if (req.method === 'HEAD' || !upstreamResp.body) {
        res.end();
        return;
      }

      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      await pumpUpstreamWithAutoResume({
        initialResp: upstreamResp,
        res,
        isClientClosed: () => clientClosed,
        onControllerChange: (nextCtrl) => {
          controller = nextCtrl;
        },
        refetchRange: async (retryRange, signal) => {
          const { response } = await fetchDirectMediaWithSafeRedirects(directUrl, {
            method: 'GET',
            headers: { ...baseReqHeaders, Range: retryRange },
            signal,
          });
          return response;
        },
      });
    } catch {
      clearTimeout(connectTimer);
      if (!res.headersSent) {
        res.status(504).json({ ok: false, error: 'Stream segment timed out.' });
      } else if (!res.writableEnded && !res.destroyed) {
        res.destroy(new Error('Stream segment interrupted'));
      }
    }
  }

  // Same-origin streaming download & media proxy routes
  const handleDownloadFile = async (req: Request, res: Response) => {
    const keyParam = cleanStr(req.query.k, 1000);
    const itemPath = cleanStr(req.query.path, 200);
    const title = cleanStr(req.query.title, 200);
    const se = cleanInt(req.query.se, 0, 0, 50);
    const ep = cleanInt(req.query.ep, 1, 0, 500);
    const quality = cleanStr(req.query.quality, 24);
    const filenameParam = sanitizeDownloadFilename(cleanStr(req.query.filename, 160), `${title || 'MovieStreamBD'}.mp4`);

    if (keyParam) {
      const reg = lookupRegisteredMediaUrl(keyParam);
      if (reg) {
        await streamRegisteredDirectMp4(req, res, reg, true, filenameParam);
        return;
      }
    }

    const mbTarget = await resolveMovieBoxTarget(itemPath, title);
    if (mbTarget) {
      const mbPlay = await fetchMovieBoxStreamsAndCaptions(
        mbTarget.subjectId,
        mbTarget.detailPath,
        se,
        ep
      );
      if (mbPlay && mbPlay.sources.length > 0) {
        const picked =
          (quality && mbPlay.sources.find((s) => String(s.quality).includes(quality))) ||
          mbPlay.sources[0];
        const kMatch = String(picked?.url || '').match(/[?&]k=([^&]+)/);
        const resolvedDirect = kMatch?.[1] ? lookupRegisteredMediaUrl(decodeURIComponent(kMatch[1])) : null;
        if (resolvedDirect) {
          await streamRegisteredDirectMp4(req, res, resolvedDirect, true, filenameParam);
          return;
        }
      }
    }

    const offset = (hashStr(itemPath || title) + ep) % SAMPLE_VIDEOS.length;
    await proxyUpstreamMedia(req, res, '/api/movie-api/download-file', {
      forceAttachment: true,
      fallbackSampleUrl: SAMPLE_VIDEOS[offset],
    });
  };
  app.get('/api/movie-api/download-file', handleDownloadFile);
  app.head('/api/movie-api/download-file', handleDownloadFile);

  // Zero-dependency streaming ZIP64 series pack builder
  interface PackZipEpisodeSpec {
    number: number;
    season: number;
    label: string;
    sourceUrl: string;
  }
  interface PackZipJob {
    id: string;
    title: string;
    itemPath: string;
    season: number;
    quality: string;
    filename: string;
    episodes: PackZipEpisodeSpec[];
    createdAt: number;
  }
  const PACK_ZIP_TTL_MS = 30 * 60_000;
  const PACK_ZIP_MAX_JOBS = 200;
  const packZipJobs = new Map<string, PackZipJob>();

  const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  const crc32Update = (crc: number, buf: Uint8Array): number => {
    let c = crc ^ 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const writeZipChunk = async (res: Response, chunk: Buffer): Promise<boolean> => {
    if (res.destroyed || res.writableEnded) return false;
    const ok = res.write(chunk);
    if (!ok && !res.destroyed && !res.writableEnded) {
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off('drain', done);
          res.off('close', done);
          res.off('error', done);
          resolve();
        };
        res.once('drain', done);
        res.once('close', done);
        res.once('error', done);
      });
    }
    return !res.destroyed && !res.writableEnded;
  };

  const prunePackZipJobs = () => {
    const now = Date.now();
    for (const [id, job] of packZipJobs.entries()) {
      if (now - job.createdAt > PACK_ZIP_TTL_MS) packZipJobs.delete(id);
    }
    while (packZipJobs.size >= PACK_ZIP_MAX_JOBS) {
      const oldest = packZipJobs.keys().next().value;
      if (!oldest) break;
      packZipJobs.delete(oldest);
    }
  };

  const sanitizeZipEntryExt = (rawUrl: string, rawCt: string, fallback = 'mp4'): string => {
    const urlMatch = rawUrl.match(/\.(mkv|webm|mov|avi|m4v|mp4)(?:$|\?)/i);
    if (urlMatch?.[1]) return urlMatch[1].toLowerCase();
    const ct = rawCt.toLowerCase();
    if (ct.includes('matroska')) return 'mkv';
    if (ct.includes('webm')) return 'webm';
    if (ct.includes('quicktime')) return 'mov';
    if (ct.includes('msvideo')) return 'avi';
    return fallback;
  };

  const sanitizeZipBaseName = (raw: string, fallback: string): string => {
    const cleaned = String(raw || '')
      .replace(/[\r\n"/\\;:*?<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    return cleaned || fallback;
  };

  const resolveEpisodeDownloadTarget = async (
    job: PackZipJob,
    ep: PackZipEpisodeSpec
  ): Promise<string | null> => {
    const raw = String(ep.sourceUrl || '').trim();
    if (raw) {
      try {
        const u = raw.startsWith('http://') || raw.startsWith('https://')
          ? new URL(raw)
          : new URL(raw, 'http://localhost');
        const k = u.searchParams.get('k');
        if (k) {
          const reg = lookupRegisteredMediaUrl(k);
          if (reg && isSafePublicHttpsUrl(reg)) return reg;
        }
        const t = u.searchParams.get('t');
        if (t) {
          if (u.pathname.includes('/api/mlbd/go')) {
            const resolved = await resolveMlbdTokenUrl(t);
            if (resolved && isSafePublicHttpsUrl(resolved)) return resolved;
          } else {
            const fromServer = resolveDirectMediaFromToken(t);
            if (fromServer && isSafePublicHttpsUrl(fromServer)) return fromServer;
            const fromMlbd = await resolveMlbdTokenUrl(t);
            if (fromMlbd && isSafePublicHttpsUrl(fromMlbd)) return fromMlbd;
          }
        }
        if (raw.startsWith('https://')) {
          const parsed = isSafePublicHttpsUrl(raw);
          if (parsed && isAllowedDirectMediaHost(parsed.hostname)) {
            return parsed.toString();
          }
        }
      } catch {
        // fall through to MovieBox lookup
      }
    }

    if (job.itemPath || job.title) {
      try {
        const mbTarget = await resolveMovieBoxTarget(job.itemPath, job.title);
        if (mbTarget) {
          const mbPlay = await fetchMovieBoxStreamsAndCaptions(
            mbTarget.subjectId,
            mbTarget.detailPath,
            ep.season || 0,
            ep.number || 1
          );
          if (mbPlay && mbPlay.sources.length > 0) {
            const qDigits = job.quality.replace(/[^0-9]/g, '');
            const picked =
              (qDigits && mbPlay.sources.find((s) => String(s.quality || '').includes(qDigits))) ||
              mbPlay.sources[0];
            const kMatch = String(picked?.url || '').match(/[?&]k=([^&]+)/);
            const resolvedDirect = kMatch?.[1]
              ? lookupRegisteredMediaUrl(decodeURIComponent(kMatch[1]))
              : null;
            if (resolvedDirect && isSafePublicHttpsUrl(resolvedDirect)) {
              return resolvedDirect;
            }
          }
        }
      } catch {
        // ignore
      }
    }
    return null;
  };

  app.post('/api/movie-api/prepare-pack-zip', (req: Request, res: Response) => {
    prunePackZipJobs();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const title = cleanStr(body.title, 160) || 'MovieStreamBD Series';
    const itemPath = cleanStr(body.path, 220);
    const season = cleanInt(body.season, 0, 0, 50);
    const quality = cleanStr(body.quality, 24) || 'HD';
    const rawEpisodes = Array.isArray(body.episodes) ? body.episodes : [];
    const episodes: PackZipEpisodeSpec[] = rawEpisodes
      .slice(0, 120)
      .map((entry, idx): PackZipEpisodeSpec | null => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const epNum = cleanInt(obj.number, idx + 1, 1, 9999);
        const epSe = cleanInt(obj.season, season, 0, 50);
        const label = cleanStr(obj.label, 80) || `Episode ${epNum}`;
        const sourceUrl = cleanStr(obj.sourceUrl, 12_000);
        return { number: epNum, season: epSe, label, sourceUrl };
      })
      .filter((x): x is PackZipEpisodeSpec => Boolean(x));

    if (episodes.length === 0) {
      res.status(400).json({ ok: false, error: 'No episodes provided for ZIP pack.' });
      return;
    }

    const baseTitle = sanitizeZipBaseName(title, 'MovieStreamBD-Series');
    const seasonTag = season > 0 ? ` - S${String(season).padStart(2, '0')}` : ' - Complete Pack';
    const qTag = quality ? ` - ${quality.replace(/\s+/g, '-')}` : '';
    const filename = sanitizeDownloadFilename(`${baseTitle}${seasonTag}${qTag}.zip`, 'MovieStreamBD-Pack.zip');

    const id = crypto.randomBytes(16).toString('base64url');
    packZipJobs.set(id, {
      id,
      title: baseTitle,
      itemPath,
      season,
      quality,
      filename,
      episodes,
      createdAt: Date.now(),
    });

    res.json({
      ok: true,
      id,
      filename,
      episodeCount: episodes.length,
      zipUrl: `/api/movie-api/download-pack-zip?id=${encodeURIComponent(id)}`,
    });
  });

  const handleDownloadPackZip = async (req: Request, res: Response) => {
    const id = cleanStr(req.query.id, 64);
    const job = id ? packZipJobs.get(id) : undefined;
    if (!job || Date.now() - job.createdAt > PACK_ZIP_TTL_MS) {
      res.status(404).json({ ok: false, error: 'ZIP pack link expired. Please prepare the pack again.' });
      return;
    }

    const safeFilename = job.filename.toLowerCase().endsWith('.zip')
      ? job.filename
      : `${job.filename}.zip`;

    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('Accept-Ranges', 'none');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).end();
      return;
    }

    req.setTimeout(0);
    res.setTimeout(0);
    res.socket?.setKeepAlive?.(true, 30_000);
    res.socket?.setNoDelay?.(true);

    let clientClosed = false;
    let activeCtrl: AbortController | null = null;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        activeCtrl?.abort();
      }
    });

    interface ZipCdEntry {
      nameBuf: Buffer;
      crc32: number;
      size: bigint;
      offset: bigint;
      isZip64: boolean;
    }
    const cdEntries: ZipCdEntry[] = [];
    const missingLines: string[] = [];
    let archiveOffset = 0n;
    let headersFlushed = false;

    const ensureZipHeaders = () => {
      if (headersFlushed) return;
      headersFlushed = true;
      res.status(200);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('Accept-Ranges', 'none');
      res.setHeader('Cache-Control', 'no-store');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
    };

    const writeLocalEntry = async (
      entryName: string,
      resp: globalThis.Response | null,
      inMemBody?: Buffer
    ): Promise<boolean> => {
      const nameBuf = Buffer.from(entryName, 'utf8');
      const offset = archiveOffset;
      const clNum = resp ? Number(resp.headers.get('content-length') || 0) : inMemBody?.length || 0;
      const useZip64Entry = Number.isFinite(clNum) && clNum >= 0xffffffff;
      const versionNeeded = useZip64Entry ? 45 : 20;

      const extraBuf = useZip64Entry ? Buffer.alloc(20) : Buffer.alloc(0);
      if (useZip64Entry) {
        extraBuf.writeUInt16LE(0x0001, 0);
        extraBuf.writeUInt16LE(16, 2);
        // uncomp & comp sizes unknown upfront in streaming data-descriptor mode
      }

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
      lfh.writeUInt16LE(versionNeeded, 4);
      lfh.writeUInt16LE(0x0808, 6); // UTF-8 + data descriptor
      lfh.writeUInt16LE(0, 8); // STORE (method 0)
      lfh.writeUInt16LE(0, 10); // mod time
      lfh.writeUInt16LE(0x5a21, 12); // mod date
      lfh.writeUInt32LE(0, 14); // crc32 (in descriptor)
      lfh.writeUInt32LE(useZip64Entry ? 0xffffffff : 0, 18); // comp size
      lfh.writeUInt32LE(useZip64Entry ? 0xffffffff : 0, 22); // uncomp size
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(extraBuf.length, 28);

      if (!(await writeZipChunk(res, lfh))) return false;
      if (!(await writeZipChunk(res, nameBuf))) return false;
      if (extraBuf.length > 0 && !(await writeZipChunk(res, extraBuf))) return false;
      archiveOffset += BigInt(lfh.length + nameBuf.length + extraBuf.length);

      let crc = 0;
      let size = 0n;

      if (inMemBody) {
        crc = crc32Update(crc, inMemBody);
        size = BigInt(inMemBody.length);
        if (inMemBody.length > 0 && !(await writeZipChunk(res, inMemBody))) return false;
      } else if (resp?.body) {
        const reader = resp.body.getReader();
        try {
          while (true) {
            if (clientClosed || res.destroyed || res.writableEnded) {
              void reader.cancel().catch(() => {});
              return false;
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
              crc = crc32Update(crc, chunk);
              size += BigInt(chunk.length);
              if (!(await writeZipChunk(res, chunk))) {
                void reader.cancel().catch(() => {});
                return false;
              }
            }
          }
        } finally {
          void reader.cancel().catch(() => {});
        }
      }

      archiveOffset += size;
      const actualZip64 = useZip64Entry || size >= 0xffffffffn;
      const dd = Buffer.alloc(useZip64Entry ? 24 : 16);
      dd.writeUInt32LE(0x08074b50, 0); // PK\x07\x08
      dd.writeUInt32LE(crc >>> 0, 4);
      if (useZip64Entry) {
        dd.writeBigUInt64LE(size, 8);
        dd.writeBigUInt64LE(size, 16);
      } else {
        dd.writeUInt32LE(Number(size & 0xffffffffn), 8);
        dd.writeUInt32LE(Number(size & 0xffffffffn), 12);
      }
      if (!(await writeZipChunk(res, dd))) return false;
      archiveOffset += BigInt(dd.length);

      cdEntries.push({
        nameBuf,
        crc32: crc >>> 0,
        size,
        offset,
        isZip64: actualZip64 || offset >= 0xffffffffn,
      });
      return true;
    };

    const usedNames = new Set<string>();
    const makeUniqueName = (base: string, ext: string): string => {
      let candidate = `${base}.${ext}`;
      let i = 2;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${base} (${i}).${ext}`;
        i += 1;
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    try {
      for (const ep of job.episodes) {
        if (clientClosed || res.destroyed || res.writableEnded) return;
        const seTag = ep.season > 0 ? `S${String(ep.season).padStart(2, '0')}` : '';
        const epTag = `E${String(ep.number).padStart(2, '0')}`;
        const labelShort = `${seTag}${epTag}`;

        const directUrl = await resolveEpisodeDownloadTarget(job, ep);
        if (!directUrl) {
          missingLines.push(`${labelShort} (${ep.label}) - Could not resolve download link`);
          continue;
        }

        const ctrl = new AbortController();
        activeCtrl = ctrl;
        const connectTimer = setTimeout(() => ctrl.abort(), 16_000);
        let upstreamResp: globalThis.Response | null = null;
        try {
          const parsedHost = new URL(directUrl).hostname.toLowerCase();
          const needsMbRef =
            parsedHost === 'hakunaymatata.com' ||
            parsedHost.endsWith('.hakunaymatata.com') ||
            parsedHost === 'aoneroom.com' ||
            parsedHost.endsWith('.aoneroom.com');
          const reqHeaders: Record<string, string> = {
            'User-Agent': MOVIEBOX_UA,
            Accept: '*/*',
          };
          if (needsMbRef) reqHeaders.Referer = MOVIEBOX_PLAYER_REFERER;

          const fetched = await fetchDirectMediaWithSafeRedirects(directUrl, {
            method: 'GET',
            headers: reqHeaders,
            signal: ctrl.signal,
          });
          clearTimeout(connectTimer);
          upstreamResp = fetched.response;
          const rawCt = (upstreamResp.headers.get('content-type') || '').toLowerCase();
          if (
            !upstreamResp.ok ||
            !upstreamResp.body ||
            rawCt.includes('text/html') ||
            rawCt.includes('application/json')
          ) {
            if (upstreamResp.body) void upstreamResp.body.cancel().catch(() => {});
            missingLines.push(`${labelShort} (${ep.label}) - Server unavailable (HTTP ${upstreamResp.status})`);
            continue;
          }

          ensureZipHeaders();
          const ext = sanitizeZipEntryExt(fetched.finalUrl || directUrl, rawCt, 'mp4');
          const cleanEpBase = sanitizeZipBaseName(
            `${job.title} - ${labelShort}`,
            `${job.title} - ${epTag}`
          );
          const entryName = makeUniqueName(cleanEpBase, ext);
          const ok = await writeLocalEntry(entryName, upstreamResp);
          if (!ok) return;
        } catch {
          clearTimeout(connectTimer);
          if (upstreamResp?.body) void upstreamResp.body.cancel().catch(() => {});
          missingLines.push(`${labelShort} (${ep.label}) - Network timeout or interrupted`);
        } finally {
          activeCtrl = null;
        }
      }

      if (cdEntries.length === 0) {
        if (!headersFlushed && !res.headersSent) {
          res.status(502).json({
            ok: false,
            error: 'No episodes could be downloaded right now. Please try individual episodes or another server.',
          });
        } else if (!res.writableEnded && !res.destroyed) {
          res.destroy(new Error('No episodes available for ZIP pack'));
        }
        return;
      }

      if (missingLines.length > 0) {
        const note = Buffer.from(
          [
            `${job.title} — ZIP Pack Summary`,
            `Included episodes: ${cdEntries.length}`,
            `Skipped episodes: ${missingLines.length}`,
            '',
            ...missingLines,
            '',
          ].join('\r\n'),
          'utf8'
        );
        if (!(await writeLocalEntry('MISSING_EPISODES.txt', null, note))) return;
      }

      // Central Directory
      const cdStart = archiveOffset;
      let anyZip64 = cdEntries.length >= 0xffff || cdStart >= 0xffffffffn;
      for (const entry of cdEntries) {
        const needSize64 = entry.size >= 0xffffffffn;
        const needOffset64 = entry.offset >= 0xffffffffn;
        const entryZip64 = entry.isZip64 || needSize64 || needOffset64;
        if (entryZip64) anyZip64 = true;

        const extraFields: Buffer[] = [];
        if (needSize64) {
          const b = Buffer.alloc(16);
          b.writeBigUInt64LE(entry.size, 0);
          b.writeBigUInt64LE(entry.size, 8);
          extraFields.push(b);
        }
        if (needOffset64) {
          const b = Buffer.alloc(8);
          b.writeBigUInt64LE(entry.offset, 0);
          extraFields.push(b);
        }
        let cdExtra = Buffer.alloc(0);
        if (extraFields.length > 0) {
          const body = Buffer.concat(extraFields);
          const hdr = Buffer.alloc(4);
          hdr.writeUInt16LE(0x0001, 0);
          hdr.writeUInt16LE(body.length, 2);
          cdExtra = Buffer.concat([hdr, body]);
        }

        const cdh = Buffer.alloc(46);
        cdh.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
        cdh.writeUInt16LE(45, 4); // version made by
        cdh.writeUInt16LE(entryZip64 ? 45 : 20, 6); // version needed
        cdh.writeUInt16LE(0x0808, 8); // UTF-8 + data descriptor
        cdh.writeUInt16LE(0, 10); // STORE
        cdh.writeUInt16LE(0, 12); // mod time
        cdh.writeUInt16LE(0x5a21, 14); // mod date
        cdh.writeUInt32LE(entry.crc32, 16);
        cdh.writeUInt32LE(needSize64 ? 0xffffffff : Number(entry.size), 20);
        cdh.writeUInt32LE(needSize64 ? 0xffffffff : Number(entry.size), 24);
        cdh.writeUInt16LE(entry.nameBuf.length, 28);
        cdh.writeUInt16LE(cdExtra.length, 30);
        cdh.writeUInt16LE(0, 32); // comment len
        cdh.writeUInt16LE(0, 34); // disk number
        cdh.writeUInt16LE(0, 36); // internal attrs
        cdh.writeUInt32LE(0, 38); // external attrs
        cdh.writeUInt32LE(needOffset64 ? 0xffffffff : Number(entry.offset), 42);

        if (!(await writeZipChunk(res, cdh))) return;
        if (!(await writeZipChunk(res, entry.nameBuf))) return;
        if (cdExtra.length > 0 && !(await writeZipChunk(res, cdExtra))) return;
        archiveOffset += BigInt(cdh.length + entry.nameBuf.length + cdExtra.length);
      }

      const cdSize = archiveOffset - cdStart;
      if (cdSize >= 0xffffffffn) anyZip64 = true;

      if (anyZip64) {
        const z64eocdOffset = archiveOffset;
        const z64eocd = Buffer.alloc(56);
        z64eocd.writeUInt32LE(0x06064b50, 0);
        z64eocd.writeBigUInt64LE(44n, 4);
        z64eocd.writeUInt16LE(45, 12);
        z64eocd.writeUInt16LE(45, 14);
        z64eocd.writeUInt32LE(0, 16);
        z64eocd.writeUInt32LE(0, 20);
        z64eocd.writeBigUInt64LE(BigInt(cdEntries.length), 24);
        z64eocd.writeBigUInt64LE(BigInt(cdEntries.length), 32);
        z64eocd.writeBigUInt64LE(cdSize, 40);
        z64eocd.writeBigUInt64LE(cdStart, 48);
        if (!(await writeZipChunk(res, z64eocd))) return;

        const z64loc = Buffer.alloc(20);
        z64loc.writeUInt32LE(0x07064b50, 0);
        z64loc.writeUInt32LE(0, 4);
        z64loc.writeBigUInt64LE(z64eocdOffset, 8);
        z64loc.writeUInt32LE(1, 16);
        if (!(await writeZipChunk(res, z64loc))) return;
      }

      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(cdEntries.length >= 0xffff ? 0xffff : cdEntries.length, 8);
      eocd.writeUInt16LE(cdEntries.length >= 0xffff ? 0xffff : cdEntries.length, 10);
      eocd.writeUInt32LE(cdSize >= 0xffffffffn ? 0xffffffff : Number(cdSize), 12);
      eocd.writeUInt32LE(cdStart >= 0xffffffffn ? 0xffffffff : Number(cdStart), 16);
      eocd.writeUInt16LE(0, 20);
      await writeZipChunk(res, eocd);
      if (!res.writableEnded) res.end();
    } catch {
      if (!headersFlushed && !res.headersSent) {
        res.status(502).json({ ok: false, error: 'Failed to stream ZIP pack.' });
      } else if (!res.writableEnded && !res.destroyed) {
        res.destroy(new Error('ZIP pack stream interrupted'));
      }
    }
  };
  app.get('/api/movie-api/download-pack-zip', handleDownloadPackZip);
  app.head('/api/movie-api/download-pack-zip', handleDownloadPackZip);

  const handleMlbdStream = async (req: Request, res: Response) => {
    const keyParam = cleanStr(req.query.k, 1000);
    const tokenParam = typeof req.query.t === 'string' ? req.query.t.trim().slice(0, 12_000) : '';
    const wantDownload = req.query.download === '1' || req.query.dl === '1';
    const filenameParam = sanitizeDownloadFilename(cleanStr(req.query.filename, 160));

    const directUrl = keyParam
      ? lookupRegisteredMediaUrl(keyParam)
      : tokenParam
        ? resolveDirectMediaFromToken(tokenParam)
        : null;

    if (!directUrl) {
      if (keyParam) {
        res.status(404).json({ ok: false, error: 'Stream token expired. Please reload.' });
        return;
      }
      // Unrecognized token host: delegate strictly to fixed UPSTREAM_ORIGIN with no fake sample fallback
      await proxyUpstreamMedia(req, res, '/api/mlbd-stream.mp4');
      return;
    }

    await streamRegisteredDirectMp4(req, res, directUrl, wantDownload, filenameParam);
  };
  app.get('/api/mlbd-stream.mp4', handleMlbdStream);
  app.head('/api/mlbd-stream.mp4', handleMlbdStream);

  const handleCinepulseMedia = async (req: Request, res: Response) => {
    await proxyUpstreamMedia(req, res, '/api/cinepulse-media');
  };
  app.get('/api/cinepulse-media', handleCinepulseMedia);
  app.head('/api/cinepulse-media', handleCinepulseMedia);

  app.get('/api/mlbd-hls.m3u8', async (req: Request, res: Response) => {
    const keyParam = cleanStr(req.query.k, 1000);
    const tokenParam = typeof req.query.t === 'string' ? req.query.t.trim().slice(0, 12_000) : '';
    const isSubHint = req.query.sub === '1';

    const directUrl = keyParam
      ? lookupRegisteredMediaUrl(keyParam)
      : tokenParam
        ? resolveDirectMediaFromToken(tokenParam)
        : null;

    const isSubtitleUrl =
      isSubHint ||
      Boolean(directUrl && /\/vsub\/|\/vseg\/|\.vtt(?:\?|$)/i.test(directUrl));

    const candidates: Array<{ url: string; withUpstreamRef: boolean }> = [];
    if (directUrl) {
      candidates.push({ url: directUrl, withUpstreamRef: false });
    }
    if (tokenParam) {
      const fallbackParams = new URLSearchParams({ t: tokenParam });
      candidates.push({
        url: new URL(`/api/mlbd-hls.m3u8?${fallbackParams.toString()}`, UPSTREAM_ORIGIN).toString(),
        withUpstreamRef: true,
      });
    }

    if (candidates.length === 0) {
      if (isSubtitleUrl) {
        res.status(200).setHeader('Content-Type', 'text/vtt; charset=utf-8');
        res.send('WEBVTT\n\n');
        return;
      }
      res.status(404).json({ ok: false, error: 'HLS playlist token missing or expired.' });
      return;
    }

    for (const candidate of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
        };
        if (candidate.withUpstreamRef) {
          headers.Referer = `${UPSTREAM_ORIGIN}/`;
          headers.Origin = UPSTREAM_ORIGIN;
        }
        const { response: resp, finalUrl } = await fetchDirectMediaWithSafeRedirects(candidate.url, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) continue;

        const bodyText = await resp.text();
        const trimmedStart = bodyText.replace(/^\uFEFF/, '').trimStart();

        if (trimmedStart.startsWith('WEBVTT')) {
          res.status(200);
          res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.send(bodyText);
          return;
        }

        if (trimmedStart.startsWith('#EXTM3U')) {
          if (trimmedStart.includes('#EXT-X-ERROR:')) continue;
          const filteredMaster = await filterWorkingMasterHls(
            trimmedStart,
            finalUrl,
            candidate.withUpstreamRef
          );
          if (!filteredMaster) continue;
          const rewritten = rewriteHlsPlaylist(filteredMaster, finalUrl);
          res.status(200);
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Cache-Control', 'private, max-age=120');
          res.send(rewritten);
          return;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    if (isSubtitleUrl) {
      res.status(200).setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.send('WEBVTT\n\n');
      return;
    }
    res.status(502).json({ ok: false, error: 'HLS playlist unavailable.' });
  });

  function rewriteSportsPlaylistUri(rawUri: string, baseUrl: string, kind: 'playlist' | 'segment' | 'auto'): string {
    const trimmed = rawUri.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return trimmed;
    let absUrl: string;
    try {
      absUrl = new URL(trimmed, baseUrl).toString().replace(/^http:\/\//i, 'https://');
    } catch {
      return trimmed;
    }
    const key = registerMediaUrl(absUrl);
    if (!key) return trimmed;
    const low = absUrl.toLowerCase().split(/[?#]/)[0];
    const isM3u8 = kind === 'playlist' || low.endsWith('.m3u8');
    return isM3u8
      ? `/api/sports-hls/playlist.m3u8?k=${encodeURIComponent(key)}`
      : `/api/sports-hls/seg?k=${encodeURIComponent(key)}`;
  }

  function rewriteSportsHlsPlaylist(text: string, baseUrl: string): string {
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    let prevWasStreamInf = false;
    let prevWasInf = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        out.push(line);
        continue;
      }
      if (trimmed.startsWith('#')) {
        prevWasStreamInf = trimmed.startsWith('#EXT-X-STREAM-INF:');
        prevWasInf = trimmed.startsWith('#EXTINF:');
        if (trimmed.includes('URI="')) {
          const isMap = trimmed.startsWith('#EXT-X-MAP:');
          const isKey = trimmed.startsWith('#EXT-X-KEY:');
          const isMedia = trimmed.startsWith('#EXT-X-MEDIA:');
          out.push(
            line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
              const kind = isMap || isKey ? 'segment' : isMedia ? 'playlist' : 'auto';
              return `URI="${rewriteSportsPlaylistUri(uri, baseUrl, kind)}"`;
            })
          );
        } else {
          out.push(line);
        }
        continue;
      }
      const kind = prevWasStreamInf ? 'playlist' : prevWasInf ? 'segment' : 'auto';
      prevWasStreamInf = false;
      prevWasInf = false;
      out.push(rewriteSportsPlaylistUri(trimmed, baseUrl, kind));
    }
    return out.join('\n');
  }

  async function handleSportsHlsProxy(req: Request, res: Response) {
    const keyParam = cleanStr(req.query.k, 1000);
    const rawU = typeof req.query.u === 'string' ? req.query.u.trim().slice(0, 4000) : '';
    let targetUrl: string | null = keyParam ? lookupRegisteredMediaUrl(keyParam) : null;

    if (!targetUrl && rawU) {
      const parsed = isSafePublicHttpsUrl(rawU.replace(/^http:\/\//i, 'https://'));
      if (parsed && (isAllowedSportsHlsHost(parsed.hostname) || isAllowedDirectMediaHost(parsed.hostname))) {
        targetUrl = stripSensitiveUrlParams(parsed);
        registerMediaUrl(targetUrl);
      }
    }

    if (!targetUrl) {
      res.status(400).json({ ok: false, error: 'Missing or disallowed sports stream URL.' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const headers: Record<string, string> = {
        'User-Agent': MOVIEBOX_UA,
        Referer: 'https://aisports.mobi/',
        Origin: 'https://aisports.mobi',
        Accept: '*/*',
      };
      const rangeHeader = sanitizeRangeHeader(req.headers.range);
      if (rangeHeader) headers.Range = rangeHeader;

      const { response: upstreamResp, finalUrl } = await fetchDirectMediaWithSafeRedirects(targetUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!upstreamResp.ok) {
        if (upstreamResp.body) void upstreamResp.body.cancel().catch(() => {});
        res.status(upstreamResp.status).json({ ok: false, error: 'Sports feed temporarily unavailable.' });
        return;
      }

      const ct = (upstreamResp.headers.get('content-type') || '').toLowerCase();
      const subPath = String(req.path || '').toLowerCase();
      const looksLikePlaylist =
        subPath.includes('.m3u8') ||
        subPath.includes('playlist') ||
        ct.includes('mpegurl') ||
        targetUrl.toLowerCase().split(/[?#]/)[0].endsWith('.m3u8');

      if (looksLikePlaylist) {
        const text = await upstreamResp.text();
        const trimmedStart = text.replace(/^\uFEFF/, '').trimStart();
        if (!trimmedStart.startsWith('#EXTM3U')) {
          res.status(502).json({ ok: false, error: 'Invalid sports HLS playlist.' });
          return;
        }
        const rewritten = rewriteSportsHlsPlaylist(trimmedStart, finalUrl);
        res.status(200);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, max-age=5');
        res.send(rewritten);
        return;
      }

      res.status(upstreamResp.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      res.setHeader('Content-Type', upstreamResp.headers.get('content-type') || 'video/mp2t');
      const cl = upstreamResp.headers.get('content-length');
      if (cl) res.setHeader('Content-Length', cl);
      const cr = upstreamResp.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Accept-Ranges', upstreamResp.headers.get('accept-ranges') || 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=30');

      if (req.method === 'HEAD' || !upstreamResp.body) {
        res.end();
        return;
      }
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const segStream = Readable.fromWeb(upstreamResp.body as unknown as NodeWebReadableStream);
      segStream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => {
        if (!res.writableEnded && !segStream.destroyed) segStream.destroy();
      });
      res.on('error', () => {
        if (!segStream.destroyed) segStream.destroy();
      });
      segStream.pipe(res);
    } catch {
      clearTimeout(timer);
      if (!res.headersSent) {
        res.status(504).json({ ok: false, error: 'Sports stream timed out.' });
      }
    }
  }

  app.get('/api/sports-hls', handleSportsHlsProxy);
  app.get('/api/sports-hls.m3u8', handleSportsHlsProxy);
  app.get('/api/sports-hls/{*splat}', handleSportsHlsProxy);

  app.get('/api/moviebox-image/:filename', async (req: Request, res: Response) => {
    const fname = String(req.params.filename || '').trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(fname) || fname.includes('..')) {
      res.status(400).end();
      return;
    }
    await proxyUpstreamMedia(req, res, `/api/moviebox-image/${fname}`, {
      cacheHeader: 'public, max-age=86400, stale-while-revalidate=604800',
    });
  });

  app.get('/api/moviebox-subtitle/:filename', async (req: Request, res: Response) => {
    const fname = String(req.params.filename || '').trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(fname) || fname.includes('..')) {
      res.status(400).end();
      return;
    }
    const keyParam = cleanStr(req.query.k, 1000);
    const tokenParam = typeof req.query.t === 'string' ? req.query.t.trim().slice(0, 12_000) : '';
    const directUrl = keyParam
      ? lookupRegisteredMediaUrl(keyParam)
      : tokenParam
        ? resolveDirectMediaFromToken(tokenParam)
        : null;
    if (directUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const { response: resp } = await fetchDirectMediaWithSafeRedirects(directUrl, {
          method: 'GET',
          headers: {
            'User-Agent': MOVIEBOX_UA,
            Referer: MOVIEBOX_PLAYER_REFERER,
            Accept: '*/*',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (resp.ok) {
          const text = await resp.text();
          if (text.trim()) {
            res.status(200);
            res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            res.send(srtToWebVtt(text));
            return;
          }
        }
      } catch {
        clearTimeout(timer);
      }
    }
    await proxyUpstreamMedia(req, res, `/api/moviebox-subtitle/${fname}`);
  });

  app.get('/api/movie-api/related', async (req: Request, res: Response) => {
    const itemPath = cleanStr(req.query.path, 200);
    const subjectId = cleanStr(req.query.subjectId || req.query.id, 60);
    const qTitle = cleanStr(req.query.title, 180);
    const qGenre = cleanStr(req.query.genre, 160);
    const qType = cleanStr(req.query.type, 40).toLowerCase();
    const qLang = cleanStr(req.query.language, 80);
    const qCountry = cleanStr(req.query.country, 80);
    const qAdult = req.query.adult === '1';
    const safe = req.query.safe === '1';

    const archived =
      (itemPath ? ARCHIVE_BY_PATH.get(itemPath) : undefined) ||
      (subjectId ? ARCHIVE_ITEMS.find((i) => i.subjectId === subjectId || i.id === subjectId) : undefined);
    const refTitle = decodeHtmlEntities(qTitle || archived?.title || '');
    const refGenre = (qGenre || archived?.genre || '').toLowerCase();
    const refType = (qType || archived?.type || '').toLowerCase();
    const refLang = (qLang || archived?.language || archived?.audioLanguage || '').toLowerCase();
    const refCountry = (qCountry || archived?.country || '').toLowerCase();
    const refIsAdult = Boolean(archived?.isAdult || qAdult || /18plus/i.test(itemPath) || ADULT_RE.test(`${refTitle} ${refGenre}`));
    const refIsAnime = Boolean(archived?.isAnime || /anime/i.test(`${refGenre} ${itemPath}`));
    const refCanon = refTitle ? canonicalVideoKey(refTitle) : '';

    const STOPWORDS = new Set([
      'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'part', 'season', 'episode',
      'movie', 'series', 'film', 'full', 'hindi', 'bangla', 'bengali', 'english', 'dual', 'audio',
      'dubbed', 'dub', 'web', 'bluray', 'webdl', 'hd', 'uncut', 'unrated', 'hot', 'new', 'vol',
    ]);
    const extractTokens = (raw: string): string[] =>
      decodeHtmlEntities(raw)
        .toLowerCase()
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

    const refTokens = new Set(extractTokens(refTitle));
    const refGenres = new Set(
      refGenre
        .split(/[,/|·]+/)
        .map((g) => g.trim())
        .filter(Boolean)
    );
    const refLangTokens = new Set(
      refLang
        .split(/[,/|·–[\]\s]+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 3 && l !== 'original' && l !== 'dual' && l !== 'audio')
    );

    const mbTarget = await resolveMovieBoxTarget(itemPath, qTitle, subjectId);
    const mbRecPromise =
      mbTarget && !refIsAdult
        ? mbFetchCached(
            `/wefeed-h5api-bff/subject/detail-rec?subjectId=${encodeURIComponent(mbTarget.subjectId)}&page=1&perPage=18`,
            { method: 'GET', freshMs: 180_000, staleMs: 20 * 60_000, timeoutMs: 6500 }
          )
        : Promise.resolve(null);

    const searchWords = [...refTokens].slice(0, 2).join(' ');
    const [mbRecData, upstreamAdult] = await Promise.all([
      mbRecPromise,
      refIsAdult && !safe
        ? tryUpstreamJson(
            '/api/movie-api/catalog',
            new URLSearchParams({ category: '/adult18plus', page: '1' }),
            { freshMs: 180_000, staleMs: 20 * 60_000, timeoutMs: 5000 }
          )
        : Promise.resolve(null),
    ]);

    const mbRecItems: NormalizedMedia[] = (Array.isArray(mbRecData?.items) ? mbRecData.items : [])
      .map((s: any) => normalizeMovieBoxSubject(s))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
    if (mbRecItems.length >= 4 && !refIsAdult) {
      const filteredRec = mbRecItems.filter((c: NormalizedMedia) => !safe || !c.isAdult).slice(0, 14);
      if (filteredRec.length > 0) {
        res.json({ ok: true, items: filteredRec });
        return;
      }
    }

    const mbSearchRes =
      !refIsAdult && searchWords.length >= 3
        ? await fetchMovieBoxSearchList(searchWords, 1, 16, 0)
        : { items: [] as NormalizedMedia[] };

    const pool = filterBySafe(ARCHIVE_ITEMS, safe);
    const candidates: Array<Record<string, any>> = [
      ...mbRecItems,
      ...mbSearchRes.items,
      ...(extractUpstreamList(upstreamAdult) as Array<Record<string, any>>),
      ...pool,
    ];

    const exclude = new Set<string>();
    if (itemPath) exclude.add(itemPath.toLowerCase());
    if (refTitle) exclude.add(exactTitleKey(refTitle));
    if (refCanon) exclude.add(refCanon);

    const dedupedCandidates = dedupeMediaList(candidates, exclude);

    const scored = dedupedCandidates
      .map((cand) => {
        const cTitle = decodeHtmlEntities(String(cand.title || cand.name || ''));
        const cGenre = String(cand.genre || '').toLowerCase();
        const cType = String(cand.type || cand.mediaType || '').toLowerCase();
        const cLang = String(cand.language || cand.audioLanguage || '').toLowerCase();
        const cCountry = String(cand.country || '').toLowerCase();
        const cPath = String(cand.path || '');
        const cIsAdult = Boolean(cand.isAdult || /18plus/i.test(cPath) || ADULT_RE.test(`${cTitle} ${cGenre}`));
        const cIsAnime = Boolean(cand.isAnime || /anime/i.test(`${cGenre} ${cPath}`));

        if (refIsAdult && !cIsAdult) return { cand, score: -100 };
        if (!refIsAdult && cIsAdult) return { cand, score: -100 };

        let score = 0;

        // Strong match on title / franchise keywords
        const cTokens = extractTokens(cTitle);
        let titleHits = 0;
        for (const tok of cTokens) {
          if (refTokens.has(tok)) titleHits++;
        }
        score += titleHits * 45;

        // Genre overlap
        for (const g of refGenres) {
          if (cGenre.includes(g)) score += 20;
        }

        // Adult-to-adult or anime-to-anime affinity
        if (refIsAdult && cIsAdult) score += 28;
        if (refIsAnime && cIsAnime) score += 25;

        // Media type, country, language, platform affinity
        if (refType && cType && refType === cType) score += 12;
        if (refCountry && cCountry && refCountry === cCountry) score += 12;
        for (const lt of refLangTokens) {
          if (cLang.includes(lt) || cTitle.toLowerCase().includes(lt)) {
            score += 10;
            break;
          }
        }
        if (archived?.platform && cand.platform && archived.platform === cand.platform) score += 6;
        if (archived?.categories?.length && Array.isArray(cand.categories)) {
          const sharedCats = cand.categories.filter((c: string) => archived.categories.includes(c)).length;
          score += Math.min(18, sharedCats * 6);
        }

        const views = Number(cand.views || 0);
        if (views > 0) score += Math.min(4, Math.log10(views + 1));

        return { cand, score };
      })
      .filter((entry) => entry.score >= 12)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14)
      .map((entry) => entry.cand);

    const finalItems =
      scored.length > 0
        ? scored
        : dedupedCandidates
            .filter((c) => Boolean(c.isAdult) === refIsAdult)
            .slice(0, 12);

    res.json({ ok: true, items: finalItems });
  });

  app.get('/api/movie-api/comments', async (req: Request, res: Response) => {
    const itemPath = cleanStr(req.query.path, 200);
    const qTitle = cleanStr(req.query.title, 180);
    const subjectId = cleanStr(req.query.subjectId || req.query.id, 60);
    const mbTarget = await resolveMovieBoxTarget(itemPath, qTitle, subjectId);
    if (mbTarget) {
      const postData = await mbFetchCached(
        `/wefeed-h5api-bff/post/list/subject?id=${encodeURIComponent(mbTarget.subjectId)}&page=0&perPage=20`,
        { method: 'GET', freshMs: 120_000, staleMs: 10 * 60_000, timeoutMs: 6500 }
      );
      const posts = Array.isArray(postData?.items) ? postData.items : [];
      const comments = posts
        .filter((p: any) => p && (p.content || p.title))
        .map((p: any) => ({
          userName: decodeHtmlEntities(String(p.user?.nickname || p.userName || 'Viewer')),
          content: decodeHtmlEntities(String(p.content || p.title || '')).trim(),
          createdAt: p.createdAt ? new Date(Number(p.createdAt)).toLocaleDateString() : 'Recently',
        }));
      if (comments.length > 0) {
        res.json({ ok: true, comments });
        return;
      }
    }

    res.json({
      ok: true,
      comments: [
        { userName: 'Rafiqul', content: 'Great pacing and crisp picture quality!', createdAt: '2 hours ago' },
        { userName: 'Tasnim', content: 'Loved the soundtrack and Hindi dub clarity.', createdAt: 'Yesterday' },
      ],
    });
  });

  // Endpoint #15: Actor / Director Filmography
  app.get('/api/movie-api/staff', async (req: Request, res: Response) => {
    const staffId = cleanStr(req.query.staffId, 60);
    const page = cleanInt(req.query.page, 1, 1, 100);
    if (!staffId) {
      res.json({ ok: true, items: [], staff: null });
      return;
    }
    const [listData, infoData] = await Promise.all([
      mbFetchCached(
        `/wefeed-h5api-bff/staff/subject-list?perPage=24&page=${page}&staffId=${encodeURIComponent(staffId)}`,
        { method: 'GET', freshMs: 300_000, staleMs: 30 * 60_000 }
      ),
      mbFetchCached(
        `/wefeed-h5api-bff/staff/staff-related?staffId=${encodeURIComponent(staffId)}`,
        { method: 'GET', freshMs: 300_000, staleMs: 30 * 60_000 }
      ),
    ]);
    const rawItems = Array.isArray(listData?.items) ? listData.items : Array.isArray(listData?.subjectList) ? listData.subjectList : [];
    const items = rawItems
      .map((s: any) => normalizeMovieBoxSubject(s))
      .filter((x: NormalizedMedia | null): x is NormalizedMedia => x !== null);
    res.json({ ok: true, items, staff: infoData || null });
  });

  app.get('/api/movie-api/reels', async (req: Request, res: Response) => {
    const type = cleanStr(req.query.type, 20) || 'all';
    const page = cleanInt(req.query.page, 1, 1, 50);
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const safe = req.query.safe === '1';

    const mbItems: any[] = [];
    if (type !== 'shorttv') {
      const tr = await mbFetchCached(
        `/wefeed-h5api-bff/subject/trending?page=${page}&perPage=24`,
        { lang, freshMs: 180_000, staleMs: 20 * 60_000 }
      );
      const list = Array.isArray(tr?.subjectList) ? tr.subjectList : [];
      for (const s of list) {
        if (!s?.trailer?.videoAddress?.url) continue;
        const norm = normalizeMovieBoxSubject(s);
        if (!norm || (safe && norm.isAdult)) continue;
        const key = registerMediaUrl(String(s.trailer.videoAddress.url));
        if (!key) continue;
        mbItems.push({
          id: `reel-${norm.subjectId}`,
          subjectId: norm.subjectId,
          path: norm.path,
          title: `${norm.title} — Trailer`,
          reelType: 'trailer',
          playUrl: `/api/mlbd-stream.mp4?k=${encodeURIComponent(key)}`,
          poster: String(s.trailer.cover?.url || norm.poster),
          durationSec: Number(s.trailer.videoAddress.duration || 30),
          year: norm.year,
          rating: norm.rating || '8.0',
          genre: norm.genre,
          season: norm.type === 'series' ? 1 : 0,
          episode: 1,
          description: `Official Trailer · ${norm.genre}`,
        });
      }
    }
    if (type !== 'trailers') {
      const stv = await fetchMovieBoxFilterList({ page, perPage: 12, channelId: 7, sort: 'Hottest' }, lang);
      for (const item of stv.items) {
        if (!item.hasResource || !item.poster) continue;
        if (safe && item.isAdult) continue;
        mbItems.push({
          id: `stv-${item.subjectId}`,
          subjectId: item.subjectId,
          path: item.path,
          title: `${item.title} — Short Drama`,
          reelType: 'shorttv',
          playUrl: '',
          poster: item.poster,
          durationSec: 60,
          year: item.year,
          rating: item.rating || '8.2',
          genre: item.genre,
          season: 1,
          episode: 1,
          description: `ShortTV · ${item.genre}`,
        });
      }
    }

    if (mbItems.length > 0) {
      res.json({ ok: true, items: mbItems.slice(0, 16), hasMore: page < 5 });
      return;
    }

    const filtered =
      type === 'trailers'
        ? ARCHIVE_REELS.filter((r) => r.reelType === 'trailer')
        : type === 'shorttv'
          ? ARCHIVE_REELS.filter((r) => r.reelType === 'shorttv')
          : ARCHIVE_REELS;
    const pageSize = 8;
    const start = (page - 1) * pageSize;
    const slice = filtered.slice(start, start + pageSize);
    res.json({
      ok: true,
      items: slice,
      hasMore: start + pageSize < filtered.length,
    });
  });

  app.get('/api/movie-api/sports', async (req: Request, res: Response) => {
    const leagueId = cleanStr(req.query.leagueId, 60);
    const isAllLeague =
      !leagueId ||
      leagueId === '0' ||
      leagueId.toLowerCase() === 'all' ||
      leagueId.toLowerCase() === 'all leagues';

    const directMatches = await fetchDirectSportsMatches(isAllLeague ? '' : leagueId);
    if (directMatches.length > 0) {
      res.json({ ok: true, matches: directMatches, channels: directMatches, hasMore: false });
      return;
    }

    const params = new URLSearchParams();
    if (!isAllLeague) params.set('leagueId', leagueId);
    const upstream = await tryUpstreamJson('/api/movie-api/sports', params, {
      freshMs: 30_000,
      staleMs: 90_000,
      timeoutMs: 6000,
    });
    if (upstream) {
      res.json(upstream);
      return;
    }
    res.json({ ok: true, matches: [], channels: [], hasMore: false });
  });

  const handleSportsLeagues = async (_req: Request, res: Response) => {
    const directLeagues = await fetchDirectSportsLeagues();
    if (directLeagues.length > 0) {
      res.json({ ok: true, leagues: [{ id: '0', name: 'All' }, ...directLeagues] });
      return;
    }
    const upstream = await tryUpstreamJson('/api/movie-api/sports/leagues', undefined, {
      freshMs: 120_000,
      staleMs: 10 * 60_000,
      timeoutMs: 6000,
    });
    if (upstream) {
      res.json(upstream);
      return;
    }
    res.json({ ok: true, leagues: [{ id: '0', name: 'All' }] });
  };
  app.get('/api/movie-api/sports/leagues', handleSportsLeagues);
  app.get('/api/movie-api/sports-leagues', handleSportsLeagues);

  const releaseTrackerMap = new Map<
    string,
    { item: NormalizedMedia; discoveredAt: number; coverUploadMs: number; detectedLive: boolean }
  >();
  const seededReleaseFeeds = new Set<string>();
  const seenBaselineReleaseKeys = new Set<string>();

  function isEligibleNewReleaseItem(item: NormalizedMedia, now: number): {
    eligible: boolean;
    coverUploadMs: number;
    freshWithin48h: boolean;
  } {
    if (!item || !item.title) return { eligible: false, coverUploadMs: 0, freshWithin48h: false };
    if (item.hasResource === false || item.isUpcoming) {
      return { eligible: false, coverUploadMs: 0, freshWithin48h: false };
    }
    const sType = mbSubjectTypeByPath.get(item.path);
    if (typeof sType === 'number' && ![1, 2, 6, 7].includes(sType)) {
      return { eligible: false, coverUploadMs: 0, freshWithin48h: false };
    }
    if (/\bIt['’]s Showtime\b/i.test(item.title)) {
      return { eligible: false, coverUploadMs: 0, freshWithin48h: false };
    }

    const coverUploadMs = mbCoverUploadMsByPath.get(item.path) || 0;
    const freshWithin48h =
      coverUploadMs > 0 &&
      now - coverUploadMs <= 48 * 3600_000 &&
      coverUploadMs <= now + 24 * 3600_000;

    const releaseTs = item.releaseDate ? Date.parse(item.releaseDate) : NaN;
    const releaseNotFarFuture = !Number.isFinite(releaseTs) || releaseTs <= now + 7 * DAY_MS;
    const currentYear = new Date(now).getUTCFullYear();
    const numericYear = Number(item.year || 0);
    const recentCatalogYear = !Number.isFinite(numericYear) || numericYear === 0 || numericYear >= currentYear - 1;

    const eligible = freshWithin48h && releaseNotFarFuture && recentCatalogYear;
    return { eligible, coverUploadMs, freshWithin48h };
  }

  function recordDiscoveredReleases(items: NormalizedMedia[], feedKey = 'default'): void {
    if (!Array.isArray(items) || items.length === 0) return;
    const now = Date.now();
    const isBaselineForFeed = !seededReleaseFeeds.has(feedKey);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !item.title) continue;
      const key = (
        item.id && /^\d{4,}$/.test(item.id) ? item.id : item.path || exactTitleKey(item.title)
      ).toLowerCase();
      if (!key) continue;

      const check = isEligibleNewReleaseItem(item, now);
      const alreadySeenBefore = seenBaselineReleaseKeys.has(key) || releaseTrackerMap.has(key);

      if (isBaselineForFeed) {
        seenBaselineReleaseKeys.add(key);
        if (seenBaselineReleaseKeys.size > 1500) {
          const oldestSeen = seenBaselineReleaseKeys.values().next().value;
          if (oldestSeen !== undefined) seenBaselineReleaseKeys.delete(oldestSeen);
        }
      }

      if (!releaseTrackerMap.has(key)) {
        const detectedLive =
          !isBaselineForFeed &&
          !alreadySeenBefore &&
          item.hasResource !== false &&
          !item.isUpcoming &&
          (mbSubjectTypeByPath.get(item.path) === undefined ||
            [1, 2, 6, 7].includes(mbSubjectTypeByPath.get(item.path)!)) &&
          !/\bIt['’]s Showtime\b/i.test(item.title) &&
          (check.coverUploadMs === 0 || now - check.coverUploadMs <= 72 * 3600_000);

        if (detectedLive || check.eligible) {
          releaseTrackerMap.set(key, {
            item,
            discoveredAt: detectedLive ? now : Math.min(now, check.coverUploadMs),
            coverUploadMs: check.coverUploadMs,
            detectedLive,
          });
        }
      } else {
        const existing = releaseTrackerMap.get(key)!;
        existing.item = item;
        if (check.coverUploadMs > 0) existing.coverUploadMs = check.coverUploadMs;
      }

      seenBaselineReleaseKeys.add(key);
    }

    if (isBaselineForFeed) {
      seededReleaseFeeds.add(feedKey);
    }

    if (releaseTrackerMap.size > 160) {
      const sorted = [...releaseTrackerMap.entries()].sort(
        (a, b) => b[1].discoveredAt - a[1].discoveredAt
      );
      releaseTrackerMap.clear();
      for (const [k, v] of sorted.slice(0, 120)) {
        releaseTrackerMap.set(k, v);
      }
    }
  }

  function rankUpdatesByRealRecency(
    items: NormalizedMedia[],
    now: number,
    limit = 24
  ): NormalizedMedia[] {
    if (!Array.isArray(items) || items.length === 0) return [];
    const currentYear = new Date(now).getUTCFullYear();
    const maxAllowedFutureMs = now + 24 * 3600_000;
    const freshCoverCutoffMs = now - 72 * 3600_000;

    type Scored = {
      item: NormalizedMedia;
      effectiveMs: number;
      clampedReleaseMs: number;
      recentYear: number;
      isMovie: boolean;
    };

    const scored: Scored[] = [];
    for (const item of items) {
      if (!item || !item.title || item.hasResource === false || item.isUpcoming) continue;
      const key = (
        item.id && /^\d{4,}$/.test(item.id) ? item.id : item.path || exactTitleKey(item.title)
      ).toLowerCase();
      const rawCoverMs = mbCoverUploadMsByPath.get(item.path) || 0;
      const coverMs = rawCoverMs > 0 && rawCoverMs <= maxAllowedFutureMs ? Math.min(rawCoverMs, now) : 0;
      const tracked = key ? releaseTrackerMap.get(key) : undefined;
      const discoveredMs = tracked?.detectedLive ? Math.min(tracked.discoveredAt, now) : 0;
      const releaseTs = item.releaseDate ? Date.parse(item.releaseDate) : NaN;
      const isFutureRelease = Number.isFinite(releaseTs) && releaseTs > maxAllowedFutureMs;
      const hasFreshUpload = coverMs >= freshCoverCutoffMs || discoveredMs >= freshCoverCutoffMs;

      // Skip future-dated upstream titles unless they were genuinely uploaded/discovered recently.
      if (isFutureRelease && !hasFreshUpload) continue;

      const clampedReleaseMs =
        Number.isFinite(releaseTs) && !isFutureRelease ? Math.min(releaseTs, now) : 0;
      const effectiveMs = Math.max(coverMs, discoveredMs, clampedReleaseMs);
      const numericYear = Number(item.year || 0);
      const recentYear =
        !isFutureRelease && Number.isFinite(numericYear) && numericYear >= currentYear - 1 ? 1 : 0;

      scored.push({
        item:
          effectiveMs > 0 && (isFutureRelease || effectiveMs > item.uploadedAtMs)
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
        Math.floor(b.effectiveMs / DAY_MS) - Math.floor(a.effectiveMs / DAY_MS) ||
        b.recentYear - a.recentYear ||
        b.clampedReleaseMs - a.clampedReleaseMs ||
        b.effectiveMs - a.effectiveMs
    );

    const movies = scored.filter((s) => s.isMovie).map((s) => s.item);
    const others = scored.filter((s) => !s.isMovie).map((s) => s.item);
    const mixed: NormalizedMedia[] = [];
    let mi = 0;
    let oi = 0;
    while (mixed.length < limit && (mi < movies.length || oi < others.length)) {
      if (mi < movies.length) mixed.push(movies[mi++]);
      if (mixed.length < limit && oi < others.length) mixed.push(others[oi++]);
    }
    return mixed.length > 0 ? mixed : items.slice(0, limit);
  }

  app.get('/api/notifications', async (req: Request, res: Response) => {
    const safe = req.query.safe === '1';
    const lang = cleanStr(req.query.lang, 10) || 'en';
    const forceRefresh = req.query.refresh === '1';

    const [upstream, moviesP1, moviesP2, seriesP1, shortDramasP1, animeP1] = await Promise.all([
      tryUpstreamJson('/api/notifications', undefined, {
        freshMs: 60_000,
        staleMs: 5 * 60_000,
        timeoutMs: 4000,
        bypassCache: forceRefresh,
      }).catch(() => null),
      fetchMovieBoxFilterList(
        { page: 1, perPage: 24, channelId: 1, sort: 'Latest' },
        lang,
        forceRefresh
      ).catch(() => ({ items: [], totalCount: 0, hasMore: false })),
      fetchMovieBoxFilterList(
        { page: 2, perPage: 24, channelId: 1, sort: 'Latest' },
        lang,
        forceRefresh
      ).catch(() => ({ items: [], totalCount: 0, hasMore: false })),
      fetchMovieBoxFilterList(
        { page: 1, perPage: 24, channelId: 2, sort: 'Latest' },
        lang,
        forceRefresh
      ).catch(() => ({ items: [], totalCount: 0, hasMore: false })),
      fetchMovieBoxFilterList(
        { page: 1, perPage: 16, channelId: 7, sort: 'Latest' },
        lang,
        forceRefresh
      ).catch(() => ({ items: [], totalCount: 0, hasMore: false })),
      fetchMovieBoxFilterList(
        { page: 1, perPage: 12, channelId: 6, sort: 'Latest' },
        lang,
        forceRefresh
      ).catch(() => ({ items: [], totalCount: 0, hasMore: false })),
    ]);

    const livePool = dedupeMediaList(
      [
        ...moviesP1.items,
        ...moviesP2.items,
        ...seriesP1.items,
        ...shortDramasP1.items,
        ...animeP1.items,
      ].filter((item) => !safe || !item.isAdult)
    );
    if (livePool.length > 0) {
      recordDiscoveredReleases(livePool, 'notifications_live');
    }

    const now = Date.now();
    const fresh48hMs = 48 * 3600_000;
    const newBadgeThresholdMs = 24 * 3600_000;

    const trackedLive = [...releaseTrackerMap.values()]
      .filter((entry) => {
        if (safe && entry.item.isAdult) return false;
        if (entry.detectedLive) {
          return now - entry.discoveredAt <= fresh48hMs;
        }
        return (
          entry.coverUploadMs > 0 &&
          now - entry.coverUploadMs <= fresh48hMs &&
          entry.coverUploadMs <= now + 24 * 3600_000
        );
      })
      .sort((a, b) => {
        const tsA = a.detectedLive ? a.discoveredAt : a.coverUploadMs;
        const tsB = b.detectedLive ? b.discoveredAt : b.coverUploadMs;
        if (tsB !== tsA) return tsB - tsA;
        return (b.item.uploadedAtMs || 0) - (a.item.uploadedAtMs || 0);
      })
      .slice(0, 20)
      .map((entry) => {
        const item = entry.item;
        const typeLabel = item.typeBadge || (item.type === 'series' ? 'Drama' : 'Movie');
        const langLabel = item.language || item.audioLanguage || 'Multi';
        const parts = [`New ${typeLabel}`, langLabel, item.year].filter(Boolean);
        const displayTs = entry.detectedLive
          ? entry.discoveredAt
          : Math.min(now, entry.coverUploadMs);
        const isBrandNew =
          (entry.detectedLive && now - entry.discoveredAt <= 12 * 3600_000) ||
          (entry.coverUploadMs > 0 && now - entry.coverUploadMs <= newBadgeThresholdMs);
        return {
          id: item.id || item.path,
          type: 'RELEASE',
          title: item.title,
          message: `${parts.join(' · ')}${item.episodePill ? ` · ${item.episodePill}` : ''}`,
          path: item.path,
          poster: item.poster,
          quality: item.quality || 'HD',
          rating: item.rating || '',
          createdAt: displayTs,
          isNew: isBrandNew,
        };
      });

    const upstreamItems: Array<Record<string, unknown>> = Array.isArray(upstream?.notifications)
      ? upstream.notifications
      : [];

    const mappedUpstream = upstreamItems
      .filter((n) => {
        if (!n || typeof n !== 'object' || typeof n.title !== 'string') return false;
        const ts = Number(n.createdAt || 0);
        return ts > 0 && now - ts <= fresh48hMs && ts <= now + 24 * 3600_000;
      })
      .map((n) => ({
        id: String(n.id || n.path || n.title),
        type: String(n.type || 'RELEASE'),
        title: decodeHtmlEntities(String(n.title || '')),
        message: decodeHtmlEntities(String(n.message || 'New release added')),
        path: String(n.path || ''),
        poster: String(n.poster || ''),
        quality: String(n.quality || 'HD'),
        rating: String(n.rating || ''),
        createdAt: Number(n.createdAt),
        isNew: Boolean(n.isNew) || now - Number(n.createdAt) <= newBadgeThresholdMs,
      }));

    const seenNotif = new Set<string>();
    const combined: Array<Record<string, unknown>> = [];
    for (const entry of [...trackedLive, ...mappedUpstream]) {
      const k = String(entry.id || entry.path || entry.title).toLowerCase();
      if (!k || seenNotif.has(k)) continue;
      seenNotif.add(k);
      combined.push(entry);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      notifications: combined.slice(0, 20),
    });
  });

  app.post('/api/requests', async (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const title = cleanStr((body as Record<string, unknown>).title, 180);
    const rawType = cleanStr((body as Record<string, unknown>).type, 20).toUpperCase();
    const type = rawType === 'SERIES' || rawType === 'ANIME' ? rawType : 'MOVIE';
    const language = cleanStr((body as Record<string, unknown>).language, 60) || 'Any';
    const notes = cleanStr((body as Record<string, unknown>).notes, 500);

    if (title.length < 2) {
      res.status(400).json({ ok: false, error: 'Title must be at least 2 characters.' });
      return;
    }

    let forwarded = false;
    if (Date.now() >= upstreamUnhealthyUntil) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      try {
        const up = await fetch(`${UPSTREAM_ORIGIN}/api/requests`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Referer: `${UPSTREAM_ORIGIN}/`,
            Origin: UPSTREAM_ORIGIN,
          },
          body: JSON.stringify({ title, type, language, notes }),
          signal: controller.signal,
        });
        forwarded = up.ok;
      } catch {
        forwarded = false;
      } finally {
        clearTimeout(timer);
      }
    }

    const record = {
      id: `req-${Date.now()}`,
      title,
      type,
      language,
      notes,
      createdAt: Date.now(),
    };
    storedRequests.unshift(record);
    if (storedRequests.length > 200) storedRequests.length = 200;

    res.json({ ok: true, forwarded, status: forwarded ? 'SENT' : 'QUEUED', request: record });
  });

  let githubStatsCache: {
    repoSlug: string;
    expiresAt: number;
    payload: {
      githubRepo: string;
      latestTag: string;
      version: string;
      buildNumber: number;
      apkUrl: string;
      windowsSetupUrl: string;
      windowsPortableUrl: string;
      linuxAppImageUrl: string;
      linuxDebUrl: string;
      releaseNotes: string;
      hasUpdate: boolean;
      totalApkDownloads: number;
      latestApkDownloads: number;
      releaseBreakdown: Array<{ tag: string; downloads: number; publishedAt: string }>;
    } | null;
    reason?: string;
  } | null = null;

  async function loadGithubReleaseStats() {
    const rawRepo = cleanStr(
      process.env.GITHUB_PC_REPO || process.env.GITHUB_APK_REPO || 'shehabkabir394-collab/Pc-app',
      240
    )
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const primarySlug = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawRepo)
      ? rawRepo
      : 'shehabkabir394-collab/Pc-app';
    const candidateRepos = Array.from(
      new Set([primarySlug, 'shehabkabir394-collab/Pc-app'])
    );

    if (githubStatsCache && githubStatsCache.repoSlug === primarySlug && githubStatsCache.expiresAt > Date.now()) {
      return githubStatsCache;
    }

    const ghToken = cleanStr(process.env.GITHUB_TOKEN || '', 240);
    const directApkOverride = cleanStr(process.env.ANDROID_APK_URL || '', 400);
    const ghHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'MovieStreamBD-Desktop/1.0',
    };
    if (ghToken) ghHeaders.Authorization = `Bearer ${ghToken}`;

    const isDesktopAsset = (a: any) => {
      const n = typeof a?.name === 'string' ? a.name.toLowerCase() : '';
      return n.endsWith('.exe') || n.endsWith('.appimage') || n.endsWith('.deb');
    };
    const isDesktopTag = (rawTag: string) => {
      const t = rawTag.toLowerCase();
      return t === 'pc-latest' || t.startsWith('pc-v') || t.startsWith('desktop-v');
    };
    const parseDesktopBuild = (tagOrVer: string): number => {
      const clean = cleanStr(tagOrVer, 60);
      const match = clean.match(/-r(\d+)$/) || clean.match(/\.(\d+)$/) || clean.match(/(\d+)$/);
      return match ? parseInt(match[1], 10) || 0 : 0;
    };

    // 1) Primary source (zero REST API rate limit, strictly desktop-only):
    //    Fetch pc-latest/desktop-version.json directly with cache-busting query.
    let directManifest: Record<string, any> | null = null;
    let directManifestRepo = '';
    for (const repoSlug of candidateRepos) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      try {
        const mResp = await fetch(
          `https://github.com/${repoSlug}/releases/download/pc-latest/desktop-version.json?ts=${Date.now()}`,
          {
            headers: {
              'User-Agent': 'MovieStreamBD-Desktop/1.0',
              'Cache-Control': 'no-cache',
              Pragma: 'no-cache',
            },
            signal: controller.signal,
          }
        );
        if (mResp.ok) {
          const parsed = await mResp.json();
          if (parsed && typeof parsed === 'object') {
            directManifest = parsed as Record<string, any>;
            directManifestRepo = repoSlug;
            break;
          }
        }
      } catch {
        // continue to next repo or REST fallback
      } finally {
        clearTimeout(timer);
      }
    }

    // Build payload directly from desktop-version.json if found
    let resolvedPayload: {
      githubRepo: string;
      latestTag: string;
      version: string;
      buildNumber: number;
      apkUrl: string;
      windowsSetupUrl: string;
      windowsPortableUrl: string;
      linuxAppImageUrl: string;
      linuxDebUrl: string;
      releaseNotes: string;
      hasUpdate: boolean;
      totalApkDownloads: number;
      latestApkDownloads: number;
      releaseBreakdown: Array<{ tag: string; downloads: number; publishedAt: string }>;
    } | null = null;

    if (directManifest && directManifestRepo) {
      const mBuild = Math.floor(
        Number(directManifest.buildNumber || 0) ||
          parseDesktopBuild(String(directManifest.version || directManifest.tag || ''))
      );
      if (mBuild > 0) {
        const baseDl = `https://github.com/${directManifestRepo}/releases/download/pc-latest`;
        const resolvedVersion =
          cleanStr(directManifest.version || '', 40).replace(/^v/i, '') || `1.0.${mBuild}`;
        const rawTag = cleanStr(directManifest.tag || `pc-v${resolvedVersion}`, 60) || `pc-v${resolvedVersion}`;
        const windowsSetupUrl =
          cleanStr(directManifest.windowsSetupUrl || '', 400) || `${baseDl}/MovieStreamBD-Setup.exe`;
        const windowsPortableUrl =
          cleanStr(directManifest.windowsPortableUrl || '', 400) || `${baseDl}/MovieStreamBD-Portable.exe`;
        const linuxAppImageUrl =
          cleanStr(directManifest.linuxAppImageUrl || '', 400) || `${baseDl}/MovieStreamBD-Linux.AppImage`;
        const linuxDebUrl =
          cleanStr(directManifest.linuxDebUrl || '', 400) || `${baseDl}/MovieStreamBD-Linux.deb`;
        const rawNotes = cleanStr(directManifest.releaseNotes || '', 800);
        const releaseNotes = /android\s+apk/i.test(rawNotes)
          ? 'Unified Windows (.exe) and Linux (.AppImage / .deb) desktop release.'
          : rawNotes;
        const apkUrl =
          directApkOverride && /^https:\/\//i.test(directApkOverride) && !directApkOverride.toLowerCase().endsWith('.apk')
            ? directApkOverride
            : windowsSetupUrl;

        resolvedPayload = {
          githubRepo: directManifestRepo,
          latestTag: rawTag,
          version: resolvedVersion,
          buildNumber: mBuild,
          apkUrl,
          windowsSetupUrl,
          windowsPortableUrl,
          linuxAppImageUrl,
          linuxDebUrl,
          releaseNotes,
          hasUpdate: mBuild > APP_BUILD_NUMBER,
          totalApkDownloads: 0,
          latestApkDownloads: 0,
          releaseBreakdown: [],
        };
      }
    }

    // 2) GitHub REST API (used for download stats, and as fallback if desktop-version.json wasn't reachable).
    //    Strictly filters to releases that actually contain desktop assets (.exe/.AppImage/.deb).
    let lastReason = 'no_public_release';
    for (const repoSlug of candidateRepos) {
      if (resolvedPayload && repoSlug !== resolvedPayload.githubRepo) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      try {
        const resp = await fetch(`https://api.github.com/repos/${repoSlug}/releases?per_page=15`, {
          headers: ghHeaders,
          signal: controller.signal,
        });
        if (!resp.ok) {
          lastReason =
            resp.status === 404 || resp.status === 401 || resp.status === 403
              ? 'no_public_release'
              : 'upstream_error';
          continue;
        }
        const listRaw = await resp.json();
        const releases = Array.isArray(listRaw)
          ? listRaw.filter((r: any) => r && typeof r === 'object' && !r.draft)
          : [];

        const desktopReleases = releases.filter(
          (r: any) => Array.isArray(r?.assets) && r.assets.some(isDesktopAsset)
        );
        const latest = (desktopReleases.find((r: any) => cleanStr(r?.tag_name, 60).toLowerCase() === 'pc-latest') ||
          desktopReleases[0]) as Record<string, any> | undefined;

        let totalApkDownloads = 0;
        let latestApkDownloads = 0;
        const releaseBreakdown: Array<{ tag: string; downloads: number; publishedAt: string }> = [];

        releases.forEach((rel: any) => {
          const relTag = cleanStr(rel?.tag_name, 60);
          const relAssets = Array.isArray(rel?.assets) ? rel.assets : [];
          let relDownloads = 0;
          let hasDesktopAsset = false;
          for (const asset of relAssets) {
            if (isDesktopAsset(asset)) {
              hasDesktopAsset = true;
              const count = Number(asset.download_count || 0);
              if (Number.isFinite(count) && count > 0) {
                relDownloads += count;
              }
            }
          }
          totalApkDownloads += relDownloads;
          if (rel === latest) latestApkDownloads = relDownloads;
          if (relTag && (hasDesktopAsset || isDesktopTag(relTag))) {
            releaseBreakdown.push({
              tag: relTag,
              downloads: relDownloads,
              publishedAt: cleanStr(rel?.published_at || rel?.created_at || '', 40),
            });
          }
        });

        // If we already got the authoritative payload from desktop-version.json, enrich it with stats and return.
        if (resolvedPayload) {
          resolvedPayload = {
            ...resolvedPayload,
            totalApkDownloads,
            latestApkDownloads,
            releaseBreakdown: releaseBreakdown.slice(0, 8),
          };
          githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 60_000, payload: resolvedPayload };
          return githubStatsCache;
        }

        const tag = latest ? cleanStr(latest.tag_name, 60) : '';
        if (!latest || !tag) {
          lastReason = 'no_public_release';
          continue;
        }

        // Check unified desktop-version.json manifest attached to pc-latest (or latest desktop release)
        const manifestRelease =
          desktopReleases.find((r: any) => cleanStr(r?.tag_name, 60).toLowerCase() === 'pc-latest') || latest;
        const manifestAsset = (Array.isArray(manifestRelease?.assets) ? manifestRelease.assets : []).find(
          (a: any) => typeof a?.name === 'string' && a.name.toLowerCase() === 'desktop-version.json'
        );
        let manifestData: Record<string, any> | null = null;
        if (
          typeof manifestAsset?.browser_download_url === 'string' &&
          manifestAsset.browser_download_url.startsWith('https://')
        ) {
          try {
            const mResp = await fetch(`${manifestAsset.browser_download_url}?ts=${Date.now()}`, {
              headers: { 'User-Agent': 'MovieStreamBD-Desktop/1.0', 'Cache-Control': 'no-cache' },
              signal: controller.signal,
            });
            if (mResp.ok) {
              const parsed = await mResp.json();
              if (parsed && typeof parsed === 'object') manifestData = parsed;
            }
          } catch {
            // fall back to release metadata
          }
        }

        const tagBuildNumber = parseDesktopBuild(tag);
        const manifestBuildNumber = Number(manifestData?.buildNumber || 0);
        const buildNumber =
          Number.isFinite(manifestBuildNumber) && manifestBuildNumber > 0
            ? Math.floor(manifestBuildNumber)
            : tagBuildNumber;
        const resolvedTag = cleanStr(manifestData?.tag || tag, 60) || tag;
        const resolvedVersion =
          cleanStr(manifestData?.version || '', 40).replace(/^v/i, '') ||
          (buildNumber > 0 ? `1.0.${buildNumber}` : resolvedTag.replace(/^(?:pc-|desktop-)?v/i, ''));

        const latestAssets = Array.isArray(latest.assets) ? latest.assets : [];
        const findAssetUrl = (predicate: (name: string) => boolean) => {
          const found = latestAssets.find(
            (a: any) => typeof a?.name === 'string' && predicate(a.name.toLowerCase())
          );
          return typeof found?.browser_download_url === 'string' &&
            found.browser_download_url.startsWith('https://')
            ? found.browser_download_url
            : '';
        };
        const windowsSetupUrl =
          cleanStr(manifestData?.windowsSetupUrl || '', 400) ||
          findAssetUrl((n) => n.endsWith('setup.exe')) ||
          findAssetUrl((n) => n.endsWith('.exe'));
        const windowsPortableUrl =
          cleanStr(manifestData?.windowsPortableUrl || '', 400) ||
          findAssetUrl((n) => n.includes('portable') && n.endsWith('.exe'));
        const linuxAppImageUrl =
          cleanStr(manifestData?.linuxAppImageUrl || '', 400) ||
          findAssetUrl((n) => n.endsWith('.appimage'));
        const linuxDebUrl =
          cleanStr(manifestData?.linuxDebUrl || '', 400) ||
          findAssetUrl((n) => n.endsWith('.deb'));

        const apkUrl =
          directApkOverride && /^https:\/\//i.test(directApkOverride) && !directApkOverride.toLowerCase().endsWith('.apk')
            ? directApkOverride
            : windowsSetupUrl ||
              `https://github.com/${repoSlug}/releases/tag/${encodeURIComponent(resolvedTag)}`;

        const rawNotes = cleanStr(manifestData?.releaseNotes || latest.body, 800);
        const releaseNotes = /android\s+apk/i.test(rawNotes)
          ? 'Unified Windows (.exe) and Linux (.AppImage / .deb) desktop release.'
          : rawNotes;

        const payload = {
          githubRepo: repoSlug,
          latestTag: resolvedTag,
          version: resolvedVersion,
          buildNumber,
          apkUrl,
          windowsSetupUrl,
          windowsPortableUrl,
          linuxAppImageUrl,
          linuxDebUrl,
          releaseNotes,
          hasUpdate: buildNumber > APP_BUILD_NUMBER,
          totalApkDownloads,
          latestApkDownloads,
          releaseBreakdown: releaseBreakdown.slice(0, 8),
        };
        githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 60_000, payload };
        return githubStatsCache;
      } catch {
        lastReason = 'network_error';
      } finally {
        clearTimeout(timer);
      }
    }

    // If directManifest succeeded even though REST API failed/was rate-limited, return it cleanly!
    if (resolvedPayload) {
      githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 60_000, payload: resolvedPayload };
      return githubStatsCache;
    }

    // 3) Zero-rate-limit Atom feed fallback: ONLY match dedicated desktop tags (pc-v* / desktop-v*),
    //    NEVER match generic v1.0.x tags which belong to Android APK releases!
    for (const repoSlug of candidateRepos) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      try {
        const atomResp = await fetch(`https://github.com/${repoSlug}/releases.atom`, {
          headers: {
            Accept: 'application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
            'User-Agent': 'MovieStreamBD-Desktop/1.0',
          },
          signal: controller.signal,
        });
        if (!atomResp.ok) continue;
        const xml = await atomResp.text();
        if (!xml.includes('<entry>')) continue;
        const entries = xml.split('<entry>').slice(1).map((part) => part.split('</entry>')[0] || '');
        const entry = entries.find((e) => /\/releases\/tag\/(?:pc|desktop)-v\d+\.\d+\.\d+/i.test(e));
        if (!entry) continue;
        const linkMatch = entry.match(/\/releases\/tag\/([^"'<\s/?#]+)/i);
        const tag = linkMatch?.[1] ? decodeURIComponent(linkMatch[1].trim()) : '';
        if (!tag) continue;
        const buildNumber = parseDesktopBuild(tag);
        if (buildNumber <= 0) continue;
        const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
        const rawNotes = contentMatch
          ? decodeHtmlEntities(contentMatch[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 800)
          : '';
        const releaseNotes = /android\s+apk/i.test(rawNotes)
          ? 'Unified Windows (.exe) and Linux (.AppImage / .deb) desktop release.'
          : rawNotes;
        const baseDl = `https://github.com/${repoSlug}/releases/download/${encodeURIComponent(tag)}`;
        const apkUrl =
          directApkOverride && /^https:\/\//i.test(directApkOverride) && !directApkOverride.toLowerCase().endsWith('.apk')
            ? directApkOverride
            : `${baseDl}/MovieStreamBD-Setup.exe`;
        const payload = {
          githubRepo: repoSlug,
          latestTag: tag,
          version: `1.0.${buildNumber}`,
          buildNumber,
          apkUrl,
          windowsSetupUrl: `${baseDl}/MovieStreamBD-Setup.exe`,
          windowsPortableUrl: `${baseDl}/MovieStreamBD-Portable.exe`,
          linuxAppImageUrl: `${baseDl}/MovieStreamBD-Linux.AppImage`,
          linuxDebUrl: `${baseDl}/MovieStreamBD-Linux.deb`,
          releaseNotes,
          hasUpdate: buildNumber > APP_BUILD_NUMBER,
          totalApkDownloads: 0,
          latestApkDownloads: 0,
          releaseBreakdown: [],
        };
        githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 60_000, payload };
        return githubStatsCache;
      } catch {
        // try next candidate
      } finally {
        clearTimeout(timer);
      }
    }

    if (directApkOverride && /^https:\/\//i.test(directApkOverride) && !directApkOverride.toLowerCase().endsWith('.apk')) {
      const fallbackPayload = {
        githubRepo: primarySlug,
        latestTag: `pc-v1.0.${APP_BUILD_NUMBER}`,
        version: `1.0.${APP_BUILD_NUMBER}`,
        buildNumber: APP_BUILD_NUMBER,
        apkUrl: directApkOverride,
        windowsSetupUrl: directApkOverride,
        windowsPortableUrl: '',
        linuxAppImageUrl: '',
        linuxDebUrl: '',
        releaseNotes: '',
        hasUpdate: false,
        totalApkDownloads: 0,
        latestApkDownloads: 0,
        releaseBreakdown: [],
      };
      githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 60_000, payload: fallbackPayload };
      return githubStatsCache;
    }

    githubStatsCache = { repoSlug: primarySlug, expiresAt: Date.now() + 30_000, payload: null, reason: lastReason };
    return githubStatsCache;
  }

  app.get('/api/app-update', async (req: Request, res: Response) => {
    const result = await loadGithubReleaseStats();
    if (!result.payload) {
      res.json({ ok: false, reason: result.reason || 'no_public_release', update: null });
      return;
    }
    const rawCallerBuild = Number(req.query.build || 0);
    const callerBuild =
      Number.isFinite(rawCallerBuild) && rawCallerBuild > 0
        ? Math.floor(rawCallerBuild)
        : APP_BUILD_NUMBER;
    const { githubRepo: _hiddenRepo, ...publicPayload } = result.payload;
    res.json({
      ok: true,
      update: {
        ...publicPayload,
        hasUpdate: result.payload.buildNumber > callerBuild,
      },
    });
  });

  app.get('/api/desktop-download/:target', async (req: Request, res: Response) => {
    const target = cleanStr(String(req.params.target || ''), 40).toLowerCase();
    const assetMap: Record<string, { field: 'windowsSetupUrl' | 'windowsPortableUrl' | 'linuxDebUrl' | 'linuxAppImageUrl'; file: string }> = {
      'win-setup': { field: 'windowsSetupUrl', file: 'MovieStreamBD-Setup.exe' },
      'win-portable': { field: 'windowsPortableUrl', file: 'MovieStreamBD-Portable.exe' },
      'linux-deb': { field: 'linuxDebUrl', file: 'MovieStreamBD-Linux.deb' },
      'linux-appimage': { field: 'linuxAppImageUrl', file: 'MovieStreamBD-Linux.AppImage' },
    };
    const entry = assetMap[target];
    if (!entry) {
      res.status(404).json({ ok: false, error: 'Unknown download target' });
      return;
    }

    const result = await loadGithubReleaseStats();
    const rawRepo = cleanStr(
      process.env.GITHUB_PC_REPO || process.env.GITHUB_APK_REPO || 'shehabkabir394-collab/Pc-app',
      240
    )
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const fallbackRepo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawRepo)
      ? rawRepo
      : 'shehabkabir394-collab/Pc-app';
    const targetUrl =
      (result.payload && result.payload[entry.field]) ||
      `https://github.com/${fallbackRepo}/releases/download/pc-latest/${entry.file}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const head = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'MovieStreamBD-Desktop/1.0' },
        signal: controller.signal,
      });
      const location = head.headers.get('location');
      if (location && /^https:\/\//i.test(location)) {
        res.redirect(302, location);
        return;
      }
    } catch {
      // fall through to direct redirect
    } finally {
      clearTimeout(timer);
    }
    res.redirect(302, targetUrl);
  });

  app.get('/api/app-stats', async (_req: Request, res: Response) => {
    const result = await loadGithubReleaseStats();
    if (!result.payload) {
      res.json({
        ok: false,
        githubRepo: '',
        reason: result.reason || 'no_public_release',
        totalApkDownloads: 0,
        latestApkDownloads: 0,
        latestTag: '',
        releaseBreakdown: [],
      });
      return;
    }
    res.json({
      ok: true,
      githubRepo: '',
      totalApkDownloads: result.payload.totalApkDownloads,
      latestApkDownloads: result.payload.latestApkDownloads,
      latestTag: result.payload.latestTag,
      releaseBreakdown: result.payload.releaseBreakdown,
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(APP_ROOT, 'dist');
  const publicDir = path.resolve(APP_ROOT, 'public');

  app.get('/downloads', (_req: Request, res: Response, next) => {
    const prodFile = path.join(distDir, 'downloads.html');
    const devFile = path.join(publicDir, 'downloads.html');
    if (isProd && fs.existsSync(prodFile)) {
      res.sendFile(prodFile);
      return;
    }
    if (fs.existsSync(devFile)) {
      res.sendFile(devFile);
      return;
    }
    if (fs.existsSync(prodFile)) {
      res.sendFile(prodFile);
      return;
    }
    next();
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false, allowedHosts: true },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result?.code && result.code.includes('transport.connect(createHMRHandler(handleMessage));')) {
          res.type('application/javascript');
          res.setHeader('Cache-Control', 'no-cache');
          res.send(
            result.code
              .replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* HMR WebSocket disabled */'
              )
              .replace('throw new Error("send was called before connect");', 'return;')
              .replace('throw new Error("invoke was called before connect");', 'return;')
          );
          return;
        }
      } catch {
        // Fall through to Vite's default middleware handler
      }
      next();
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { maxAge: '1d' }));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(
      `MovieStream BD running at http://${HOST}:${PORT} (${ARCHIVE_ITEMS.length.toLocaleString()} archive titles indexed)`
    );
    // Warm hot MovieBox, Home, Hot Search & Sports caches right after startup so browsing and search are instant
    setTimeout(() => {
      void ensureMovieBoxBearerToken().then(() =>
        Promise.allSettled([
          buildHomePayload('en', false, false),
          buildHotSearchPayload(false, false),
          mbFetchCached('/wefeed-h5api-bff/filter?channelId=1', { freshMs: 600_000, staleMs: 60 * 60_000 }),
          fetchDirectSportsLeagues(),
          fetchDirectSportsMatches(''),
        ])
      );
    }, 100);
  });
  // Never kill long movie downloads after Node.js default 5-minute requestTimeout
  httpServer.requestTimeout = 0;
  httpServer.timeout = 0;
  httpServer.headersTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
