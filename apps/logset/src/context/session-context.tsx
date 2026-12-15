import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ExpiredScreen, useNavigationGuard, useSessionRevalidation } from '@service-arito/ui';
import { ACCOUNT_ORIGIN, contextSearch } from '@service-arito/brand';
import { supportHref, type SavedWorkContext } from '@service-arito/brand/contracts';
import { WarningCircle } from '@phosphor-icons/react';
import { dashboardSelection } from '../../shared/dashboard-context';
import { themeSaveResponseSchema, workContextRevisionSchema, workContextSnapshotSchema } from '../../shared/cross-service';
import { AccountSignInButton, StatusLayout } from '../components/status-layout';
import { Button, ErrorNotice, isAuthExpired } from '../components/ui';
import { AppShellLoading } from '../components/app-shell-loading';
import { identifyUser } from '../lib/analytics';
import { api, ApiClientError, errorMessage, jsonBody } from '../lib/api';
import { sharedApi } from '../lib/shared-api';
import { loginHref, onSignedIn } from '../lib/auth';
import { applyTheme, persistTheme } from '../lib/theme';
import type { DashboardBootstrap, OutputDetail, ManagedOutput, SessionSnapshot, Theme } from '../lib/types';

type Selection = ReturnType<typeof dashboardSelection<SessionSnapshot['circles'][number]['works'][number]>>;
type SessionContextValue = {
  snapshot: SessionSnapshot;
  dashboard: { outputs: ManagedOutput[]; detail: OutputDetail | null };
  selection: Selection;
  notice: ReactNode;
  contextError: string | undefined;
  selectWorkspace: (context: NonNullable<SavedWorkContext>) => Promise<void>;
  refreshContext: () => Promise<void>;
  saveTheme: (theme: Theme) => Promise<void>;
};
const SessionContext = createContext<SessionContextValue | null>(null);
export const SSO_ATTEMPT_KEY = 'logset:sso-attempt';
export const LOGGED_OUT_KEY = 'logset:logged-out';
export const SSO_FAILED_KEY = 'logset:sso-failed';
const SSO_LOOP_WINDOW_MS = 60_000;

