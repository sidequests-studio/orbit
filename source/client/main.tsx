import { initializeDesktopVisibility } from './desktop';
import { clearPreviousRemoteShells } from './trustedShell';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import App from './App';
import './style.css';
import './skin.css';
import './call.css';
import './topbar.css';
import './feedback5.css';
import './session1.css';
import './session2.css';
import './features066.css';
import './session3.css';
import './features059.css';
import './bugs059.css';
import './bugs060.css';
import './e2ee.css';
import './phone.css';
import './opening.css';
import './welcome073.css';
import { followVisualViewport, installLongPress } from './phone';
import { startSkinMotion } from './skinMotion';
import { BrandingProvider } from './BrandingProvider';
import { WindowChrome } from './TitleBar';
import { installProblemLog } from './problemLog';
import { applyLanguage } from './i18n';
import { takeInviteFromAddress } from './inviteLinks';
import { startBridge } from './androidApp';
import { LegalPage, legalDocAt } from './legal';

installProblemLog();
applyLanguage();
// 0.73: an invite link's address is kept for after signing in.
takeInviteFromAddress();
startBridge();
initializeDesktopVisibility();
startSkinMotion(document.getElementById('root')!);
// 0.70 (phones): long press for menus, and the page sized above the on-screen keyboard.
if (window.matchMedia('(pointer: coarse)').matches) installLongPress();
followVisualViewport();
const queryClient = new QueryClient({
  // Session-1 fix (#3, #10): keep chats and lists for 30 min (not 5) so reopening one shows it at once; live refresh catches up.
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000, gcTime: 30 * 60_000 },
  },
});
async function openWorkspace() {
  await clearPreviousRemoteShells();
  // 0.82 (legal): /terms, /privacy, /copyright and /licenses show the document, signed in or not.
  const legalPage = legalDocAt(location.pathname);
  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={250}>
          <BrandingProvider>
            <WindowChrome />
            {legalPage ? <LegalPage doc={legalPage} /> : <App />}
          </BrandingProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
  // 0.56: not in the desktop app's online-server mode — its interface is already on this PC and the app removes
  // workers on every start, so the helper was installed each launch and never used.
  if (
    import.meta.env.PROD &&
    'serviceWorker' in navigator &&
    !window.nexusDesktop?.trustedRemoteInterface &&
    (location.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(location.hostname))
  ) {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
void openWorkspace().catch(() => {
  createRoot(document.getElementById('root')!).render(
    <>
      <WindowChrome />
      <main className="loading-screen">
        <h1>Could not open Orbit</h1>
        <p role="alert">
          An older interface cache could not be removed. Close and reopen Orbit before continuing.
        </p>
      </main>
    </>,
  );
});
