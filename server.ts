import express from 'express';
import type { Request, Response } from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import * as archiverModule from 'archiver';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import type {
  AnalyzeResponse,
  AudioOutputFormat,
  AudioTrack,
  DownloadMode,
  TrackRole,
  VideoSummary,
} from './src/types.ts';

dotenv.config();

interface ZipArchiver {
  on(event: string, listener: (err?: Error) => void): this;
  pipe(dest: NodeJS.WritableStream): void;
  file(source: string, data: { name: string }): this;
  finalize(): Promise<void>;
}
const { ZipArchive } = archiverModule as unknown as {
  ZipArchive: new (options?: { zlib?: { level?: number } }) => ZipArchiver;
};

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
]);

const ALLOWED_AUDIO_FORMATS = new Set<AudioOutputFormat>(['mp3', 'm4a', 'opus', 'wav']);
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const FORMAT_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

// In-memory metadata cache (15 min TTL)
interface CacheEntry {
  data: AnalyzeResponse;
  expiresAt: number;
}
const analyzeCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 15 * 60 * 1000;

// In-memory ephemeral cookie sessions (30 min TTL, never written persistently)
interface CookieSession {
  cookies: string;
  expiresAt: number;
}
const cookieSessions = new Map<string, CookieSession>();
const COOKIE_TTL_MS = 30 * 60 * 1000;

// Ephemeral preview cache (max 20 entries in tmp)
const previewCache = new Map<string, { filePath: string; expiresAt: number }>();

let ytDlpEnsurePromise: Promise<string> | null = null;

async function ensureYtDlpBinary(): Promise<string> {
  if (ytDlpEnsurePromise) return ytDlpEnsurePromise;

  ytDlpEnsurePromise = (async () => {
    const candidates = [
      '/usr/local/bin/yt-dlp',
      '/usr/bin/yt-dlp',
      path.resolve(process.cwd(), '.cache', 'yt-dlp'),
      '/tmp/yt-dlp',
    ];

    for (const candidate of candidates) {
      try {
        await fs.promises.access(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continue
      }
    }

    const cacheDir = path.resolve(process.cwd(), '.cache');
    await fs.promises.mkdir(cacheDir, { recursive: true });
    const targetPath = path.join(cacheDir, 'yt-dlp');

    const response = await fetch(
      'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
      { redirect: 'follow' }
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch extractor binary (${response.status})`);
    }
    const arrayBuf = await response.arrayBuffer();
    await fs.promises.writeFile(targetPath, Buffer.from(arrayBuf), { mode: 0o755 });
    await fs.promises.chmod(targetPath, 0o755);
    return targetPath;
  })();

  try {
    return await ytDlpEnsurePromise;
  } catch (err) {
    ytDlpEnsurePromise = null;
    throw err;
  }
}

function extractYouTubeVideoId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    return null;
  }

  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    return id && VIDEO_ID_REGEX.test(id) ? id : null;
  }

  const vParam = parsed.searchParams.get('v');
  if (vParam && VIDEO_ID_REGEX.test(vParam)) {
    return vParam;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
    const id = segments[1];
    return VIDEO_ID_REGEX.test(id) ? id : null;
  }

  return null;
}

function getCanonicalYouTubeUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function getSessionCookies(sessionId: unknown): string | null {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const entry = cookieSessions.get(sessionId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cookieSessions.delete(sessionId);
    return null;
  }
  return entry.cookies;
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dubtrack-'));
  try {
    return await fn(tmpDir);
  } finally {
    fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function writeEphemeralCookieFile(tmpDir: string, cookies: string | null): Promise<string | null> {
  if (!cookies) return null;
  const cookiePath = path.join(tmpDir, 'cookies.txt');
  await fs.promises.writeFile(cookiePath, cookies, { mode: 0o600, encoding: 'utf8' });
  return cookiePath;
}

function normalizeToNetscapeCookies(raw: string): { netscape: string; count: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Try JSON cookie export (EditThisCookie / Cookie-Editor)
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown }).cookies)
          ? (parsed as { cookies: unknown[] }).cookies
          : null;
      if (list) {
        const lines: string[] = [];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const c = item as Record<string, unknown>;
          const domain = typeof c.domain === 'string' && c.domain ? c.domain : '.youtube.com';
          const name = typeof c.name === 'string' ? c.name : '';
          const value = typeof c.value === 'string' ? c.value : '';
          if (!name) continue;
          const flag = domain.startsWith('.') ? 'TRUE' : 'FALSE';
          const cookiePath = typeof c.path === 'string' && c.path ? c.path : '/';
          const secure = c.secure ? 'TRUE' : 'FALSE';
          const rawExp = typeof c.expirationDate === 'number' ? c.expirationDate : 1893456000;
          const expiry = Math.max(0, Math.floor(rawExp));
          lines.push(`${domain}\t${flag}\t${cookiePath}\t${secure}\t${expiry}\t${name}\t${value}`);
        }
        if (lines.length > 0) {
          return {
            netscape: `# Netscape HTTP Cookie File\n${lines.join('\n')}\n`,
            count: lines.length,
          };
        }
      }
    } catch {
      // Fall through to text parsing
    }
  }

  // 2. Try Netscape format (tab-separated or space-mangled from mobile clipboard)
  const netscapeLines: string[] = [];
  const rawLines = trimmed.split(/\r?\n/);
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) continue;

    const tabParts = line.split('\t');
    if (tabParts.length >= 7) {
      netscapeLines.push(tabParts.slice(0, 7).join('\t'));
      continue;
    }

    const spaceParts = line.split(/\s+/);
    if (
      spaceParts.length >= 6 &&
      (spaceParts[1] === 'TRUE' || spaceParts[1] === 'FALSE') &&
      (spaceParts[3] === 'TRUE' || spaceParts[3] === 'FALSE')
    ) {
      const firstSix = spaceParts.slice(0, 6);
      const val = spaceParts.slice(6).join(' ');
      netscapeLines.push([...firstSix, val].join('\t'));
    }
  }

  if (netscapeLines.length > 0) {
    return {
      netscape: `# Netscape HTTP Cookie File\n${netscapeLines.join('\n')}\n`,
      count: netscapeLines.length,
    };
  }

  // 3. Try HTTP Cookie header string (e.g., "SID=abc; HSID=def")
  const headerLines: string[] = [];
  const pairs = trimmed.replace(/^cookie:\s*/i, '').split(/;\s*|\r?\n/);
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (!name || /\s/.test(name)) continue;
    headerLines.push(`.youtube.com\tTRUE\t/\tTRUE\t1893456000\t${name}\t${value}`);
  }

  if (headerLines.length > 0) {
    return {
      netscape: `# Netscape HTTP Cookie File\n${headerLines.join('\n')}\n`,
      count: headerLines.length,
    };
  }

  return null;
}