function readSsoAttemptRecent(): boolean {
  try {
    const raw = sessionStorage.getItem(SSO_ATTEMPT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { at?: number };
    return typeof parsed.at === 'number' && Date.now() - parsed.at < SSO_LOOP_WINDOW_MS;
  } catch {
    return true;
  }
}

function writeSsoAttempt(next: string): boolean {
  try {
    sessionStorage.setItem(SSO_ATTEMPT_KEY, JSON.stringify({ next, at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

function hasFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function consumeFlag(key: string): boolean {
  try {
    const active = sessionStorage.getItem(key) === '1';
    if (active) sessionStorage.removeItem(key);
    return active;
  } catch {
    return false;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [bootstrap, setBootstrap] = useState<DashboardBootstrap | null>(null);
  const [contextRevision, setContextRevision] = useState<number | null>(null);
  const [savedContext, setSavedContext] = useState<SavedWorkContext>(null);
  const [contextError, setContextError] = useState<string>();
  const [loadError, setLoadError] = useState<unknown>(null);
  const [authState, setAuthState] = useState<'idle' | 'redirecting' | 'expired' | 'failed'>('idle');
  const authStateRef = useRef<'idle' | 'redirecting' | 'expired' | 'failed'>('idle');
  const hadSessionRef = useRef(false);
  const { dirty, confirm } = useNavigationGuard();
  const location = useLocation();
  const navigate = useNavigate();
  const next = location.pathname + location.search;

  function updateAuthState(nextState: 'idle' | 'redirecting' | 'expired' | 'failed') {
    authStateRef.current = nextState;
    setAuthState(nextState);
  }

  function handleUnauthenticated() {
    const current = authStateRef.current;
    if (current === 'redirecting' || current === 'expired' || current === 'failed') return;
    setBootstrap(null);
    setLoadError(null);
    if (hadSessionRef.current) {
      updateAuthState('expired');
      return;
    }
    const justLoggedOut = hasFlag(LOGGED_OUT_KEY);
    const ssoFailed = consumeFlag(SSO_FAILED_KEY);
    const loopDetected = readSsoAttemptRecent();
    if (justLoggedOut || ssoFailed || loopDetected) {
      updateAuthState(justLoggedOut ? 'expired' : 'failed');
      return;
    }
    if (!writeSsoAttempt(next)) {
      updateAuthState('failed');
      return;
    }
    updateAuthState('redirecting');
    window.location.replace(loginHref(next));
  }

  const refresh = useSessionRevalidation(
    async signal => {
      const results = await Promise.allSettled([
        api<DashboardBootstrap>(`/bootstrap${location.search}`, { signal }),
        sharedApi('/work-context', workContextSnapshotSchema, { signal }),
      ]);
      const [dashboard, context] = results;
      if (dashboard.status === 'rejected') throw dashboard.reason;
      if (context.status === 'rejected' && isAuthExpired(context.reason)) throw context.reason;
      return { dashboard: dashboard.value, context };
    },
    ({ dashboard, context }) => {
      hadSessionRef.current = true;
      applyTheme(dashboard.snapshot.account.theme);
      persistTheme(dashboard.snapshot.account.theme);
      setBootstrap(dashboard);
      identifyUser(dashboard.snapshot.account);
      setLoadError(null);
      updateAuthState('idle');
      try {
        sessionStorage.removeItem(SSO_ATTEMPT_KEY);
        sessionStorage.removeItem(LOGGED_OUT_KEY);
        sessionStorage.removeItem(SSO_FAILED_KEY);
      } catch {
      }
      if (context.status === 'fulfilled') { setContextRevision(context.value.revision); setSavedContext(context.value.context); setContextError(undefined); }
      else { contextReadFailed(context.reason); }
    },
    error => {
      if (isAuthExpired(error) && !(bootstrap && dirty)) { handleUnauthenticated(); return; }
      setLoadError(error);
    },
    next,
  );
  const expired = isAuthExpired(loadError);
  useEffect(() => { if (expired && !dirty) handleUnauthenticated(); }, [expired, dirty]);
  useEffect(() => onSignedIn(() => void refresh()), [refresh]);
  const theme = bootstrap?.snapshot.account.theme;
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
  }, [theme]);
  function contextReadFailed(error: unknown): number | null {
    setContextError(errorMessage(error));
    if (!(error instanceof ApiClientError) || (error.status !== 403 && error.status !== 404)) return null;
    setSavedContext(null);
    const current = workContextRevisionSchema.safeParse(error.details);
    const revision = current.success ? current.data.revision : null;
    setContextRevision(revision);
    return revision;
  }
  async function refreshContext() {
    try {
      const value = await sharedApi('/work-context', workContextSnapshotSchema);
      setContextRevision(value.revision); setSavedContext(value.context); setContextError(undefined);
    } catch (error) { contextReadFailed(error); }
  }
  async function selectWorkspace(context: NonNullable<SavedWorkContext>) {
    const proceed = await new Promise<boolean>(resolve => confirm(() => resolve(true), () => resolve(false)));
    if (!proceed) return;
    let revision = contextRevision;
    if (revision === null) {
      try {
        const current = await sharedApi('/work-context', workContextSnapshotSchema);
        revision = current.revision; setContextRevision(revision);
      } catch (error) {
        revision = contextReadFailed(error);
        if (revision === null) throw error;
      }
    }
    try {
      const value = await sharedApi('/work-context', workContextSnapshotSchema, { method: 'PUT', ...jsonBody({ context, expectedRevision: revision }) });
      setContextRevision(value.revision); setSavedContext(value.context); setContextError(undefined);
      navigate(`/app${contextSearch({ circleId: context.circleId, ...(context.workId ? { workId: context.workId } : {}) }, 'logset')}`, { state: { workContextConfirmed: true } });
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'CONTEXT_CONFLICT') {
        const latest = workContextSnapshotSchema.safeParse(error.details);
        if (latest.success) setContextRevision(latest.data.revision);
      }
      setContextError(errorMessage(error)); throw error;
    }
  }
  async function saveTheme(nextTheme: Theme) {
    const previous = bootstrap!.snapshot.account.theme;
    const apply = (value: Theme) => setBootstrap(current => current && ({ ...current, snapshot: { ...current.snapshot, account: { ...current.snapshot.account, theme: value } } }));
    apply(nextTheme);
    applyTheme(nextTheme);
    try {
      await sharedApi('/theme', themeSaveResponseSchema, { method: 'PUT', ...jsonBody({ theme: nextTheme }) });
      persistTheme(nextTheme);
    } catch (error) {
      apply(previous);
      applyTheme(previous);
      throw error;
    }
  }

  function startManualSignIn() {
    try {
      sessionStorage.removeItem(LOGGED_OUT_KEY);
      sessionStorage.removeItem(SSO_FAILED_KEY);
      writeSsoAttempt(next);
    } catch {
    }
    window.location.replace(loginHref(next));
  }

  const notice = loadError !== null && <ErrorNotice error={loadError} action={<Button variant="secondary" size="sm" onClick={() => void refresh()}>再読み込み</Button>} />;
  const outputs = bootstrap?.outputs;
  const detail = bootstrap?.detail;
  const dashboard = useMemo(() => outputs === undefined || detail === undefined ? null : { outputs, detail }, [outputs, detail]);
  if (authState === 'redirecting') return <AppShellLoading />;
  if (authState === 'expired') {
    return (
      <ExpiredScreen
        service="logset"
        termsHref={`${ACCOUNT_ORIGIN}/terms/logset`}
        privacyHref={`${ACCOUNT_ORIGIN}/privacy/logset`}
        supportHref={supportHref('logset')}
        onPrimary={startManualSignIn}
      />
    );
  }
  if (authState === 'failed') {
    return (
      <StatusLayout icon={<WarningCircle size={26} />} title="ログインできませんでした">
        <AccountSignInButton href={loginHref(next)} />
      </StatusLayout>
    );
  }
  if (loadError && !bootstrap) return <StatusLayout icon={<WarningCircle size={26} />} title="読み込めませんでした" message={<span role="alert">{errorMessage(loadError)}</span>}><Button variant="secondary" size="lg" block onClick={() => void refresh()}>再読み込み</Button></StatusLayout>;
  if (!bootstrap || !dashboard) return <AppShellLoading />;
  const value: SessionContextValue = { snapshot: bootstrap.snapshot, dashboard, selection: dashboardSelection(bootstrap.snapshot.circles, location.search, savedContext), notice, contextError, selectWorkspace, refreshContext, saveTheme };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
export function useSession(): SessionContextValue {
  const value = useContext(SessionContext); if (!value) throw new Error('SessionProvider is required'); return value;
}
