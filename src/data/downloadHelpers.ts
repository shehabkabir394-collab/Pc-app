import type { EpisodeItem, StreamSource } from '../types/media';
import { isGatewaySource, isHlsSource } from '../types/media';
import {
  formatFileSize,
  looksLikeErrorTextBytes,
  normalizeDownloadQuality,
  safeDownloadName,
  sanitizeMediaUrl,
  toUpstreamDirectUrl,
} from './contentRules';

export interface ResolvedDownloadSource {
  id: string;
  url: string;
  backupUrl: string;
  directRawUrl: string;
  filename: string;
  quality: string;
  qualityNum: number;
  provider: string;
  audioLanguage: string;
  sizeBytes: number;
  isTrailer: boolean;
  serverOk: boolean;
  serverLatencyMs: number;
  serverBps: number;
  autoFast: boolean;
  directAttachment: boolean;
  speedBadge: string;
  score: number;
}

const UNSAFE_DIRECT_HOSTS = /(?:okay-891h\.onrender\.com|hakunaymatata)/i;

function isUnsafeDirectHost(rawUrl: string): boolean {
  if (!rawUrl) return true;
  if (rawUrl.startsWith('/api/')) return false;
  try {
    const u = new URL(rawUrl, window.location.origin);
    if (UNSAFE_DIRECT_HOSTS.test(u.hostname)) return true;
    if (u.searchParams.has('api_key') || u.searchParams.has('apikey')) return true;
    return false;
  } catch {
    return true;
  }
}

function extractToken(raw: string, pathname: string, param: string): string {
  try {
    const u = new URL(raw, window.location.origin);
    if (u.pathname !== pathname) return '';
    const t = (u.searchParams.get(param) || '').trim();
    return t.length >= 6 ? t : '';
  } catch {
    return '';
  }
}

export function decorateDownloadUrl(rawUrl: string, filename: string): string {
  if (!rawUrl) return '';
  try {
    const clean = sanitizeMediaUrl(rawUrl);
    if (!clean) return '';
    const u = new URL(clean, window.location.origin);
    if (
      u.hostname === '127.0.0.1' &&
      u.port === '47821' &&
      u.pathname === '/proxy'
    ) {
      u.searchParams.set('dl', '1');
      if (filename) u.searchParams.set('filename', filename);
      return u.toString();
    }
    if (
      u.origin === window.location.origin &&
      (u.pathname === '/api/cinepulse-media' ||
        u.pathname === '/api/mlbd-stream.mp4' ||
        u.pathname === '/api/mlbd/go' ||
        u.pathname === '/api/movie-api/download-file')
    ) {
      u.searchParams.set('download', '1');
      if (filename) u.searchParams.set('filename', filename);
      return `${u.pathname}${u.search}`;
    }
    return u.origin === window.location.origin ? `${u.pathname}${u.search}` : u.href;
  } catch {
    return sanitizeMediaUrl(rawUrl);
  }
}

export function formatSpeedBadge(src: {
  serverOk?: boolean;
  serverLatencyMs?: number;
  autoFast?: boolean;
}): string {
  if (src.serverOk === false) return 'Slow/Unavailable';
  const lat = Number(src.serverLatencyMs || 0);
  if (lat > 0 && lat <= 700) return `Fast Server (${Math.round(lat)}ms)`;
  if (src.autoFast) return 'Fast Server';
  return lat > 0 ? `Server (${Math.round(lat)}ms)` : 'Direct Server';
}

function scoreSource(s: {
  serverOk: boolean;
  isTrailer: boolean;
  serverLatencyMs: number;
  serverBps: number;
  autoFast: boolean;
  directAttachment: boolean;
  qualityNum: number;
}): number {
  const hasLat = Number.isFinite(s.serverLatencyMs) && s.serverLatencyMs > 0;
  const effLat = hasLat ? s.serverLatencyMs : s.autoFast ? 250 : 500;
  const speedTier = !s.serverOk ? 0 : effLat <= 220 ? 4 : effLat <= 450 ? 3 : effLat <= 900 ? 2 : 1;
  let score = 0;
  if (s.serverOk) score += 1_000_000;
  if (!s.isTrailer) score += 200_000;
  if (s.serverOk) {
    score += speedTier * 20_000;
    score += Math.max(0, 3000 - effLat) * 4;
    score += Math.min(3000, Math.round((s.serverBps || 0) / 10_000));
    if (s.autoFast) score += 1500;
    if (s.directAttachment) score += 1200;
  }
  score += (s.qualityNum || 0) * 8;
  return score;
}