function getDisplayLanguageNames(langCode: string): { english: string; native: string } {
  if (!langCode || langCode === 'und') {
    return { english: 'Original Audio', native: 'Default track' };
  }

  const normalized = langCode.replace(/_/g, '-');
  let english = normalized.toUpperCase();
  let native = normalized;

  try {
    const enDisplay = new Intl.DisplayNames(['en'], { type: 'language' });
    const resolvedEn = enDisplay.of(normalized);
    if (resolvedEn && resolvedEn.toLowerCase() !== normalized.toLowerCase()) {
      english = resolvedEn;
    }
  } catch {
    // fallback to normalized code
  }

  try {
    const nativeDisplay = new Intl.DisplayNames([normalized], { type: 'language' });
    const resolvedNative = nativeDisplay.of(normalized);
    if (resolvedNative) {
      native = resolvedNative;
    }
  } catch {
    native = english;
  }

  return { english, native };
}

interface RawYtFormat {
  format_id?: string;
  vcodec?: string;
  acodec?: string;
  language?: string | null;
  language_preference?: number | null;
  format_note?: string;
  ext?: string;
  abr?: number | null;
  tbr?: number | null;
  asr?: number | null;
  audio_channels?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  protocol?: string;
  height?: number | null;
}

interface RawYtInfo {
  id?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  duration?: number | null;
  thumbnail?: string;
  view_count?: number | null;
  formats?: RawYtFormat[];
}

