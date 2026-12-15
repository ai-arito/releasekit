import { ArrowRight, Copy, Globe, LinkSimple, SlidersHorizontal } from '@phosphor-icons/react';
import { useEffect, useState, type MouseEvent } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  AppShell as SharedAppShell, AccountMenu, LogoutDialog, OnboardingTour, WorkspaceSwitcher, SidebarFooter, SidebarSwitchButton,
  SearchButton, CommandPalette, ServiceGlyph, useCommandPalette, useNavigationGuard,
  type OnboardingStep, type PaletteItem, type PaletteAiAvailability, type SidebarDocItem,
} from '@service-arito/ui';
import { contextSearch, settingsHref } from '@service-arito/brand';
import { supportHref, type SettingsScreenId } from '@service-arito/brand/contracts';
import { intentStatusSchema, intentRequestSchema, intentResultSchema, intentSelectionSchema, paletteSearchRequestSchema, paletteSearchResponseSchema } from '../../shared/cross-service';
import { WorkTabs } from '../components/service-navigation';
import { DashboardCommandsProvider, useDashboardCommands } from '../context/dashboard-commands';
import { LOGGED_OUT_KEY, SSO_ATTEMPT_KEY, useSession } from '../context/session-context';
import { FeedbackDialog } from '../components/feedback-dialog';
import { ChangelogDialog } from '../components/changelog-button';
import { feedbackAvailable } from '../lib/analytics';
import { api, errorMessage, jsonBody } from '../lib/api';
import { sharedApi } from '../lib/shared-api';
import { useWorkSummaries } from '../lib/work-summaries';
import { version } from '../../package.json';

const groups = [{ id: 'screens', label: '画面' }, { id: 'actions', label: '操作' }, { id: 'circles', label: 'サークル' }, { id: 'works', label: '作品' }, { id: 'links', label: 'リンク' }, { id: 'banners', label: 'バナー' }, { id: 'entries', label: '更新履歴' }, { id: 'clips', label: 'エラー監視' }, { id: 'members', label: 'メンバー' }];
const screenLabels: Record<SettingsScreenId, string> = {
  'account.profile': 'プロフィール', 'account.security': 'ログインとセキュリティ', 'account.integrations': '許可したアプリ',
  'circles.list': 'サークル', 'circle.members': 'メンバー', 'circle.invitations': '招待', 'circle.permissions': '権限',
  'circle.works': '作品', 'circle.integrations': 'API 連携', 'circle.settings': 'サークル設定', 'work.settings': '作品設定',
};
const LOGSET_DOCS: readonly SidebarDocItem[] = [
  { id: 'guide', label: '公開ページの使い方', href: '/docs/guide', audience: 'all' },
  { id: 'public-docs', label: '公開 JSON の仕様', href: '/docs/guide#developer', audience: 'developer' },
  { id: 'mcp-docs', label: 'API・MCP 連携', href: '/docs/mcp/setup.md', external: true, audience: 'developer' },
];
const LOGSET_ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    title: '履歴をタイムライン管理',
    description: '公開・予約・下書きを一覧',
    visual: (
      <div className="ob-vis ob-vis--timeline">
        <div className="ob-vis__tl-row is-active">
          <span className="vdot vdot--sm vdot--active" />
          <span className="ob-vis__ver num">v1.2.0</span>
          <span className="ob-vis__line ob-vis__line--lg" />
        </div>
        <div className="ob-vis__tl-row">
          <span className="vdot vdot--sm vdot--scheduled" />
          <span className="ob-vis__ver num">v1.3.0</span>
          <span className="ob-vis__line ob-vis__line--md" />
        </div>
        <div className="ob-vis__tl-row">
          <span className="vdot vdot--sm vdot--empty" />
          <span className="ob-vis__ver num">v1.4.0</span>
          <span className="ob-vis__line ob-vis__line--sm" />
        </div>
      </div>
    ),
  },
  {
    title: '公開ページをすぐ共有',
    description: 'URL を貼るだけで閲覧可能',
    visual: (
      <div className="ob-vis ob-vis--page">
        <div className="ob-vis__urlbar">
          <Globe size={13} />
          <span className="ob-vis__url num">logset.releasekit.example.com/p/…</span>
          <Copy size={12} />
        </div>
        <div className="ob-vis__card">
          <span className="ob-vis__line ob-vis__line--md" />
          <span className="ob-vis__line ob-vis__line--lg" />
          <span className="ob-vis__line ob-vis__line--sm" />
        </div>
      </div>
    ),
  },
  {
    title: '固定リンクで差し替え不要',
    description: 'li1 固定 URL で常時表示',
    visual: (
      <div className="ob-vis ob-vis--link">
        <span className="ob-vis__chip">
          <LinkSimple size={13} />
          <span className="num">links.releasekit.example.com/…</span>
        </span>
        <ArrowRight size={14} className="ob-vis__arrow" />
        <span className="ob-vis__chip is-active">
          <Globe size={13} />
          <span className="vdot vdot--sm vdot--active" />
        </span>
      </div>
    ),
  },
];