function dedupeKey(rawCandidate: string, quality: string): string {
  try {
    const u = new URL(rawCandidate, window.location.origin);
    if (u.pathname === '/api/cinepulse-media') {
      const tok = u.searchParams.get('mb') || u.searchParams.get('t') || u.pathname;
      const res = u.searchParams.get('res') || quality;
      return `cp:${tok}:${res}`;
    }
    if (u.pathname === '/api/mlbd-stream.mp4') {
      const tok = u.searchParams.get('t') || u.pathname;
      return `mlbd:${tok}`;
    }
    if (u.pathname === '/api/mlbd/go') {
      const tok = u.searchParams.get('t') || u.pathname;
      return `mlbdgo:${tok}`;
    }
    if (u.pathname === '/api/movie-api/download-file') {
      const tok =
        u.searchParams.get('mb') || u.searchParams.get('mlbd') || u.searchParams.get('cp') || '';
      const q = u.searchParams.get('quality') || quality;
      if (tok) return `df:${tok}:${q}`;
    }
    u.searchParams.delete('dl');
    u.searchParams.delete('download');
    u.searchParams.delete('filename');
    const pathPart = u.pathname.startsWith('/api/')
      ? `${u.pathname}${u.search}`
      : `${u.origin}${u.pathname}${u.search}`;
    return `${pathPart}|${quality}`;
  } catch {
    return `${quality}:${rawCandidate}`;
  }
}

/**
 * Mirrors moviestreambd.fun/js/movie-api-download.js `getSources()`:
 * - Strictly excludes HLS/m3u8 streaming-only links from MP4 download lists
 * - Extracts mlbd/cp/mb proxy tokens and routes through same-origin `/api/movie-api/download-file`
 *   so 1-click downloads start fast with Content-Disposition: attachment AND Range resume
 * - Deduplicates mirrors while letting faster live-probed sources win
 * - Sorts highest-scored (healthiest + fastest + highest quality) source first
 */
