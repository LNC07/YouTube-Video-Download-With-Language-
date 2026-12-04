import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';

const FAQS = [
  {
    q: 'Which YouTube videos have multiple audio languages?',
    a: 'Creators with multi-language audio dubbing enabled (such as MrBeast, Kurzgesagt, TED, and major educational channels) publish separate dubbed audio streams alongside the original audio track—often including Bengali, Hindi, Spanish, Arabic, French, and more.',
  },
  {
    q: 'Can I download only the dubbed audio or the full video with that language?',
    a: 'Yes. Switch between Audio Only (MP3, M4A, OPUS, WAV) and Video + Audio (MP4) in the toolbar above the language list. Choosing Video + Audio merges the selected language audio stream directly with your chosen video resolution.',
  },
  {
    q: 'Can I download multiple languages at once?',
    a: 'Yes. Check the boxes next to any languages you want (up to 10 per batch) and click Download Selected (.zip) to export them together in a single archive.',
  },
  {
    q: 'Why might YouTube occasionally ask for session cookies?',
    a: 'YouTube sometimes prompts automated cloud servers for bot verification on high-traffic videos. If that happens, you can attach your own temporary Netscape cookies.txt via Cookie Access; it stays strictly in ephemeral server memory for 30 minutes.',
  },
];

const FORMATS = [
  {
    name: 'MP3 Audio',
    spec: '320 / VBR kbps · ID3 Tagged',
    desc: 'Universal playback across phones, car stereos, podcasts, and desktop editors.',
  },
  {
    name: 'M4A (AAC)',
    spec: 'Native Stream · Fast Remux',
    desc: 'Preserves YouTube native AAC audio fidelity with crisp file sizes for Apple & Android.',
  },
  {
    name: 'OPUS / WAV',
    spec: 'WebM 48 kHz / PCM Lossless',
    desc: 'Choose high-efficiency Opus for speech clarity or uncompressed WAV for studio editing.',
  },
  {
    name: 'Muxed MP4',
    spec: 'Up to 4K / 1080p · Selected Dub',
    desc: 'Combines crisp H.264/MP4 video with the exact dubbed or original language track you pick.',
  },
];

export const InfoSections: React.FC = () => {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  return (
    <div className="mx-auto max-w-6xl px-6 pb-20 space-y-20">
      <section id="how-it-works" className="border-t border-slate-200 pt-14">
        <div className="max-w-2xl">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Three steps from YouTube link to isolated language tracks
          </h2>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Every adaptive audio stream exposed by YouTube is inspected, grouped by language and role, and converted on demand.
          </p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <p className="font-mono text-xs font-semibold text-red-600 tabular-nums">01</p>
            <h3 className="mt-2 font-display text-base font-bold text-slate-900">
              Paste a YouTube Link
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Drop any standard watch URL, Shorts link, or youtu.be share link into the analyzer above.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <p className="font-mono text-xs font-semibold text-red-600 tabular-nums">02</p>
            <h3 className="mt-2 font-display text-base font-bold text-slate-900">
              Preview & Select Languages
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Browse original and dubbed tracks (Bengali, Hindi, English, Spanish, Arabic, and more) and listen to a 20-second preview before saving.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <p className="font-mono text-xs font-semibold text-red-600 tabular-nums">03</p>
            <h3 className="mt-2 font-display text-base font-bold text-slate-900">
              Export Audio or Muxed MP4
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Download individual tracks in MP3, M4A, OPUS, WAV, or full MP4 video, or bundle multiple languages into a single ZIP.
            </p>
          </div>
        </div>
      </section>

      <section id="formats" className="border-t border-slate-200 pt-14">
        <div className="max-w-2xl">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Supported output formats
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Select the container and quality that matches your listening or editing workflow.
          </p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {FORMATS.map((item) => (
            <div
              key={item.name}
              className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between"
            >
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  {item.name}
                </h3>
                <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
                  {item.spec}
                </p>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">
                  {item.desc}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section id="faq" className="border-t border-slate-200 pt-14">
        <div className="max-w-2xl">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Frequently asked questions
          </h2>
        </div>

        <div className="mt-6 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {FAQS.map((item, idx) => {
            const isOpen = openIdx === idx;
            return (
              <div key={item.q}>
                <button
                  type="button"
                  onClick={() => setOpenIdx(isOpen ? null : idx)}
                  aria-expanded={isOpen}
                  className="flex w-full items-center justify-between gap-4 px-6 py-4 text-left hover:bg-slate-50/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-900"
                >
                  <span className="font-display text-sm font-semibold text-slate-900">
                    {item.q}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-150 ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="px-6 pb-5 text-sm leading-relaxed text-slate-600">
                    {item.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <footer className="border-t border-slate-200 pt-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500">
        <span>DubTrack · Multi-Language YouTube Audio Extractor</span>
        <span>Download media responsibly and respect creator copyrights.</span>
      </footer>
    </div>
  );
};