export function AppShell() { return <DashboardCommandsProvider><Shell /></DashboardCommandsProvider>; }
function Shell() {
  const { snapshot, selection, notice, contextError, selectWorkspace, refreshContext, saveTheme } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const { openSettings } = useDashboardCommands();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [aiAvailability, setAiAvailability] = useState<PaletteAiAvailability>({ enabled: false, reason: '取得中' });
  const { confirm, allowUnload } = useNavigationGuard();
  const palette = useCommandPalette();
  const { context: saved, selectedWork } = selection;
  const context = saved ? { circleId: saved.circleId, ...(saved.workId ? { workId: saved.workId } : {}) } : {};
  const inboxTargets = saved?.workId ? [{ circleId: saved.circleId, workId: saved.workId }] : [];
  const inboxSummary = useWorkSummaries(inboxTargets);
  const inboxClip = inboxSummary.works[0]?.services.clip;
  const inboxCount = inboxClip?.status === 'ready' ? inboxClip.value.attention.value : null;
  const appHref = `/app${contextSearch(context, 'logset')}`;
  const returnTo = `https://logset.releasekit.example.com${appHref}`;
  useEffect(() => {
    if (!palette.open) return;
    const abort = new AbortController();
    setAiAvailability({ enabled: false, reason: '取得中' });
    sharedApi('/intent', intentStatusSchema, { signal: abort.signal }).then(value => {
      if (!abort.signal.aborted) setAiAvailability(value.enabled ? { enabled: true } : { enabled: false, reason: '未設定' });
    }).catch(error => { if (!abort.signal.aborted) setAiAvailability({ enabled: false, reason: errorMessage(error) }); });
    return () => abort.abort();
  }, [palette.open]);
  async function logout(_scope: 'local' | 'all') {
    await api('/auth/logout', { method: 'POST', ...jsonBody({ scope: 'all' }) });
    try {
      sessionStorage.removeItem(SSO_ATTEMPT_KEY);
      sessionStorage.setItem(LOGGED_OUT_KEY, '1');
    } catch {
    }
    allowUnload();
    window.location.replace(`/logged-out?next=${encodeURIComponent(appHref)}`);
  }
  function openHref(href: string) {
    confirm(() => { allowUnload(); window.location.assign(href); });
  }
  function handleBrandClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    confirm(() => { navigate('/app'); });
  }
  const items: PaletteItem[] = openSettings ? [{ id: 'logset:settings', group: 'actions', title: '項目設定', icon: <SlidersHorizontal size={20} />, onSelect: openSettings }] : [];
  async function search(query: string, signal: AbortSignal) {
    const input = paletteSearchRequestSchema.safeParse({ query, context: saved, limit: 50 });
    if (!input.success) throw new Error('検索は200文字以内で入力してください。');
    const result = await sharedApi('/search', paletteSearchResponseSchema, { method: 'POST', signal, ...jsonBody(input.data) });
    return { items: result.results.map(item => ({ ...item, icon: <ServiceGlyph icon={item.service === 'li1' ? 'link' : item.service === 'logset' ? 'history' : item.service} size={20} />, onSelect: () => openHref(item.href) })), services: result.services, hasMore: result.hasMore };
  }
  async function aiSearch(query: string, signal: AbortSignal) {
    const target = context;
    const input = intentRequestSchema.safeParse({ text: query, ...target });
    if (!input.success) throw new Error('やりたいことを200文字以内で入力してください。');
    const result = await sharedApi('/intent', intentResultSchema, { method: 'POST', signal, ...jsonBody(input.data) });
    return { outcome: result.outcome, items: result.screenIds.map(screenId => ({
      id: `ai:${screenId}`, group: 'screens', title: screenLabels[screenId], icon: <ServiceGlyph icon="account" size={20} />,
      onSelect: async () => {
        const selection = await sharedApi(`/intent/${result.requestId}/select`, intentSelectionSchema, { method: 'POST', ...jsonBody({ screenId, ...target }) });
        openHref(`https://account.releasekit.example.com${selection.path}`);
      },
    })) };
  }
  const menu = (variant: 'sidebar' | 'header') => (
    <AccountMenu
      variant={variant}
      user={{ name: snapshot.account.displayName, email: snapshot.account.email, avatarUrl: snapshot.account.avatarUrl }}
      theme={snapshot.account.theme}
      onThemeChange={saveTheme}
      settingsHref={settingsHref('/app/account/profile', context, 'logset', returnTo)}
      securityHref={settingsHref('/app/account/security', context, 'logset', returnTo)}
      integrationsHref={settingsHref('/app/account/integrations', context, 'logset', returnTo)}
      onLogout={() => confirm(() => setLogoutOpen(true))}
      version={version}
      onChangelog={() => setChangelogOpen(true)}
      onReplayOnboarding={() => setOnboardingOpen(true)}
      docs={LOGSET_DOCS}
      developerMode={snapshot.account.developerMode}
      supportHref={supportHref('logset')}
      onFeedback={feedbackAvailable() ? () => setFeedbackOpen(true) : undefined}
      termsHref="https://account.releasekit.example.com/terms/logset"
      privacyHref="https://account.releasekit.example.com/privacy/logset"
    />
  );
  const workspaceSwitcher = <WorkspaceSwitcher circles={snapshot.circles.filter(circle => circle.permissions.includes('logset.view')).map(circle => ({ id: circle.id, name: circle.name, iconUrl: circle.iconUrl, roleLabel: circle.role === 'owner' ? 'オーナー' : circle.role === 'admin' ? '管理者' : undefined }))} works={selection.works.map(work => ({ id: work.id, circleId: work.circle.id, name: work.name, iconUrl: work.iconUrl }))} value={saved} onSelect={selectWorkspace} error={contextError} onRetry={() => void refreshContext()} requiredWork managementHref={settingsHref('/app', context, 'logset', returnTo)} />;
  const breadcrumb = (
    <>
      {selectedWork && <span>{selectedWork.circle.name}<span className="topbar__sep" aria-hidden="true"> / </span></span>}
      {selectedWork && <span>{selectedWork.name}<span className="topbar__sep" aria-hidden="true"> / </span></span>}
      <span className="topbar__title">更新履歴</span>
    </>
  );
  const workspaceSwitchAction = snapshot.workspaceSwitch
    ? <SidebarSwitchButton {...snapshot.workspaceSwitch} />
    : undefined;
  return <>
    <SharedAppShell service="logset" brandHref="/app" onBrandClick={handleBrandClick} routeKey={location.pathname + location.search} title={selectedWork ? `${selectedWork.name} | 更新履歴` : '更新履歴'} breadcrumb={breadcrumb} contentWidth="narrow" navigationLabel="更新履歴ナビゲーション"
      mobileEnd={<><SearchButton variant="mobile" onClick={palette.show} />{menu('header')}</>}
      onSearch={palette.show}
      workspace={workspaceSwitcher}
      navigation={null}
      tabs={<WorkTabs variant="sidebar" services={snapshot.services} context={context} inboxCount={inboxCount} />}
      mobileTabs={<WorkTabs variant="mobile" services={snapshot.services} context={context} inboxCount={inboxCount} />}
      footer={<SidebarFooter accountMenu={menu('sidebar')} switchAction={workspaceSwitchAction} />}
    >{notice}<Outlet /></SharedAppShell>
    <CommandPalette open={palette.open} onClose={palette.close} groups={groups} items={items} onSearch={search} onAiSearch={aiSearch} aiAvailability={aiAvailability} />
    <LogoutDialog open={logoutOpen} onClose={() => setLogoutOpen(false)} logout={logout} />
    <OnboardingTour
      service="logset"
      storageKey="arito:onboarding:v1:logset"
      steps={LOGSET_ONBOARDING_STEPS}
      open={onboardingOpen}
      onClose={() => setOnboardingOpen(false)}
      autoOpen
    />
    <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} account={snapshot.account} />
    <ChangelogDialog open={changelogOpen} onClose={() => setChangelogOpen(false)} />
  </>;
}