export function buildWebsiteDownloadSources(opts: {
  rawSources: StreamSource[];
  title: string;
  path: string;
  episode?: EpisodeItem | null;
  episodeIndex?: number;
}): ResolvedDownloadSource[] {
  const { rawSources, title, path, episode, episodeIndex = 0 } = opts;
  const se = episode ? episode.seasonNumber || 0 : 0;
  const epNum = episode ? episode.episodeNumber || episode.number || episodeIndex + 1 : 1;
  const epSuffix =
    episode && (se > 0 || episode.episodeNumber > 0)
      ? se > 0
        ? ` - S${String(se).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`
        : episode.kind?.toLowerCase().includes('feature')
          ? ''
          : ` - Episode ${epNum}`
      : '';
  const filenameBase = safeDownloadName(`${title}${epSuffix}`);

  const seen = new Map<string, ResolvedDownloadSource>();

  rawSources.forEach((s, idx) => {
    // Strictly exclude HLS streaming-only links as required by website download notice
    if (isHlsSource(s)) return;
    const rawDirect = sanitizeMediaUrl(s.directUrl || '');
    const rawUrl = sanitizeMediaUrl(s.downloadUrl || s.url || s.proxyUrl || '');
    const rawProxy = sanitizeMediaUrl(s.proxyUrl || (rawUrl.startsWith('/api/') ? rawUrl : ''));
    if (!rawUrl && !rawProxy && !rawDirect) return;
    if (/\.m3u8(?:$|\?)|mlbd-hls|sports-hls/i.test(`${rawUrl} ${rawProxy}`)) return;

    const qInfo = normalizeDownloadQuality(s.quality || 'HD');
    const filename = `${filenameBase} - ${qInfo.label.replace(/\s+/g, '-')}.mp4`;

    const cpToken = extractToken(rawProxy || rawUrl, '/api/cinepulse-media', 't');
    const mbToken = extractToken(rawProxy || rawUrl, '/api/cinepulse-media', 'mb');
    const mlbdToken = extractToken(rawProxy || rawUrl, '/api/mlbd-stream.mp4', 't');

    const sizeBytes = Number(s.sizeBytes || 0);
    const hasProxyToken = Boolean(mbToken || mlbdToken || cpToken);
    const downloadApiUrl = path
      ? sanitizeMediaUrl(
          `/api/movie-api/download-file?path=${encodeURIComponent(path)}&title=${encodeURIComponent(title)}&se=${encodeURIComponent(String(se))}&ep=${encodeURIComponent(String(epNum))}&quality=${encodeURIComponent(String(qInfo.num || ''))}&filename=${encodeURIComponent(filename)}${sizeBytes > 0 ? `&size=${sizeBytes}` : ''}${mbToken ? `&mb=${encodeURIComponent(mbToken)}` : ''}${mlbdToken ? `&mlbd=${encodeURIComponent(mlbdToken)}` : ''}${cpToken ? `&cp=${encodeURIComponent(cpToken)}` : ''}`
        )
      : '';

    const directCandidate =
      rawDirect && !isUnsafeDirectHost(rawDirect)
        ? rawDirect
        : !isUnsafeDirectHost(rawUrl) && /^https:\/\//i.test(rawUrl)
          ? rawUrl
          : '';

    const useDirectAttachment = Boolean(s.directAttachment && directCandidate);
    const primaryTarget = useDirectAttachment
      ? directCandidate
      : hasProxyToken && downloadApiUrl
        ? downloadApiUrl
        : rawProxy || downloadApiUrl || directCandidate || rawUrl;

    const url = decorateDownloadUrl(primaryTarget, filename);
    const backupRaw = useDirectAttachment
      ? downloadApiUrl || rawProxy
      : rawProxy && rawProxy !== primaryTarget
        ? rawProxy
        : directCandidate && directCandidate !== primaryTarget
          ? directCandidate
          : downloadApiUrl !== primaryTarget
            ? downloadApiUrl
            : '';
    const backupUrl = backupRaw ? decorateDownloadUrl(backupRaw, filename) : '';
    const directRawUrl =
      directCandidate ||
      (rawProxy ? `${window.location.origin}${decorateDownloadUrl(rawProxy, filename)}` : '') ||
      `${window.location.origin}${url}`;

    const serverOk = s.serverOk !== false;
    const serverLatencyMs = Number(s.serverLatencyMs || 0);
    const serverBps = Number(s.serverBps || 0);
    const autoFast = Boolean(s.autoFast || hasProxyToken);
    const isTrailer = Boolean(s.isTrailer);
    const computedScore = scoreSource({
      serverOk,
      isTrailer,
      serverLatencyMs,
      serverBps,
      autoFast,
      directAttachment: useDirectAttachment,
      qualityNum: qInfo.num,
    });

    const entry: ResolvedDownloadSource = {
      id: `dl_${idx}_${qInfo.num}_${mlbdToken.slice(0, 8) || cpToken.slice(0, 8) || idx}`,
      url,
      backupUrl,
      directRawUrl,
      filename,
      quality: qInfo.label,
      qualityNum: qInfo.num,
      provider: s.provider || `Direct Server ${idx + 1}`,
      audioLanguage: s.audioLanguage || '',
      sizeBytes,
      isTrailer,
      serverOk,
      serverLatencyMs,
      serverBps,
      autoFast,
      directAttachment: useDirectAttachment,
      speedBadge: formatSpeedBadge({ serverOk, serverLatencyMs, autoFast }),
      score: computedScore,
    };

    const key = dedupeKey(rawProxy || rawUrl || primaryTarget, qInfo.label);
    const existing = seen.get(key);
    if (!existing || entry.score > existing.score) {
      seen.set(key, entry);
    }
  });

  return [...seen.values()].sort((a, b) => b.score - a.score);
}

export interface MirrorDownloadLink {
  id: string;
  url: string;
  filename: string;
  title: string;
  subtitle: string;
  quality: string;
  qualityNum: number;
  provider: string;
  sizeText: string;
  audioLanguage: string;
  isGateway: boolean;
  isFast: boolean;
  score: number;
}

