import { Button } from './ui/button';
import { LoadingScreen } from './LoadingScreen';
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import type { Bootstrap } from '../shared/types';
import { api, ApiError } from './api';
import {
  bindMediaUser,
  cacheBootstrap,
  cachedBootstrap,
  beginLocalSignOut,
  clearLocalSignOut,
  clearLocalData,
  finishLocalSignOut,
  getLocalSignOutStatus,
  type LocalSignOutStatus,
} from './offline';
import { useUI } from './store';
import { brandControlStyle, useBranding } from './BrandingProvider';
import { AuthScreen } from './AuthScreen';
import { logProblem } from './problemLog';
import { openReportProblem, ReportProblemHost } from './problemReport';
import { TermsNotice } from './legal';

const Workspace = lazy(() => import('./Workspace'));
const ACCOUNT_KEY = 'nexus-last-account:v1';
function lastAccount() {
  try {
    return localStorage.getItem(ACCOUNT_KEY);
  } catch {
    return null;
  }
}

function OpeningWorkspace() {
  const branding = useBranding();
  return (
    <LoadingScreen name={branding.name} style={brandControlStyle(branding)} />
  );
}

class WorkspaceBoundary extends Component<
  { children: ReactNode; controlStyle: CSSProperties },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    logProblem('crash', error);
  }
  render() {
    if (this.state.failed)
      return (
        <main className="loading-screen" style={this.props.controlStyle}>
          <AlertCircle aria-hidden="true" />
          <h1>Could not open your workspace</h1>
          <p role="alert">The workspace may not have downloaded yet. Check your connection and retry.</p>
          <Button className="primary-button" onClick={() => window.location.reload()}>
            Retry opening workspace
          </Button>
          {/* 0.57.6 (Day 2 #1) */}
          <Button className="secondary-button" onClick={() => void openReportProblem()}>
            Report a problem
          </Button>
        </main>
      );
    return this.props.children;
  }
}

export default function App() {
  const branding = useBranding();
  const queryClient = useQueryClient();
  // 0.40: Ctrl+R (or F5) reloads Orbit and shows the loading screen again. The desktop app catches
  // it first; this covers the browser and keys that reach the page directly.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const reloadKey =
        ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'r') ||
        (event.key === 'F5' && !event.ctrlKey && !event.altKey);
      if (!reloadKey || event.defaultPrevented) return;
      event.preventDefault();
      window.location.reload();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [signOutStatus, setSignOutStatus] = useState<LocalSignOutStatus | null>(getLocalSignOutStatus);
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutStorageError, setSignOutStorageError] = useState('');
  const switchingAccount = useRef(false);
  const accountId = useRef<string | null>(lastAccount());
  function rememberAccount(userId: string) {
    if (accountId.current && accountId.current !== userId) {
      queryClient.removeQueries({
        predicate: (query) => !['bootstrap', 'branding', 'auth-config'].includes(String(query.queryKey[0])),
      });
      useUI.getState().resetSession();
    }
    accountId.current = userId;
    try {
      localStorage.setItem(ACCOUNT_KEY, userId);
    } catch {
      /* The in-memory identity still protects this session. */
    }
  }
  async function finishAccountSwitch() {
    if (switchingAccount.current) return;
    switchingAccount.current = true;
    setSignOutBusy(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const [server, local] = await Promise.allSettled([
      api<{ ok: boolean }>('/auth/logout', { method: 'POST', body: '{}', signal: controller.signal }),
      clearLocalData(),
    ]);
    clearTimeout(timeout);
    const status: LocalSignOutStatus =
      server.status === 'rejected' && local.status === 'rejected'
        ? 'both-failed'
        : server.status === 'rejected'
          ? 'server-failed'
          : local.status === 'rejected'
            ? 'clear-failed'
            : 'complete';
    setSignOutStatus(status);
    const cleanupError =
      local.status === 'rejected' && local.reason instanceof Error ? local.reason.message : '';
    try {
      finishLocalSignOut(status);
      setSignOutStorageError(cleanupError);
    } catch (error) {
      setSignOutStorageError(
        [cleanupError, error instanceof Error ? error.message : 'Could not save local sign-out state.']
          .filter(Boolean)
          .join(' '),
      );
    }
    setSignOutBusy(false);
    switchingAccount.current = false;
  }
  function switchAccount() {
    if (switchingAccount.current || signOutStatus) return;
    try {
      beginLocalSignOut();
      setSignOutStorageError('');
    } catch (error) {
      setSignOutStorageError(error instanceof Error ? error.message : 'Could not save local sign-out state.');
    }
    setSignOutStatus('pending');
    queryClient.clear();
    useUI.getState().resetSession();
    void finishAccountSwitch();
  }
  const bootstrap = useQuery({
    queryKey: ['bootstrap'],
    enabled: !signOutStatus,
    queryFn: async ({ signal }) => {
      try {
        const result = await api<Bootstrap>('/bootstrap', { signal });
        signal.throwIfAborted();
        rememberAccount(result.me.id);
        await cacheBootstrap(result);
        signal.throwIfAborted();
        await bindMediaUser(result.me.id);
        signal.throwIfAborted();
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ApiError && error.status === 0) {
          const stored = await cachedBootstrap();
          signal.throwIfAborted();
          if (stored && (!accountId.current || stored.me.id === accountId.current)) {
            rememberAccount(stored.me.id);
            await bindMediaUser(stored.me.id);
            signal.throwIfAborted();
            return stored;
          }
        }
        throw error;
      }
    },
    retry: false,
  });
  if (signOutStatus)
    return (
      <AuthScreen
        signOutStatus={signOutStatus}
        signOutBusy={signOutBusy}
        signOutStorageError={signOutStorageError}
        onRetrySignOut={() => void finishAccountSwitch()}
        onSuccess={async (userId) => {
          rememberAccount(userId);
          clearLocalSignOut();
          setSignOutStatus(null);
          setSignOutStorageError('');
          queryClient.clear();
          void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
        }}
      />
    );
  if (bootstrap.isPending) return <OpeningWorkspace />;
  if (bootstrap.error instanceof ApiError && bootstrap.error.status === 401)
    return (
      <AuthScreen
        onSuccess={(userId) => {
          rememberAccount(userId);
          void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
        }}
      />
    );
  if (!bootstrap.data || (accountId.current && bootstrap.data.me.id !== accountId.current))
    return (
      <main className="loading-screen" style={brandControlStyle(branding)}>
        <AlertCircle />
        <h1>Cannot reach the {branding.name} host</h1>
        <p>Check that the host is running, then try again.</p>
        <Button className="primary-button" onClick={() => void bootstrap.refetch()}>
          Retry connection
        </Button>
      </main>
    );
  return (
    <>
      <WorkspaceBoundary key={bootstrap.data.me.id} controlStyle={brandControlStyle(branding)}>
        <Suspense fallback={<OpeningWorkspace />}>
          <Workspace data={bootstrap.data} onSwitchAccount={switchAccount} />
        </Suspense>
      </WorkspaceBoundary>
      {/* Outside the boundary, so it still opens on the "could not open" screen. */}
      <ReportProblemHost />
      {/* 0.82 (legal): accounts made before the Terms are asked once. */}
      <TermsNotice onSignOut={switchAccount} />
    </>
  );
}
