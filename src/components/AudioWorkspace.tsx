import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clipboard,
  Download,
  Film,
  Loader2,
  Package,
  Play,
  RefreshCw,
  Search,
  Square,
  Volume2,
} from 'lucide-react';
import type {
  AnalyzeErrorResponse,
  AnalyzeResponse,
  AudioOutputFormat,
  AudioTrack,
  DownloadMode,
} from '../types';

interface AudioWorkspaceProps {
  sessionId: string | null;
  onOpenCookiesModal: () => void;
  onClearCookies: () => void;
}

const SAMPLE_VIDEOS = [
  { label: 'Rick Astley (Original Track)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  { label: 'MrBeast (20+ Languages)', url: 'https://www.youtube.com/watch?v=0e3GPea1Tyg' },
  { label: 'Mark Rober (Multi-Dubbed)', url: 'https://www.youtube.com/watch?v=hFZFjoX2cGg' },
];

const AUDIO_FORMATS: Array<{ id: AudioOutputFormat; label: string }> = [
  { id: 'mp3', label: 'MP3' },
  { id: 'm4a', label: 'M4A' },
  { id: 'opus', label: 'OPUS' },
  { id: 'wav', label: 'WAV' },
];

function formatDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '--:--';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return 'Stream';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `~${mb.toFixed(1)} MB`;
  const kb = Math.round(bytes / 1024);
  return `~${kb} KB`;
}

