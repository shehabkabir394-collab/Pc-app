import type { SubtitleCue } from '../types/media';

function parseTimestampToSeconds(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s;
    }
  }
  return NaN;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitleText(rawText: string): SubtitleCue[] {
  const normalized = (rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    // Skip WEBVTT header, NOTE, STYLE, REGION blocks
    const head = lines[0].trim().toUpperCase();
    if (
      head.startsWith('WEBVTT') ||
      head.startsWith('NOTE') ||
      head.startsWith('STYLE') ||
      head.startsWith('REGION')
    ) {
      continue;
    }

    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx < 0) continue;

    const timingLine = lines[arrowIdx];
    const [leftRaw, rightRaw] = timingLine.split('-->');
    if (!leftRaw || !rightRaw) continue;

    const startSec = parseTimestampToSeconds(leftRaw);
    const endToken = rightRaw.trim().split(/\s+/)[0] || '';
    const endSec = parseTimestampToSeconds(endToken);

    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      continue;
    }

    const bodyLines = lines.slice(arrowIdx + 1);
    const text = cleanCueText(bodyLines.join('\n'));
    if (!text) continue;

    cues.push({ startSec, endSec, text });
  }

  cues.sort((a, b) => a.startSec - b.startSec);
  return cues;
}

export function findActiveSubtitleCues(
  cues: SubtitleCue[],
  videoSec: number,
  offsetSec = 0
): string[] {
  if (!cues.length || !Number.isFinite(videoSec)) return [];
  // Positive offset delays subtitles; negative offset makes them appear earlier
  const targetSec = videoSec - offsetSec;
  if (targetSec < 0) return [];

  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startSec > targetSec) break;
    if (cue.endSec >= targetSec) {
      active.push(cue.text);
    }
  }
  return active;
}