function detectRole(fmt: RawYtFormat, hasMultipleLanguages: boolean): TrackRole {
  const note = (fmt.format_note || '').toLowerCase();
  if (note.includes('descriptive') || note.includes('description')) {
    return 'descriptive';
  }
  if (note.includes('dubbed')) {
    return 'dubbed';
  }
  if (note.includes('original') || note.includes('default')) {
    return 'original';
  }
  if (typeof fmt.language_preference === 'number' && fmt.language_preference >= 0) {
    return 'original';
  }
  return hasMultipleLanguages ? 'dubbed' : 'original';
}

function scoreAudioFormat(fmt: RawYtFormat): number {
  let score = 0;
  const proto = (fmt.protocol || '').toLowerCase();
  if (proto === 'https' || proto === 'http') score += 500;
  else if (proto.includes('m3u8')) score += 100;

  const bitrate = fmt.abr || fmt.tbr || 0;
  score += bitrate;

  const acodec = (fmt.acodec || '').toLowerCase();
  if (acodec.includes('opus')) score += 40;
  else if (acodec.includes('mp4a')) score += 30;

  // Prefer higher format IDs within the same protocol (e.g., 234 vs 233, 251 vs 250)
  const numericPrefix = parseInt((fmt.format_id || '0').split('-')[0], 10);
  if (!Number.isNaN(numericPrefix)) score += numericPrefix * 0.1;

  return score;
}

function parseAnalyzePayload(raw: RawYtInfo, videoId: string): AnalyzeResponse {
  const formats = Array.isArray(raw.formats) ? raw.formats : [];
  const audioFormats = formats.filter(
    (f) => f.format_id && f.vcodec === 'none' && f.acodec && f.acodec !== 'none'
  );

  const distinctLangs = new Set(audioFormats.map((f) => f.language || 'und'));
  const hasMultipleLanguages = distinctLangs.size > 1;

  const grouped = new Map<string, { fmt: RawYtFormat; score: number; role: TrackRole }>();

  for (const fmt of audioFormats) {
    const langCode = fmt.language || 'und';
    const role = detectRole(fmt, hasMultipleLanguages);
    const key = `${langCode}::${role}`;
    const score = scoreAudioFormat(fmt);

    const existing = grouped.get(key);
    if (!existing || score > existing.score) {
      grouped.set(key, { fmt, score, role });
    }
  }

  // If no track was marked original despite having tracks, mark the highest language_preference one as original
  const hasOriginal = Array.from(grouped.values()).some((g) => g.role === 'original');
  if (!hasOriginal && grouped.size > 0) {
    let bestKey: string | null = null;
    let bestPref = -Infinity;
    for (const [k, v] of grouped.entries()) {
      const pref = v.fmt.language_preference ?? -100;
      if (pref > bestPref) {
        bestPref = pref;
        bestKey = k;
      }
    }
    if (bestKey) {
      const target = grouped.get(bestKey)!;
      target.role = 'original';
    }
  }

  const duration = typeof raw.duration === 'number' ? raw.duration : null;

  const audioTracks: AudioTrack[] = Array.from(grouped.entries()).map(([key, { fmt, role }]) => {
    const langCode = key.split('::')[0];
    const { english, native } = getDisplayLanguageNames(langCode);
    const bitrate = fmt.abr || fmt.tbr || null;
    const approxSize =
      fmt.filesize ||
      fmt.filesize_approx ||
      (bitrate && duration ? Math.round((bitrate * 1000 * duration) / 8) : null);

    let acodecLabel = (fmt.acodec || 'AAC').toUpperCase();
    if (acodecLabel.startsWith('MP4A')) acodecLabel = 'AAC';
    else if (acodecLabel === 'UNKNOWN') acodecLabel = fmt.ext === 'mp4' ? 'AAC' : 'Audio';

    const roleLabel =
      role === 'original' ? 'Original' : role === 'descriptive' ? 'Audio Description' : 'Dubbed';

    return {
      formatId: fmt.format_id!,
      languageCode: langCode,
      languageName: english,
      nativeName: native,
      role,
      roleLabel,
      acodec: acodecLabel,
      ext: fmt.ext || 'm4a',
      abr: bitrate ? Math.round(bitrate) : null,
      asr: fmt.asr || null,
      audioChannels: fmt.audio_channels || 2,
      filesizeApprox: approxSize,
      protocol: fmt.protocol || 'https',
      formatNote: fmt.format_note || '',
    };
  });

  // Sort: original first, then alphabetical by languageName
  audioTracks.sort((a, b) => {
    if (a.role === 'original' && b.role !== 'original') return -1;
    if (a.role !== 'original' && b.role === 'original') return 1;
    return a.languageName.localeCompare(b.languageName);
  });

  const heightSet = new Set<number>();
  for (const fmt of formats) {
    if (fmt.vcodec && fmt.vcodec !== 'none' && typeof fmt.height === 'number' && fmt.height >= 240) {
      heightSet.add(fmt.height);
    }
  }
  const standardHeights = [2160, 1440, 1080, 720, 480, 360].filter((h) =>
    Array.from(heightSet).some((available) => available >= h)
  );
  const videoQualities =
    standardHeights.length > 0
      ? standardHeights
      : Array.from(heightSet).sort((a, b) => b - a).slice(0, 5);

  const video: VideoSummary = {
    id: videoId,
    url: getCanonicalYouTubeUrl(videoId),
    title: raw.title || `YouTube Video (${videoId})`,
    uploader: raw.uploader || raw.channel || 'YouTube Creator',
    duration,
    thumbnail: raw.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    viewCount: typeof raw.view_count === 'number' ? raw.view_count : null,
  };

  return {
    video,
    audioTracks,
    videoQualities,
    cached: false,
  };
}