/**
 * Produces a clean, deduplicated list of direct MP4 and gateway (/api/go) mirror
 * download links routed straight to `https://moviestreambd.fun` (so large MP4 files
 * never get cut off by the preview proxy, and gateway mirrors open as real mirror pages).
 * Strictly excludes HLS/m3u8 streaming-only links.
 */
export function buildMirrorDownloadLinks(opts: {
  rawSources: StreamSource[];
  title: string;
  path: string;
  episode?: EpisodeItem | null;
  episodeIndex?: number;
}): MirrorDownloadLink[] {
  const { rawSources, title, episode, episodeIndex = 0 } = opts;
  const se = episode ? episode.seasonNumber || 0 : 0;
  const epNum = episode ? episode.episodeNumber || episode.number || episodeIndex + 1 : 1;
  const epSuffix =
    episode && (se > 0 || (episode.episodeNumber > 0 && episode.label?.toLowerCase() !== 'movie'))
      ? se > 0
        ? ` - S${String(se).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`
        : episode.kind?.toLowerCase().includes('feature')
          ? ''
          : ` - Episode ${epNum}`
      : '';
  const filenameBase = safeDownloadName(`${title}${epSuffix}`);

  const seen = new Map<string, MirrorDownloadLink>();
  const seenQualitySize = new Map<string, string>();

  rawSources.forEach((s, idx) => {
    if (!s || isHlsSource(s)) return;
    const candidate = sanitizeMediaUrl(s.downloadUrl || s.url || s.proxyUrl || s.directUrl || '');
    if (!candidate) return;
    if (/\.m3u8(?:$|\?)|mlbd-hls|sports-hls/i.test(candidate)) return;

    const gateway = isGatewaySource(s);
    const qInfo = normalizeDownloadQuality(s.quality || s.label || 'HD');
    const filename = `${filenameBase} - ${qInfo.label.replace(/\s+/g, '-')}.mp4`;

    let finalUrl = toUpstreamDirectUrl(candidate);
    if (!gateway) {
      try {
        const u = new URL(finalUrl);
        if (u.hostname === '127.0.0.1' && u.port === '47821' && u.pathname === '/proxy') {
          u.searchParams.set('dl', '1');
          if (!u.searchParams.get('filename')) {
            u.searchParams.set('filename', filename);
          }
          finalUrl = u.toString();
        } else if (
          (u.hostname === 'moviestreambd.fun' ||
            (typeof window !== 'undefined' && u.origin === window.location.origin)) &&
          (u.pathname === '/api/mlbd-stream.mp4' ||
            u.pathname === '/api/mlbd/go' ||
            u.pathname === '/api/cinepulse-media' ||
            u.pathname === '/api/movie-api/download-file')
        ) {
          u.searchParams.set('download', '1');
          if (!u.searchParams.get('filename')) {
            u.searchParams.set('filename', filename);
          }
          finalUrl = u.toString();
        }
      } catch {
        // keep sanitized direct URL
      }
    }

    const sizeText = (s.sizeText || '').trim() || formatFileSize(Number(s.sizeBytes || 0));
    const rawProvider =
      (s.provider || '').trim() || (gateway ? 'MovieStream BD Mirror' : 'MovieStream BD Direct MP4');
    const provider = rawProvider.replace(/movielink\s*bd(?:\.[a-z]{2,10})?/gi, 'MovieStream BD');
    const audioLanguage = (s.audioLanguage || '').trim();
    const isFast = !gateway && Boolean(s.autoFast || /direct\s*mp4|fast\s*server/i.test(provider));

    const heading = isFast ? `${qInfo.label} · FAST` : qInfo.label;
    const subParts = [
      provider,
      gateway ? 'Mirror' : 'Direct',
      sizeText,
      audioLanguage,
    ].filter(Boolean);

    const score =
      (isFast ? 100_000 : gateway ? 50_000 : 75_000) +
      (qInfo.num || 0) * 10 +
      (sizeText ? 50 : 0) -
      idx * 0.01;

    const urlKey = gateway
      ? `gw:${dedupeKey(finalUrl, qInfo.label)}`
      : `mp4:${dedupeKey(finalUrl, qInfo.label)}`;

    const qsKey = sizeText
      ? `${gateway ? 'gw' : 'mp4'}|${qInfo.label.toLowerCase()}|${sizeText.toLowerCase()}`
      : '';

    const entry: MirrorDownloadLink = {
      id: `m_${idx}_${qInfo.num}_${gateway ? 'gw' : 'mp4'}`,
      url: finalUrl,
      filename,
      title: heading,
      subtitle: subParts.join(' · '),
      quality: qInfo.label,
      qualityNum: qInfo.num,
      provider,
      sizeText,
      audioLanguage,
      isGateway: gateway,
      isFast,
      score,
    };

    if (qsKey) {
      const priorUrlKey = seenQualitySize.get(qsKey);
      if (priorUrlKey && priorUrlKey !== urlKey) {
        const prior = seen.get(priorUrlKey);
        if (prior && entry.score <= prior.score) return;
        seen.delete(priorUrlKey);
      }
      seenQualitySize.set(qsKey, urlKey);
    }

    const existing = seen.get(urlKey);
    if (!existing || entry.score > existing.score) {
      seen.set(urlKey, entry);
    }
  });

  return [...seen.values()].sort((a, b) => b.score - a.score);
}

