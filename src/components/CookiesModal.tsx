import React, { useState } from 'react';
import { X, Upload, ShieldCheck, Trash2 } from 'lucide-react';

interface CookiesModalProps {
  isOpen: boolean;
  sessionId: string | null;
  cookieCount: number;
  onClose: () => void;
  onSaved: (sessionId: string, count: number) => void;
  onCleared: () => void;
}

export const CookiesModal: React.FC<CookiesModalProps> = ({
  isOpen,
  sessionId,
  cookieCount,
  onClose,
  onSaved,
  onCleared,
}) => {
  const [rawCookies, setRawCookies] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 250_000) {
      setError('Cookie file exceeds 250 KB limit.');
      return;
    }
    const text = await file.text();
    setRawCookies(text);
    setError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!rawCookies.trim()) {
      setError('Paste Netscape cookies.txt content or upload a file first.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/session/cookies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookies: rawCookies }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to store session cookies.');
        return;
      }
      setRawCookies('');
      onSaved(data.sessionId, data.lineCount);
      onClose();
    } catch {
      setError('Network error while storing session cookies.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClear = async () => {
    if (!sessionId) return;
    try {
      await fetch(`/api/session/cookies/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      });
    } finally {
      onCleared();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cookies-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2
              id="cookies-modal-title"
              className="font-display text-lg font-bold text-slate-900"
            >
              Optional YouTube Session Cookies
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Used only if YouTube asks for bot verification on restricted videos.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {sessionId && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
                <span>
                  Active in-memory session ({cookieCount} cookie entries, 30 min TTL)
                </span>
              </div>
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900 hover:text-red-700 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-800">How to export Netscape cookies.txt:</p>
            <ol className="mt-1.5 list-decimal space-y-1 pl-4">
              <li>Open YouTube in your desktop browser while signed in.</li>
              <li>Export cookies using a standard Netscape cookies.txt browser extension.</li>
              <li>Upload or paste the text below. Cookies stay in ephemeral server RAM for 30 minutes and are never saved to disk.</li>
            </ol>
          </div>

          <form onSubmit={handleSave} className="space-y-3">
            <div className="flex items-center justify-between">
              <label
                htmlFor="cookies-textarea"
                className="text-xs font-semibold text-slate-700"
              >
                Cookies (Netscape .txt, JSON, or Cookie header)
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                <Upload className="h-3.5 w-3.5" />
                Upload .txt / .json
                <input
                  type="file"
                  accept=".txt,.json,text/plain,application/json"
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>
            </div>

            <textarea
              id="cookies-textarea"
              rows={5}
              value={rawCookies}
              onChange={(e) => setRawCookies(e.target.value)}
              placeholder="# Netscape HTTP Cookie File, JSON cookie array, or SID=...; HSID=..."
              className="w-full rounded-lg border border-slate-200 bg-white p-3 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />

            {error && (
              <p className="text-xs font-medium text-red-700" role="alert">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {submitting ? 'Saving...' : 'Save Session Cookies'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