async function fetchOEmbedFallback(videoId: string) {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      getCanonicalYouTubeUrl(videoId)
    )}&format=json`;
    const r = await fetch(oembedUrl, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return undefined;
    const data = (await r.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    return {
      title: data.title || `YouTube Video (${videoId})`,
      authorName: data.author_name || 'YouTube Creator',
      thumbnailUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  } catch {
    return undefined;
  }
}

function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*%\x00-\x1F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90) || 'youtube-audio'
  );
}

async function downloadSingleMedia(options: {
  ytDlpBin: string;
  canonicalUrl: string;
  formatId: string;
  mode: DownloadMode;
  audioFormat: AudioOutputFormat;
  videoHeight?: number;
  cookieFile: string | null;
  outDir: string;
  baseName: string;
}): Promise<{ filePath: string; filename: string; mimeType: string }> {
  const { ytDlpBin, canonicalUrl, formatId, mode, audioFormat, videoHeight, cookieFile, outDir, baseName } =
    options;

  const args: string[] = ['--no-playlist', '--no-part', '--no-warnings'];
  if (cookieFile) {
    args.push('--js-runtimes', `node:${process.execPath}`, '--cookies', cookieFile);
  }

  if (mode === 'audio') {
    args.push(
      '-f',
      `${formatId}/bestaudio`,
      '-x',
      '--audio-format',
      audioFormat,
      '--audio-quality',
      '0',
      '--embed-metadata',
      '-o',
      path.join(outDir, `${baseName}.%(ext)s`),
      canonicalUrl
    );
  } else {
    const heightLimit = videoHeight && videoHeight > 0 ? `[height<=${videoHeight}]` : '';
    const selector = `bestvideo${heightLimit}+${formatId}/bestvideo${heightLimit}+bestaudio/best${heightLimit}`;
    args.push(
      '-f',
      selector,
      '--merge-output-format',
      'mp4',
      '-o',
      path.join(outDir, `${baseName}.%(ext)s`),
      canonicalUrl
    );
  }

  await execFileAsync(ytDlpBin, args, {
    timeout: 180_000,
    maxBuffer: 10 * 1024 * 1024,
  });

  const files = await fs.promises.readdir(outDir);
  const mediaFile = files.find((f) => f.startsWith(`${baseName}.`) && !f.endsWith('.part'));
  if (!mediaFile) {
    throw new Error('Converted output file was not created');
  }

  const ext = path.extname(mediaFile).slice(1).toLowerCase();
  const mimeMap: Record<string, string> = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    opus: 'audio/opus',
    wav: 'audio/wav',
    webm: 'audio/webm',
    mp4: 'video/mp4',
  };

  return {
    filePath: path.join(outDir, mediaFile),
    filename: mediaFile,
    mimeType: mimeMap[ext] || 'application/octet-stream',
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // Pre-warm extractor binary in background so first request is instant
  void ensureYtDlpBinary().catch((err) => {
    console.warn('Pre-warm yt-dlp warning:', err instanceof Error ? err.message : err);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Store optional cookies strictly in ephemeral server memory
  app.post('/api/session/cookies', (req: Request, res: Response) => {
    const rawCookies = req.body?.cookies;
    if (typeof rawCookies !== 'string' || !rawCookies.trim()) {
      res.status(400).json({ error: 'Cookie content cannot be empty.' });
      return;
    }
    if (rawCookies.length > 250_000) {
      res.status(400).json({ error: 'Cookie payload exceeds 250 KB limit.' });
      return;
    }
    const normalized = normalizeToNetscapeCookies(rawCookies);
    if (!normalized) {
      res.status(400).json({
        error:
          'Could not recognize valid cookies. Paste a Netscape cookies.txt file, JSON cookie export, or Cookie header string.',
      });
      return;
    }

    const sessionId = crypto.randomUUID();
    cookieSessions.set(sessionId, {
      cookies: normalized.netscape,
      expiresAt: Date.now() + COOKIE_TTL_MS,
    });
    res.json({ sessionId, lineCount: normalized.count });
  });

  app.delete('/api/session/cookies/:sessionId', (req: Request, res: Response) => {
    const { sessionId } = req.params;
    if (sessionId) {
      cookieSessions.delete(sessionId);
    }
    res.json({ cleared: true });
  });

  app.post('/api/analyze', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const sessionId = req.body?.sessionId;
    const cookies = getSessionCookies(sessionId);

    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId) {
      res.status(400).json({
        error: 'Please enter a valid YouTube video URL (youtube.com/watch?v=... or youtu.be/...).',
        code: 'INVALID_URL',
      });
      return;
    }

    if (!forceRefresh && !cookies) {
      const cached = analyzeCache.get(videoId);
      if (cached && Date.now() < cached.expiresAt) {
        res.json({ ...cached.data, cached: true });
        return;
      }
    }

    try {
      const ytDlpBin = await ensureYtDlpBinary();
      const canonicalUrl = getCanonicalYouTubeUrl(videoId);

      const rawJson = await withTempDir(async (tmpDir) => {
        const cookieFile = await writeEphemeralCookieFile(tmpDir, cookies);
        const args = [
          '--dump-single-json',
          '--no-playlist',
          '--no-warnings',
          '--socket-timeout',
          '10',
        ];
        if (cookieFile) {
          args.push('--js-runtimes', `node:${process.execPath}`, '--cookies', cookieFile);
        }
        args.push(canonicalUrl);

        const { stdout } = await execFileAsync(ytDlpBin, args, {
          timeout: 24_000,
          maxBuffer: 25 * 1024 * 1024,
        });
        return JSON.parse(stdout) as RawYtInfo;
      });

      const result = parseAnalyzePayload(rawJson, videoId);
      if (!cookies) {
        analyzeCache.set(videoId, {
          data: result,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
      }

      res.json(result);
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error
          ? (err as Error & { stderr?: string }).stderr || err.message
          : 'Failed to inspect video';

      if (rawMessage.includes('Netscape format cookies file')) {
        res.status(400).json({
          error:
            'The attached session cookies were rejected as invalid Netscape format. Clear or re-upload your cookies.txt file.',
          code: 'INVALID_COOKIES',
        });
        return;
      }

      if (rawMessage.includes('Sign in to confirm') || rawMessage.includes('not a bot')) {
        const oembed = await fetchOEmbedFallback(videoId);
        res.status(403).json({
          error:
            'YouTube requested bot verification for this server request. Attach optional YouTube session cookies to extract all audio languages.',
          code: 'BOT_CHECK_REQUIRED',
          oembed,
        });
        return;
      }

      if (rawMessage.includes('Video unavailable') || rawMessage.includes('Private video')) {
        res.status(404).json({
          error: 'This YouTube video is unavailable or private.',
          code: 'UNAVAILABLE',
        });
        return;
      }

      const ytErrorLine = rawMessage
        .split(/\r?\n/)
        .find((l) => l.includes('ERROR:'))
        ?.replace(/^.*ERROR:\s*(?:\[youtube\]\s*[a-zA-Z0-9_-]+:\s*)?/, '')
        .replace(/\/tmp\/[^\s'"]+/g, 'session file')
        .trim();

      res.status(500).json({
        error: ytErrorLine || 'Unable to extract audio metadata from this YouTube link.',
        code: 'SERVER_ERROR',
      });
    }
  });

  app.get('/api/preview', async (req: Request, res: Response) => {
    const videoId = typeof req.query.videoId === 'string' ? req.query.videoId : '';
    const formatId = typeof req.query.formatId === 'string' ? req.query.formatId : '';
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    const cookies = getSessionCookies(sessionId);

    if (!VIDEO_ID_REGEX.test(videoId) || !FORMAT_ID_REGEX.test(formatId)) {
      res.status(400).json({ error: 'Invalid preview parameters' });
      return;
    }

    const cacheKey = `${videoId}::${formatId}`;
    const existing = previewCache.get(cacheKey);
    if (existing && Date.now() < existing.expiresAt && fs.existsSync(existing.filePath)) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'private, max-age=600');
      fs.createReadStream(existing.filePath).pipe(res);
      return;
    }

    try {
      const ytDlpBin = await ensureYtDlpBinary();
      const canonicalUrl = getCanonicalYouTubeUrl(videoId);

      const previewDir = path.join(os.tmpdir(), 'dubtrack-previews');
      await fs.promises.mkdir(previewDir, { recursive: true });
      const previewFile = path.join(previewDir, `${videoId}_${formatId.replace(/[^a-zA-Z0-9_-]/g, '_')}.mp3`);

      await withTempDir(async (tmpDir) => {
        const cookieFile = await writeEphemeralCookieFile(tmpDir, cookies);
        const args = ['--no-playlist', '--no-part', '--no-warnings'];
        if (cookieFile) {
          args.push('--js-runtimes', `node:${process.execPath}`, '--cookies', cookieFile);
        }
        args.push('-f', `${formatId}/bestaudio`, '-o', path.join(tmpDir, 'raw.%(ext)s'), canonicalUrl);

        await execFileAsync(ytDlpBin, args, { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 });
        const files = await fs.promises.readdir(tmpDir);
        const downloaded = files.find((f) => f.startsWith('raw.'));
        if (!downloaded) throw new Error('Audio stream unavailable');

        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            path.join(tmpDir, downloaded),
            '-t',
            '20',
            '-vn',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '128k',
            previewFile,
          ],
          { timeout: 30_000 }
        );
      });

      if (previewCache.size >= 25) {
        const oldestKey = previewCache.keys().next().value;
        if (oldestKey) {
          const old = previewCache.get(oldestKey);
          previewCache.delete(oldestKey);
          if (old) fs.promises.unlink(old.filePath).catch(() => {});
        }
      }

      previewCache.set(cacheKey, {
        filePath: previewFile,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'private, max-age=600');
      fs.createReadStream(previewFile).pipe(res);
    } catch {
      res.status(500).json({ error: 'Audio preview unavailable for this track.' });
    }
  });

  app.post('/api/download', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const formatId = typeof req.body?.formatId === 'string' ? req.body.formatId : '';
    const languageCode = typeof req.body?.languageCode === 'string' ? req.body.languageCode : 'audio';
    const title = typeof req.body?.title === 'string' ? req.body.title : 'youtube-track';
    const mode: DownloadMode = req.body?.mode === 'video' ? 'video' : 'audio';
    const audioFormat: AudioOutputFormat = ALLOWED_AUDIO_FORMATS.has(req.body?.audioFormat)
      ? req.body.audioFormat
      : 'mp3';
    const videoHeight =
      typeof req.body?.videoHeight === 'number' && req.body.videoHeight > 0
        ? Math.min(2160, Math.round(req.body.videoHeight))
        : undefined;
    const cookies = getSessionCookies(req.body?.sessionId);

    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId || !FORMAT_ID_REGEX.test(formatId)) {
      res.status(400).json({ error: 'Invalid YouTube link or audio format identifier.' });
      return;
    }

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dubtrack-dl-'));
    const cleanup = () => {
      fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
      const ytDlpBin = await ensureYtDlpBinary();
      const cookieFile = await writeEphemeralCookieFile(tmpDir, cookies);
      const safeTitle = sanitizeFilename(title);
      const safeLang = languageCode.replace(/[^a-zA-Z0-9_-]/g, '') || 'audio';
      const baseName = `${safeTitle} [${safeLang}]`;

      const result = await downloadSingleMedia({
        ytDlpBin,
        canonicalUrl: getCanonicalYouTubeUrl(videoId),
        formatId,
        mode,
        audioFormat,
        videoHeight,
        cookieFile,
        outDir: tmpDir,
        baseName,
      });

      const stat = await fs.promises.stat(result.filePath);
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`
      );

      const stream = fs.createReadStream(result.filePath);
      stream.on('close', cleanup);
      stream.on('error', cleanup);
      res.on('close', cleanup);
      stream.pipe(res);
    } catch (err: unknown) {
      cleanup();
      const msg = err instanceof Error ? err.message : 'Download failed';
      res.status(500).json({
        error: msg.includes('Sign in')
          ? 'YouTube requested verification cookies to download this track.'
          : 'Failed to process and download the selected track.',
      });
    }
  });

  app.post('/api/batch-download', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const title = typeof req.body?.title === 'string' ? req.body.title : 'youtube-tracks';
    const mode: DownloadMode = req.body?.mode === 'video' ? 'video' : 'audio';
    const audioFormat: AudioOutputFormat = ALLOWED_AUDIO_FORMATS.has(req.body?.audioFormat)
      ? req.body.audioFormat
      : 'mp3';
    const videoHeight =
      typeof req.body?.videoHeight === 'number' && req.body.videoHeight > 0
        ? Math.min(2160, Math.round(req.body.videoHeight))
        : undefined;
    const cookies = getSessionCookies(req.body?.sessionId);
    const tracksInput = Array.isArray(req.body?.tracks) ? req.body.tracks : [];

    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId || tracksInput.length === 0 || tracksInput.length > 10) {
      res.status(400).json({
        error: 'Select between 1 and 10 valid audio tracks for batch download.',
      });
      return;
    }

    const validTracks: Array<{ formatId: string; languageCode: string }> = [];
    for (const item of tracksInput) {
      if (
        item &&
        typeof item.formatId === 'string' &&
        FORMAT_ID_REGEX.test(item.formatId) &&
        typeof item.languageCode === 'string'
      ) {
        validTracks.push({
          formatId: item.formatId,
          languageCode: item.languageCode.replace(/[^a-zA-Z0-9_-]/g, '') || 'audio',
        });
      }
    }

    if (validTracks.length === 0) {
      res.status(400).json({ error: 'No valid audio tracks selected.' });
      return;
    }

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dubtrack-zip-'));
    const cleanup = () => {
      fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
      const ytDlpBin = await ensureYtDlpBinary();
      const cookieFile = await writeEphemeralCookieFile(tmpDir, cookies);
      const safeTitle = sanitizeFilename(title);
      const canonicalUrl = getCanonicalYouTubeUrl(videoId);

      const downloadedFiles: Array<{ filePath: string; filename: string }> = [];
      for (let i = 0; i < validTracks.length; i++) {
        const track = validTracks[i];
        const baseName = `${safeTitle} [${track.languageCode}-${i + 1}]`;
        const fileRes = await downloadSingleMedia({
          ytDlpBin,
          canonicalUrl,
          formatId: track.formatId,
          mode,
          audioFormat,
          videoHeight,
          cookieFile,
          outDir: tmpDir,
          baseName,
        });
        downloadedFiles.push({
          filePath: fileRes.filePath,
          filename: fileRes.filename,
        });
      }

      const archive = new ZipArchive({ zlib: { level: 5 } });
      const zipName = `${safeTitle} (${validTracks.length} languages).zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`
      );

      archive.on('error', () => {
        cleanup();
        if (!res.headersSent) res.status(500).end();
      });
      res.on('close', cleanup);

      archive.pipe(res);
      for (const file of downloadedFiles) {
        archive.file(file.filePath, { name: file.filename });
      }
      await archive.finalize();
    } catch (err: unknown) {
      cleanup();
      console.error('Batch download error:', err);
      const msg = err instanceof Error ? err.message : 'Failed to create multi-language ZIP archive.';
      if (!res.headersSent) {
        res.status(500).json({
          error: msg.includes('Sign in')
            ? 'YouTube requested verification cookies to download these tracks.'
            : 'Failed to create multi-language ZIP archive.',
        });
      }
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (!res.headersSent) {
      res.status(400).json({ error: message, code: 'SERVER_ERROR' });
    }
  });

  if (IS_PRODUCTION) {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*splat', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DubTrack server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