export function buildDownloadServerHash(args: {
  token?: string;
  title: string;
  quality: string;
  sizeText?: string;
  filename: string;
  path?: string;
  poster?: string;
  fallbackMp4Url?: string;
}): string {
  const qs = new URLSearchParams();
  if (args.token) qs.set('t', args.token);
  if (args.title) qs.set('title', args.title);
  if (args.quality) qs.set('quality', args.quality);
  if (args.sizeText) qs.set('size', args.sizeText);
  if (args.filename) qs.set('filename', args.filename);
  if (args.path) qs.set('path', args.path);
  if (args.poster) qs.set('poster', args.poster);
  if (args.fallbackMp4Url) qs.set('fallback', args.fallbackMp4Url);
  return `#/download-server?${qs.toString()}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
}

export interface ChunkedProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec: number;
  chunkIndex: number;
  totalChunks: number;
}

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB resumable chunks (exact website spec)
const MAX_CHUNK_RETRIES = 3;

/**
 * 🛡 VERIFIED FULL DOWNLOAD (FALLBACK)
 * Downloads a video in verified 4 MB byte-range chunks with automatic retry per chunk,
 * HTML/JSON error-page byte detection, live speed calculation, and AbortController cancellation.
 * Falls back gracefully to a single streaming GET if the server does not return 206 Partial Content.
 */
export async function downloadVerifiedChunked(opts: {
  urls: string[];
  signal: AbortSignal;
  onProgress: (p: ChunkedProgress) => void;
}): Promise<Blob> {
  const candidates = opts.urls.filter(Boolean);
  if (candidates.length === 0) throw new Error('No downloadable source URL available.');

  let lastError = 'Download failed';
  const startedAt = performance.now();

  for (const targetUrl of candidates) {
    try {
      // Probe total size & range support via 1-byte Range request (faster & more reliable than HEAD)
      const probeResp = await fetch(targetUrl, {
        headers: { Range: 'bytes=0-1023' },
        signal: opts.signal,
      });
      if (!probeResp.ok && probeResp.status !== 206) {
        throw new Error(`Server returned HTTP ${probeResp.status}`);
      }

      const contentType = (probeResp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        throw new Error('Server returned an invalid HTML/JSON response instead of MP4.');
      }

      const contentRange = probeResp.headers.get('content-range') || '';
      const rangeMatch = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
      const totalBytes = rangeMatch
        ? Number(rangeMatch[1])
        : Number(probeResp.headers.get('content-length') || 0);

      // Verify first bytes are genuine media (not error text)
      const firstSlice = new Uint8Array(await probeResp.arrayBuffer());
      if (looksLikeErrorTextBytes(firstSlice)) {
        throw new Error('Server returned an error payload instead of video bytes.');
      }

      // If full small file returned on probe, finish immediately
      if (probeResp.status === 200 && totalBytes > 0 && firstSlice.byteLength >= totalBytes) {
        opts.onProgress({
          downloadedBytes: firstSlice.byteLength,
          totalBytes: firstSlice.byteLength,
          percent: 100,
          bytesPerSec: firstSlice.byteLength / Math.max(0.1, (performance.now() - startedAt) / 1000),
          chunkIndex: 1,
          totalChunks: 1,
        });
        return new Blob([firstSlice], { type: 'video/mp4' });
      }

      // If server supports 206 Partial Content and known totalBytes > 0, run 4 MB chunk loop
      if (probeResp.status === 206 && totalBytes > 0) {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        const totalChunks = Math.ceil(totalBytes / CHUNK_SIZE);
        let offset = 0;
        let chunkIdx = 0;

        while (offset < totalBytes) {
          if (opts.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
          const end = Math.min(totalBytes - 1, offset + CHUNK_SIZE - 1);
          let buf: Uint8Array<ArrayBuffer> | null = null;

          for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
            try {
              const r = await fetch(targetUrl, {
                headers: { Range: `bytes=${offset}-${end}` },
                signal: opts.signal,
              });
              if (r.status !== 206) {
                throw new Error(`Expected HTTP 206 for chunk, got ${r.status}`);
              }
              const chunkRange = r.headers.get('content-range') || '';
              const chunkMatch = chunkRange.match(/bytes\s+(\d+)-/i);
              if (chunkMatch && Number(chunkMatch[1]) !== offset) {
                throw new Error('Server returned mismatched byte range');
              }
              const arrBuf = await r.arrayBuffer();
              const u8 = new Uint8Array(arrBuf);
              if (u8.byteLength === 0) {
                throw new Error('Empty chunk received');
              }
              if (offset === 0 && looksLikeErrorTextBytes(u8)) {
                throw new Error('Invalid media chunk');
              }
              buf = u8;
              break;
            } catch (err: any) {
              if (err?.name === 'AbortError') throw err;
              if (attempt === MAX_CHUNK_RETRIES) throw err;
              await new Promise((res) => setTimeout(res, 450 * attempt));
            }
          }

          if (!buf) throw new Error('Chunk retry exhausted');
          chunks.push(buf);
          offset += buf.byteLength;
          chunkIdx += 1;

          const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
          opts.onProgress({
            downloadedBytes: offset,
            totalBytes,
            percent: Math.min(100, Math.round((offset / totalBytes) * 100)),
            bytesPerSec: offset / elapsed,
            chunkIndex: chunkIdx,
            totalChunks,
          });
        }

        if (offset < totalBytes) {
          throw new Error('Download incomplete before full file size');
        }
        return new Blob(chunks, { type: 'video/mp4' });
      }

      // Fallback: full streaming GET when server ignores Range header
      const fullResp = await fetch(targetUrl, { signal: opts.signal });
      if (!fullResp.ok || !fullResp.body) {
        throw new Error(`HTTP ${fullResp.status}`);
      }
      const len = Number(fullResp.headers.get('content-length') || totalBytes || 0);
      const reader = fullResp.body.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      let checkedHeader = false;
      let lastTick = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const copy = new Uint8Array(value);
          if (!checkedHeader) {
            checkedHeader = true;
            if (looksLikeErrorTextBytes(copy)) {
              throw new Error('Server returned error text instead of video.');
            }
          }
          parts.push(copy);
          received += copy.byteLength;
          const now = performance.now();
          if (now - lastTick >= 180) {
            lastTick = now;
            const elapsed = Math.max(0.1, (now - startedAt) / 1000);
            opts.onProgress({
              downloadedBytes: received,
              totalBytes: Math.max(len, received),
              percent: len > 0 ? Math.min(99, Math.round((received / len) * 100)) : 50,
              bytesPerSec: received / elapsed,
              chunkIndex: 1,
              totalChunks: 1,
            });
          }
        }
      }

      if (len > 0 && received < len) {
        throw new Error(`Download truncated (${received} / ${len} bytes)`);
      }
      if (received <= 0) {
        throw new Error('Empty download stream');
      }

      const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
      opts.onProgress({
        downloadedBytes: received,
        totalBytes: Math.max(len, received),
        percent: 100,
        bytesPerSec: received / elapsed,
        chunkIndex: 1,
        totalChunks: 1,
      });
      return new Blob(parts, { type: 'video/mp4' });
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      lastError = err?.message || 'Network error';
    }
  }

  throw new Error(lastError);
}