function formatViews(views: number | null): string | null {
  if (!views || views <= 0) return null;
  if (views >= 1_000_000_000) return `${(views / 1_000_000_000).toFixed(1)}B views`;
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${Math.round(views / 1_000)}K views`;
  return `${views} views`;
}

function extractFilenameFromHeader(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1]);
    } catch {
      return fallback;
    }
  }
  const simpleMatch = disposition.match(/filename="?([^";]+)"?/i);
  return simpleMatch?.[1] || fallback;
}

export const AudioWorkspace: React.FC<AudioWorkspaceProps> = ({
  sessionId,
  onOpenCookiesModal,
  onClearCookies,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [errorState, setErrorState] = useState<AnalyzeErrorResponse | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);

  const [mode, setMode] = useState<DownloadMode>('audio');
  const [audioFormat, setAudioFormat] = useState<AudioOutputFormat>('mp3');
  const [videoHeight, setVideoHeight] = useState<number>(1080);

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'original' | 'dubbed'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
    };
  }, []);

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setPreviewTrackId(null);
    setPreviewLoadingId(null);
  };

  const runAnalyze = async (
    targetUrl: string,
    forceRefresh = false,
    overrideSessionId?: string | null
  ) => {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setErrorState({
        code: 'INVALID_URL',
        error: 'Paste a YouTube video URL to inspect available audio languages.',
      });
      return;
    }

    stopPreview();
    setLoading(true);
    setErrorState(null);
    setDownloadMessage(null);
    setThumbFailed(false);

    const effectiveSessionId =
      overrideSessionId !== undefined ? overrideSessionId : sessionId;

    try {
      const requestPayload = JSON.stringify({
        url: trimmed,
        forceRefresh,
        sessionId: effectiveSessionId,
      });

      let res: globalThis.Response | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch('/api/analyze', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: requestPayload,
        });
        if (![502, 503, 504].includes(res.status) || attempt === 1) {
          break;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }

      if (!res) {
        throw new Error('No response from extraction server.');
      }

      const rawText = await res.text();
      let data: unknown = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        setAnalysis(null);
        if (data && typeof data === 'object' && 'error' in data) {
          setErrorState(data as AnalyzeErrorResponse);
        } else {
          setErrorState({
            code: 'SERVER_ERROR',
            error: `Extraction server returned HTTP ${res.status}. Please wait a moment and try again.`,
          });
        }
        return;
      }

      if (!data || typeof data !== 'object') {
        setAnalysis(null);
        setErrorState({
          code: 'SERVER_ERROR',
          error: 'Received an unexpected non-JSON response from the server. Try reloading the page.',
        });
        return;
      }

      const payload = data as AnalyzeResponse;
      setAnalysis(payload);
      setSelectedIds(new Set());
      setSearchQuery('');
      setRoleFilter('all');

      if (payload.videoQualities.length > 0) {
        setVideoHeight(
          payload.videoQualities.includes(1080)
            ? 1080
            : payload.videoQualities[0]
        );
      }
    } catch {
      setAnalysis(null);
      setErrorState({
        code: 'SERVER_ERROR',
        error:
          'Could not reach the extraction server. If the preview just restarted or your session expired, reload the page and try again.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runAnalyze(urlInput);
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrlInput(text);
        runAnalyze(text);
      } else {
        inputRef.current?.focus();
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  const filteredTracks = useMemo(() => {
    if (!analysis) return [];
    const q = searchQuery.trim().toLowerCase();
    return analysis.audioTracks.filter((track) => {
      if (roleFilter === 'original' && track.role !== 'original') return false;
      if (roleFilter === 'dubbed' && track.role !== 'dubbed') return false;
      if (!q) return true;
      return (
        track.languageName.toLowerCase().includes(q) ||
        track.nativeName.toLowerCase().includes(q) ||
        track.languageCode.toLowerCase().includes(q)
      );
    });
  }, [analysis, searchQuery, roleFilter]);

  const toggleSelect = (formatId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(formatId)) next.delete(formatId);
      else next.add(formatId);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    if (filteredTracks.length === 0) return;
    const allSelected = filteredTracks.every((t) => selectedIds.has(t.formatId));
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of filteredTracks) next.delete(t.formatId);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of filteredTracks.slice(0, 10)) next.add(t.formatId);
        return next;
      });
    }
  };

  const handlePreview = (track: AudioTrack) => {
    if (!analysis) return;
    if (previewTrackId === track.formatId) {
      stopPreview();
      return;
    }

    stopPreview();
    setPreviewLoadingId(track.formatId);
    const params = new URLSearchParams({
      videoId: analysis.video.id,
      formatId: track.formatId,
    });
    if (sessionId) params.set('sessionId', sessionId);

    const audio = new Audio(`/api/preview?${params.toString()}`);
    audioRef.current = audio;

    audio.oncanplay = () => {
      setPreviewLoadingId(null);
      setPreviewTrackId(track.formatId);
      audio.play().catch(() => {
        setPreviewTrackId(null);
      });
    };
    audio.onended = () => {
      setPreviewTrackId(null);
    };
    audio.onerror = () => {
      setPreviewLoadingId(null);
      setPreviewTrackId(null);
      setDownloadMessage({
        type: 'error',
        text: `Preview unavailable for ${track.languageName}. You can still download the track directly.`,
      });
    };
  };

  const handleSingleDownload = async (track: AudioTrack) => {
    if (!analysis || downloadingId || batchDownloading) return;
    setDownloadingId(track.formatId);
    setDownloadMessage(null);

    try {
      const res = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: analysis.video.url,
          formatId: track.formatId,
          languageCode: track.languageCode,
          title: analysis.video.title,
          mode,
          audioFormat,
          videoHeight,
          sessionId,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to download track');
      }

      const blob = await res.blob();
      const ext = mode === 'video' ? 'mp4' : audioFormat;
      const fallbackName = `${analysis.video.title} [${track.languageCode}].${ext}`;
      const filename = extractFilenameFromHeader(
        res.headers.get('Content-Disposition'),
        fallbackName
      );

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);

      setDownloadMessage({
        type: 'success',
        text: `Downloaded ${track.languageName} (${mode === 'video' ? `${videoHeight}p MP4` : audioFormat.toUpperCase()}).`,
      });
    } catch (err: unknown) {
      setDownloadMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Download failed.',
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleBatchDownload = async () => {
    if (!analysis || selectedIds.size === 0 || batchDownloading || downloadingId) return;
    const chosenTracks = analysis.audioTracks.filter((t) => selectedIds.has(t.formatId)).slice(0, 10);
    if (chosenTracks.length === 0) return;

    setBatchDownloading(true);
    setDownloadMessage(null);

    try {
      const res = await fetch('/api/batch-download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: analysis.video.url,
          title: analysis.video.title,
          mode,
          audioFormat,
          videoHeight,
          sessionId,
          tracks: chosenTracks.map((t) => ({
            formatId: t.formatId,
            languageCode: t.languageCode,
            languageName: t.languageName,
          })),
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to create ZIP archive');
      }

      const blob = await res.blob();
      const fallbackName = `${analysis.video.title} (${chosenTracks.length} languages).zip`;
      const filename = extractFilenameFromHeader(
        res.headers.get('Content-Disposition'),
        fallbackName
      );

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);

      setDownloadMessage({
        type: 'success',
        text: `Exported ${chosenTracks.length} language tracks in ZIP archive.`,
      });
    } catch (err: unknown) {
      setDownloadMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Batch ZIP download failed.',
      });
    } finally {
      setBatchDownloading(false);
    }
  };

  const allFilteredSelected =
    filteredTracks.length > 0 &&
    filteredTracks.every((t) => selectedIds.has(t.formatId));

  return (
    <main id="extractor" className="mx-auto max-w-6xl px-6 pt-10 pb-16">
      {/* Hero Input Area */}
      <section className="max-w-3xl">
        <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.625rem] font-extrabold tracking-tight text-slate-900 leading-[1.15] text-balance">
          Extract and download YouTube audio in every supported language
        </h1>
        <p className="mt-3 text-base text-slate-600 leading-relaxed max-w-2xl">
          Paste any YouTube link to inspect original and dubbed audio streams, preview tracks, and export standalone audio or muxed MP4 video.
        </p>
      </section>

      <form onSubmit={handleSubmit} className="mt-7">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 rounded-xl border border-slate-200 bg-white p-2 shadow-xs focus-within:border-slate-400 transition-colors">
          <div className="relative flex-1 flex items-center">
            <input
              ref={inputRef}
              type="url"
              inputMode="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=..."
              aria-label="YouTube video URL"
              className="w-full bg-transparent px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={handlePasteClipboard}
              className="mr-1 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              <Clipboard className="h-3.5 w-3.5" />
              Paste
            </button>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Inspecting...
              </>
            ) : (
              'Analyze Tracks'
            )}
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span>Try sample:</span>
          {SAMPLE_VIDEOS.map((sample, index) => (
            <React.Fragment key={sample.url}>
              {index > 0 && <span aria-hidden="true">·</span>}
              <button
                type="button"
                onClick={() => {
                  setUrlInput(sample.url);
                  runAnalyze(sample.url);
                }}
                className="font-medium text-slate-700 hover:text-red-600 hover:underline underline-offset-4 transition-colors whitespace-nowrap"
              >
                {sample.label}
              </button>
            </React.Fragment>
          ))}
        </div>
      </form>

      {/* Loading Skeleton */}
      {loading && (
        <div
          className="mt-8 rounded-xl border border-slate-200 bg-white overflow-hidden"
          aria-busy="true"
          aria-label="Inspecting video audio tracks"
        >
          <div className="flex flex-col sm:flex-row gap-5 p-6 border-b border-slate-100">
            <div className="h-28 w-full sm:w-48 rounded-lg bg-slate-100 animate-pulse shrink-0" />
            <div className="flex-1 space-y-3 py-1">
              <div className="h-5 w-3/4 rounded bg-slate-100 animate-pulse" />
              <div className="h-4 w-1/3 rounded bg-slate-100 animate-pulse" />
              <div className="h-4 w-1/2 rounded bg-slate-100 animate-pulse" />
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="flex items-center justify-between px-6 py-4">
                <div className="space-y-2">
                  <div className="h-4 w-36 rounded bg-slate-100 animate-pulse" />
                  <div className="h-3 w-52 rounded bg-slate-100 animate-pulse" />
                </div>
                <div className="h-8 w-28 rounded-lg bg-slate-100 animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Error / Bot Verification Panel */}
      {!loading && errorState && (
        <div
          role="alert"
          className="mt-8 rounded-xl border border-red-200 bg-white p-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900">
                  {errorState.code === 'BOT_CHECK_REQUIRED'
                    ? 'YouTube Verification Requested'
                    : 'Unable to Load Audio Tracks'}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{errorState.error}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {(errorState.code === 'BOT_CHECK_REQUIRED' ||
                errorState.code === 'INVALID_COOKIES') && (
                <button
                  type="button"
                  onClick={onOpenCookiesModal}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  {sessionId ? 'Update Cookies' : 'Attach Session Cookies'}
                </button>
              )}
              {sessionId && (
                <button
                  type="button"
                  onClick={() => {
                    onClearCookies();
                    runAnalyze(urlInput, true, null);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  Clear Cookies & Retry
                </button>
              )}
            </div>
          </div>

          {errorState.oembed && (
            <div className="mt-5 flex items-center gap-4 border-t border-slate-100 pt-4">
              <img
                src={errorState.oembed.thumbnailUrl}
                alt={errorState.oembed.title}
                referrerPolicy="no-referrer"
                className="h-14 w-24 rounded-md object-cover bg-slate-100 shrink-0"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {errorState.oembed.title}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {errorState.oembed.authorName}
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Empty Initial State */}
      {!loading && !errorState && !analysis && (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-8 sm:p-10">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-center">
            <div className="md:col-span-2 space-y-2">
              <p className="font-mono text-xs font-medium text-slate-500">
                Ready for inspection
              </p>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Inspect supported audio dubs on any YouTube video
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed max-w-xl">
                When you analyze a link, all available language tracks—original and creator-published dubs—appear here with codec specs, instant audio preview, and one-click export.
              </p>
            </div>
            <div className="flex flex-col gap-2 border-t md:border-t-0 md:border-l border-slate-100 pt-4 md:pt-0 md:pl-6 text-xs text-slate-600">
              <div className="flex items-center justify-between py-1">
                <span>Audio formats</span>
                <span className="font-mono text-slate-900">MP3 · M4A · OPUS · WAV</span>
              </div>
              <div className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>Muxed video</span>
                <span className="font-mono text-slate-900">MP4 up to 4K</span>
              </div>
              <div className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>Multi-track export</span>
                <span className="font-mono text-slate-900">Batch ZIP (up to 10)</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Populated Video & Language Workspace */}
      {!loading && analysis && (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          {/* Video Summary Header */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 border-b border-slate-200 p-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 min-w-0">
              <div className="relative aspect-video w-full sm:w-44 shrink-0 overflow-hidden rounded-lg bg-slate-100 border border-slate-200">
                {!thumbFailed ? (
                  <img
                    src={analysis.video.thumbnail}
                    alt={analysis.video.title}
                    referrerPolicy="no-referrer"
                    onError={() => setThumbFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-slate-100 text-slate-500 p-2 text-center">
                    <Film className="h-5 w-5 mb-1" />
                    <span className="text-[11px] font-medium line-clamp-2">
                      {analysis.video.title}
                    </span>
                  </div>
                )}
              </div>

              <div className="min-w-0">
                <h2 className="font-display text-lg font-bold text-slate-900 leading-snug line-clamp-2">
                  {analysis.video.title}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                  <span className="font-medium text-slate-700">
                    {analysis.video.uploader}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{formatDuration(analysis.video.duration)}</span>
                  {formatViews(analysis.video.viewCount) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{formatViews(analysis.video.viewCount)}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-slate-900">
                    {analysis.audioTracks.length}{' '}
                    {analysis.audioTracks.length === 1 ? 'language' : 'languages'} supported
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => runAnalyze(analysis.video.url, true)}
              className="inline-flex items-center gap-1.5 self-start md:self-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Streams
            </button>
          </div>

          {/* Export Mode & Format Toolbar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 bg-slate-50/70 px-6 py-4">
            <div className="flex flex-wrap items-center gap-4">
              {/* Mode Switch */}
              <div
                role="group"
                aria-label="Download mode"
                className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
              >
                <button
                  type="button"
                  onClick={() => setMode('audio')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'audio'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Audio Only
                </button>
                <button
                  type="button"
                  onClick={() => setMode('video')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'video'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Video + Audio (MP4)
                </button>
              </div>

              {/* Format / Resolution Switch */}
              {mode === 'audio' ? (
                <div
                  role="group"
                  aria-label="Audio file format"
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
                >
                  {AUDIO_FORMATS.map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() => setAudioFormat(fmt.id)}
                      className={`rounded-md px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        audioFormat === fmt.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div
                  role="group"
                  aria-label="Video resolution"
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
                >
                  {(analysis.videoQualities.length > 0
                    ? analysis.videoQualities
                    : [1080, 720, 480]
                  ).map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => setVideoHeight(h)}
                      className={`rounded-md px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        videoHeight === h
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {h}p
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Search & Track Role Filter */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter languages..."
                  aria-label="Filter audio languages"
                  className="w-48 sm:w-56 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div
                role="group"
                aria-label="Filter by track role"
                className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
              >
                {(['all', 'original', 'dubbed'] as const).map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setRoleFilter(role)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                      roleFilter === role
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {role}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Feedback / Status Banner */}
          {downloadMessage && (
            <div
              role="status"
              className={`flex items-center justify-between gap-3 border-b px-6 py-3 text-xs font-medium ${
                downloadMessage.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-red-200 bg-red-50 text-red-900'
              }`}
            >
              <span>{downloadMessage.text}</span>
              <button
                type="button"
                onClick={() => setDownloadMessage(null)}
                className="text-current underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Selection Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-3 text-xs">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={toggleSelectAllFiltered}
                className="font-semibold text-slate-700 hover:text-slate-900 whitespace-nowrap"
              >
                {allFilteredSelected ? 'Deselect All' : 'Select All (max 10)'}
              </button>
              {selectedIds.size > 0 && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {selectedIds.size} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="text-slate-500 hover:text-slate-900 whitespace-nowrap"
                  >
                    Clear
                  </button>
                </>
              )}
            </div>

            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={handleBatchDownload}
                disabled={batchDownloading || Boolean(downloadingId)}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {batchDownloading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Packaging ZIP...
                  </>
                ) : (
                  <>
                    <Package className="h-3.5 w-3.5" />
                    Download Selected ({selectedIds.size}) .zip
                  </>
                )}
              </button>
            )}
          </div>

          {/* Audio Language Track Rows */}
          {filteredTracks.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-700">
                No audio tracks match "{searchQuery}".
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setRoleFilter('all');
                }}
                className="mt-2 text-xs font-semibold text-red-600 hover:underline"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredTracks.map((track) => {
                const isSelected = selectedIds.has(track.formatId);
                const isDownloading = downloadingId === track.formatId;
                const isPlaying = previewTrackId === track.formatId;
                const isPreviewLoading = previewLoadingId === track.formatId;
                const showNative =
                  track.nativeName &&
                  track.nativeName.toLowerCase() !== track.languageName.toLowerCase();

                return (
                  <div
                    key={`${track.formatId}-${track.languageCode}`}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-6 py-4 transition-colors ${
                      isSelected ? 'bg-red-50/40' : 'hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="flex items-start sm:items-center gap-4 min-w-0">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={`Select ${track.languageName}`}
                        onClick={() => toggleSelect(track.formatId)}
                        className={`mt-0.5 sm:mt-0 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                          isSelected
                            ? 'border-red-600 bg-red-600 text-white'
                            : 'border-slate-300 bg-white hover:border-slate-400'
                        }`}
                      >
                        {isSelected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                      </button>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-display text-sm font-bold text-slate-900">
                            {track.languageName}
                          </span>
                          {showNative && (
                            <span className="text-sm text-slate-500">
                              {track.nativeName}
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          <span>{track.languageCode}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              track.role === 'original'
                                ? 'font-semibold text-slate-800'
                                : 'text-slate-600'
                            }
                          >
                            {track.roleLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{track.acodec}</span>
                          {track.abr && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{track.abr} kbps</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{track.audioChannels || 2} ch</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatBytes(track.filesizeApprox)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 pl-9 sm:pl-0 shrink-0">
                      <button
                        type="button"
                        onClick={() => handlePreview(track)}
                        disabled={isPreviewLoading}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                          isPlaying
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                        }`}
                      >
                        {isPreviewLoading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading...
                          </>
                        ) : isPlaying ? (
                          <>
                            <Square className="h-3.5 w-3.5 fill-current" />
                            Stop
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Preview
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSingleDownload(track)}
                        disabled={Boolean(downloadingId) || batchDownloading}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                      >
                        {isDownloading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Exporting...
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            Download {mode === 'video' ? 'MP4' : audioFormat.toUpperCase()}
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Active Preview Bar */}
          {previewTrackId && (
            <div className="flex items-center justify-between gap-4 border-t border-slate-200 bg-slate-900 px-6 py-3 text-xs text-white">
              <div className="flex items-center gap-2.5">
                <Volume2 className="h-4 w-4 text-red-400 shrink-0" />
                <span>
                  Playing 20-second preview:{' '}
                  <strong className="font-semibold">
                    {analysis.audioTracks.find((t) => t.formatId === previewTrackId)
                      ?.languageName || 'Audio track'}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={stopPreview}
                className="rounded px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white whitespace-nowrap shrink-0"
              >
                Stop Preview
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
};
