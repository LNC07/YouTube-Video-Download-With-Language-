/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import { Header } from './components/Header';
import { AudioWorkspace } from './components/AudioWorkspace';
import { InfoSections } from './components/InfoSections';
import { CookiesModal } from './components/CookiesModal';

export default function App() {
  const [cookiesModalOpen, setCookiesModalOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [cookieCount, setCookieCount] = useState(0);

  return (
    <div id="top" className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header
        hasSessionCookies={Boolean(sessionId)}
        onOpenCookiesModal={() => setCookiesModalOpen(true)}
      />

      <div className="flex-1">
        <AudioWorkspace
          sessionId={sessionId}
          onOpenCookiesModal={() => setCookiesModalOpen(true)}
          onClearCookies={() => {
            if (sessionId) {
              fetch(`/api/session/cookies/${encodeURIComponent(sessionId)}`, {
                method: 'DELETE',
              }).catch(() => {});
            }
            setSessionId(null);
            setCookieCount(0);
          }}
        />
        <InfoSections />
      </div>

      <CookiesModal
        isOpen={cookiesModalOpen}
        sessionId={sessionId}
        cookieCount={cookieCount}
        onClose={() => setCookiesModalOpen(false)}
        onSaved={(newSessionId, count) => {
          setSessionId(newSessionId);
          setCookieCount(count);
        }}
        onCleared={() => {
          setSessionId(null);
          setCookieCount(0);
        }}
      />
    </div>
  );
}
