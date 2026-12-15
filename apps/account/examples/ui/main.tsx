import { Input } from '@service-arito/ui';
import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  ArrowUpRight,
  ArrowsClockwise,
  BookOpen,
  CaretDown,
  CaretRight,
  ClockCounterClockwise,
  DiscordLogo,
  Envelope,
  ChatCircleText,
  DownloadSimple,
  Gear,
  GithubLogo,
  GoogleLogo,
  Images,
  Kanban,
  Link as LinkIcon,
  Lifebuoy,
  Plus,
  Question,
  Robot,
  SlidersHorizontal,
  SquaresFour,
  Tray,
  UserCircle,
  UsersThree,
  WarningCircle,
} from "@phosphor-icons/react";
import { getService, LISTED_SERVICES, type Theme } from "@service-arito/brand";
import {
  HUB_SERVICES,
  supportHref,
  type SavedWorkContext,
  type UnifiedServiceId,
  type WorkServiceSummary,
} from "@service-arito/brand/contracts";
import {
  AccountMenu,
  AppShell,
  Avatar,
  Brand,
  Button,
  buttonClass,
  ChangelogModal,
  CommandPalette,
  ConfirmDialog,
  ContextBar,
  DisabledLinkScreen,
  EmptyState,
  ExpiredScreen,
  ExtraNavigation,
  FeedbackDialog,
  IconButton,
  LoadErrorScreen,
  LoginScreen,
  LogoutDialog,
  Modal,
  Notice,
  PageHeading,
  RelatedPanel,
  SearchButton,
  Segments,
  ServiceGlyph,
  ServiceNavigation,
  ServiceRail,
  SidebarFooter,
  SidebarNavigation,
  SidebarSwitchButton,
  SignedOutScreen,
  SummaryCell,
  Surface,
  Tabs,
  Tag,
  Text,
  ToastProvider,
  UIProvider,
  WorkTabs,
  WorkspaceSwitcher,
  useCommandPalette,
  useToast,
  type ExtraNavSection,
  type PaletteItem,
  type SidebarNavItem,
} from "@service-arito/ui";
import {
  BANNERS,
  CIRCLES,
  CLIPS,
  ENTRIES,
  FAQ,
  GUIDES,
  LINKS,
  SUMMARIES,
  USER,
  VERSIONS,
  WORKS,
} from "./samples";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";
import "./style.css";
import { ClipHealth, ServiceExample } from "./service-pages";
const params = new URLSearchParams(location.search);
const initial = params.get("start") ?? "account";
const initialTheme = params.get("theme") ?? "dark";
if (!["light", "dark", "system"].includes(initialTheme))
  throw new Error("Invalid theme");
document.documentElement.dataset.theme = initialTheme;
const SERVICE_TITLES = {
  account: "概要",
  li1: "リンク",
  banner: "バナー",
  logset: "更新履歴",
  clip: "要確認",
};
const GROUPS = [
  { id: "screens", label: "画面・操作" },
  { id: "circles", label: "サークル" },
  { id: "works", label: "作品" },
  { id: "links", label: "リンク" },
  { id: "banners", label: "バナー" },
  { id: "entries", label: "更新履歴" },
  { id: "clips", label: "エラー監視" },
  { id: "members", label: "メンバー" },
];
function Preview() {
  const url = new URL(location.href);
  url.searchParams.delete("device");
  url.searchParams.set("embedded", "1");
  return (
    <div className="gallery-preview">
      <iframe title="モバイルプレビュー" src={url.href} />
    </div>
  );
}
function Sample() {
  const [service, setService] = useState<UnifiedServiceId>(
    LISTED_SERVICES.some((s) => s.id === initial)
      ? (initial as UnifiedServiceId)
      : "account",
  );
  const [screen, setScreen] = useState(
    initial === "support" ? "support" : SERVICE_TITLES[service],
  );
  const [outside, setOutside] = useState(
    ["login", "signed-out", "expired", "error", "gone"].includes(initial)
      ? initial
      : null,
  );
  const [theme, setTheme] = useState<Theme>(initialTheme as Theme);
  const [context, setContext] = useState<SavedWorkContext>({
    circleId: "c1",
    workId: "w1",
  });
  const [modal, setModal] = useState<string | null>(null);
  const [nested, setNested] = useState(false);
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState("all");
  const [fail, setFail] = useState(false);
  const [lastAction, setLastAction] = useState("");
  const [summaryState, setSummaryState] = useState("ready");
  const [changelogState, setChangelogState] = useState("ready");
  const palette = useCommandPalette();
  const { showToast } = useToast();
  const components = params.get("view") === "components";
  const headerShell = params.get("shell") === "header";
  const extraNavMode = params.get("extraNav");
  const footerSwitchMode = params.get("footerSwitch");
  const defaultCollapsed = params.get("defaultCollapsed") === "1";
  const [autoCollapseSidebar, setAutoCollapseSidebar] = useState(
    params.get("autoCollapseSidebar") === "1",
  );
  const showAutoCollapseControl = params.get("autoCollapseDemo") === "1";
  const productLabel = params.get("productLabel") || undefined;
  const extraSections: ExtraNavSection[] | undefined = extraNavMode
    ? [
        {
          id: "extra-primary",
          label: "Extra",
          items: [
            { id: "ex-workspace", label: "Workspace", href: "/extra/workspace", icon: "workspace" },
            {
              id: "ex-tasks",
              label: "Tasks",
              href: "/extra/tasks",
              icon: "issue",
              active: extraNavMode === "1" || extraNavMode === "parent",
              children: [
                { id: "ex-tasks-all", label: "All Tasks", href: "/extra/tasks/all", active: false },
                { id: "ex-tasks-recurring", label: "Recurring", href: "/extra/tasks/recurring", active: extraNavMode === "child" },
              ],
            },
            { id: "ex-timer", label: "Timer", href: "https://example.com/timer", icon: "timer" },
            { id: "ex-library", label: "Library", href: "https://example.com/library", icon: "library" },
            { id: "ex-unsafe-http", label: "Unsafe HTTP", href: "http://example.com/insecure", icon: "tool" },
            { id: "ex-unsafe-js", label: "Unsafe Script", href: "javascript:alert(1)", icon: "tool" },
            { id: "ex-unsafe-proto", label: "Unsafe Protocol", href: "//evil.example/x", icon: "grid" },
          ],
        },
        {
          id: "extra-secondary",
          label: "Section Two",
          items: [
            { id: "ex-chart", label: "Analytics", href: "/extra/analytics", icon: "chart" },
            {
              id: "ex-tools",
              label: "Tools",
              href: "/extra/tools",
              icon: "tool",
              children: [{ id: "ex-tools-sub", label: "Sub Tool", href: "/extra/tools/sub" }],
            },
            { id: "ex-grid", label: "Overview", href: "/extra/overview", icon: "grid" },
          ],
        },
        {
          id: "extra-blocked",
          label: "Blocked Only",
          items: [{ id: "ex-unsafe-data", label: "Unsafe Data", href: "data:text/html,xss" }],
        },
      ]
    : undefined;
  function record(action: string) {
    setLastAction(action);
  }
  async function action(name: string) {
    await new Promise((r) => setTimeout(r, 120));
    if (fail) throw new Error("処理に失敗しました。再試行してください。");
    record(name);
  }
  function navigate(s: UnifiedServiceId, label = SERVICE_TITLES[s]) {
    setService(s);
    setScreen(label);
    setFilter("all");
    setTab("all");
  }
  const currentWork = WORKS.find((w) => w.id === context?.workId);
  const currentCircle = CIRCLES.find((c) => c.id === context?.circleId);
  const summaries = currentWork
    ? SUMMARIES[currentWork.id as keyof typeof SUMMARIES]
    : null;
  const stateSummaries: WorkServiceSummary = {
    li1: { status: "forbidden" },
    banner: { status: "not-used" },
    logset: { status: "failed", code: "SERVICE_UNAVAILABLE", retryable: true },
    clip: {
      status: "ready",
      value: {
        attention: { value: 100, precision: "at-least" },
        unresolved: { value: 100, precision: "at-least" },
      },
    },
  };
  const componentSummaries: WorkServiceSummary = summaryState === "states" ? stateSummaries : {
    ...SUMMARIES.w1,
    banner: summaryState === "zero" || summaryState === "scheduled" ? {
      status: "ready", value: {
        live: { value: 0, precision: "exact" },
        scheduled: { value: summaryState === "scheduled" ? 1 : 0, precision: "exact" },
      },
    } : summaryState === "limited" ? {
      status: "ready", value: {
        live: { value: 100, precision: "at-least" },
        scheduled: { value: 100, precision: "at-least" },
      },
    } : SUMMARIES.w1.banner,
  };

  const href = (s: UnifiedServiceId) =>
    `?start=${s}&theme=${theme}${params.has("embedded") ? "&embedded=1" : ""}`;
  const railLink = (
    s: ReturnType<typeof getService>,
    props: React.AnchorHTMLAttributes<HTMLAnchorElement>,
  ) => (
    <a
      {...props}
      href={href(s.id as UnifiedServiceId)}
      onClick={(e) => {
        e.preventDefault();
        navigate(s.id as UnifiedServiceId);
      }}
    />
  );
  const navItems: SidebarNavItem[] =
    service === "account"
      ? [
          {
            id: "overview",
            label: "概要",
            icon: <SquaresFour size={18} />,
            href: "#overview",
            active: screen === "概要",
          },
          {
            id: "circles",
            label: "サークル",
            detail: currentCircle?.name,
            icon: <UsersThree size={18} />,
            href: "#circles",
            children: [
              "概要",
              "メンバー",
              "権限",
              "作品",
              "外部連携",
              "設定",
            ].map((label, i) => ({
              id: `circle-${i}`,
              label,
              href: `#circle-${i}`,
            })),
          },
          {
            id: "profile",
            label: "アカウント",
            icon: <UserCircle size={18} />,
            href: "#profile",
          },
          {
            id: "grants",
            label: "外部連携",
            icon: <Robot size={18} />,
            href: "#grants",
          },
        ]
      : service === "li1"
        ? [
            {
              id: "links",
              label: "固定リンク",
              icon: <LinkIcon size={18} />,
              href: "#links",
              active: true,
            },
          ]
        : service === "banner"
          ? [
              {
                id: "banners",
                label: "バナー",
                icon: <Images size={18} />,
                href: "#banners",
                active: context?.workId !== null,
              },
              {
                id: "common",
                label: "サークル共通",
                icon: <UsersThree size={18} />,
                href: "#common",
                active: context?.workId === null,
              },
            ]
          : service === "logset"
            ? [
                {
                  id: "entries",
                  label: "更新履歴",
                  icon: <ClockCounterClockwise size={18} />,
                  href: "#entries",
                  active: screen === "更新履歴",
                },
                {
                  id: "fields",
                  label: "項目設定",
                  icon: <SlidersHorizontal size={18} />,
                  href: "#fields",
                },
              ]
            : [
                {
                  id: "attention",
                  label: "要確認",
                  icon: <WarningCircle size={18} />,
                  href: "#attention",
                  active: screen === "要確認",
                  badge: 3,
                },
                {
                  id: "cases",
                  label: "案件",
                  icon: <Kanban size={18} />,
                  href: "#cases",
                },
                {
                  id: "receive",
                  label: "受信",
                  icon: <Tray size={18} />,
                  href: "#receive",
                },
                {
                  id: "settings",
                  label: "設定",
                  icon: <Gear size={18} />,
                  href: "#settings",
                },
              ];
  const supportNav: SidebarNavItem[] = [
    {
      id: "faq",
      label: "よくある質問",
      href: "#faq",
      icon: <Question size={18} />,
      active: true,
    },
    {
      id: "contact",
      label: "お問い合わせ",
      href: "#contact",
      icon: <Envelope size={18} />,
    },
  ];
  const items = useMemo<PaletteItem[]>(
    () => [
      ...LISTED_SERVICES.map((s) => ({
        id: `screen-${s.id}`,
        group: "screens",
        title: SERVICE_TITLES[s.id as UnifiedServiceId],
        subtitle: s.name,
        icon: <ServiceGlyph icon={s.icon} size={17} />,
        onSelect: () => navigate(s.id as UnifiedServiceId),
      })),
      ...CIRCLES.map((c) => ({
        id: c.id,
        group: "circles",
        title: c.name,
        icon: <UsersThree size={17} />,
        onSelect: () => {
          setContext({ circleId: c.id, workId: null });
          record(c.name);
        },
      })),
      ...WORKS.map((w) => ({
        id: w.id,
        group: "works",
        title: w.name,
        subtitle: CIRCLES.find((c) => c.id === w.circleId)!.name,
        icon: <Avatar name={w.name} size="sm" square />,
        onSelect: () => {
          setContext({ circleId: w.circleId, workId: w.id });
          record(w.name);
        },
      })),
    ],
    [],
  );
  const remote = useMemo<PaletteItem[]>(
    () => [
      ...LINKS.filter((l) => l.workId === context?.workId).map((l) => ({
        id: `link-${l.code}`,
        group: "links",
        title: l.memo || l.code,
        subtitle: `links.releasekit.example.com/${l.code}`,
        icon: <LinkIcon size={17} />,
        onSelect: () => {
          navigate("li1");
          record(l.code);
        },
      })),
      ...BANNERS.filter((b) => b.workId === context?.workId).map((b) => ({
        id: b.id,
        group: "banners",
        title: b.label,
        subtitle: b.destination,
        icon: <Images size={17} />,
        onSelect: () => {
          navigate("banner");
          record(b.id);
        },
      })),
      ...ENTRIES.filter((e) => e.workId === context?.workId).map((e) => ({
        id: `entry-${e.version}`,
        group: "entries",
        title: `v${e.version} ${e.title}`,
        subtitle: WORKS.find((w) => w.id === e.workId)!.name,
        icon: <ClockCounterClockwise size={17} />,
        onSelect: () => {
          navigate("logset");
          record(e.version);
        },
      })),
      ...CLIPS.filter((c) => c.workId === context?.workId).map((c, i) => ({
        id: `clip-${i}`,
        group: "clips",
        title: c.excerpt,
        subtitle: c.source,
        icon: <ServiceGlyph icon="clip" size={17} />,
        onSelect: () => {
          navigate("clip");
          record(c.source);
        },
      })),
      {
        id: "member-aoi",
        group: "members",
        title: USER.name,
        subtitle: USER.email,
        icon: <UserCircle size={17} />,
        onSelect: () => {
          navigate("account", "メンバー");
          record(USER.name);
        },
      },
    ],
    [context?.workId],
  );
  const accountMenu = (variant: "sidebar" | "header") => (
    <AccountMenu
      user={{ ...USER, email: "arito-unified-account-long-name-with-many-hyphens@example.com" }}
      version={VERSIONS[service]}
      onChangelog={() => setModal("changelog")}
      docs={[
        { id: "integrations", label: "API 連携ガイド", href: "https://account.releasekit.example.com/docs/integrations/setup.md", external: true },
        { id: "ai-search", label: "AI 検索について", href: "https://account.releasekit.example.com/ai-search", external: true },
      ]}
      supportHref="?start=support"
      onFeedback={() => setModal("feedback")}
      theme={theme}
      variant={variant}
      settingsHref="#profile"
      onLogout={() => setModal("logout")}
      onThemeChange={async (t) => {
        await action(`theme:${t}`);
        setTheme(t);
        document.documentElement.dataset.theme = t;
      }}
      termsHref="https://account.releasekit.example.com/terms"
      privacyHref="https://account.releasekit.example.com/privacy"
      legalExtra={<a href="https://account.releasekit.example.com/tokushoho">特定商取引法</a>}
    />
  );
  const workspaceNode = screen === "support" ? (
    <span className="support-context">
      <Lifebuoy size={18} aria-hidden="true" />
      サポート
    </span>
  ) : (
    <WorkspaceSwitcher
      managementHref="?start=account"
      requiredWork={service === "clip" || service === "logset"}
      circles={CIRCLES}
      works={WORKS}
      value={context}
      noneLabel={
        service === "account"
          ? "サークル全体"
          : service === "li1"
            ? "すべての作品"
            : service === "banner"
              ? "サークル共通"
              : undefined
      }
      onSelect={async (c) => {
        await action(`context:${c.circleId}:${c.workId}`);
        setContext(c);
      }}
    />
  );
  const footer = (
    <SidebarFooter
      accountMenu={accountMenu("sidebar")}
      switchAction={
        footerSwitchMode === "account" ? (
          <SidebarSwitchButton
            href="https://account.releasekit.example.com/"
            label="ReleaseKit"
            icon="account"
          />
        ) : footerSwitchMode ? (
          <SidebarSwitchButton
            href="https://example.com/workspace"
            label="Workspace へ切替"
            icon="workspace"
          />
        ) : undefined
      }
    />
  );
  const outsideProps = {
    service,
    supportHref: supportHref(service),
    termsHref: "https://account.releasekit.example.com/terms",
    privacyHref: "https://account.releasekit.example.com/privacy",
    onFeedback: () => setModal("feedback"),
  };
  const dialogs = (
    <>
      <Modal
        open={modal === "generic"}
        title="作品を編集"
        onClose={() => setModal(null)}
        footer={<>
          <Button variant="secondary" onClick={() => setNested(true)}>詳細</Button>
          <Button onClick={() => { showToast("保存しました"); record("generic:saved"); }}>保存</Button>
        </>}
      >
        <div className="dialog-form">
          <label className="field">
            <span>名前</span>
            <Input defaultValue="灯台守のレシピ" />
          </label>
        </div>
        <Modal
          open={modal === "generic" && nested}
          title="詳細"
          onClose={() => setNested(false)}
        >
          <Button onClick={() => showToast("詳細を保存しました")}>保存</Button>
        </Modal>
      </Modal>
      <ConfirmDialog
        open={modal === "confirm"}
        title="作品を削除しますか？"
        danger
        requiredName="灯台守のレシピ"
        confirmLabel="削除"
        impacts={["リンク・バナー・更新履歴", "エラー監視・案件"]}
        onClose={() => setModal(null)}
        onConfirm={() => action("confirm:deleted")}
      />
      <LogoutDialog
        open={modal === "logout"}
        onClose={() => setModal(null)}
        logout={async (scope) => {
          await action(`logout:${scope}`);
          setOutside("signed-out");
        }}
      />
      <FeedbackDialog
        open={modal === "feedback"}
        onClose={() => setModal(null)}
        onSubmit={() => action("feedback:sent")}
        captureScreenshot={async () => {
          await action("feedback:captured");
          const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#121212"/><text x="24" y="60" fill="#f2f2f2" font-size="24">灯台守のレシピ</text></svg>';
          return new Blob([svg], { type: "image/svg+xml" });
        }}
      />
      <ChangelogModal
        open={modal === "changelog"}
        currentVersion={VERSIONS[service]}
        loading={changelogState === "loading"} error={changelogState === "error" ? "取得失敗" : undefined} empty={changelogState === "empty"}
        onRetry={() => setChangelogState("ready")}
        onClose={() => setModal(null)}
        entries={[
          {
            version: VERSIONS[service],
            date: "2026年9月30日",
            type: "改善",
            title: "文字とボタンを見やすく",
            body: "ライト・ダークの両方で、補足の文字・ボタン・入力欄のコントラストを上げました。",
          },
          {
            version: "1.1.0",
            date: "2026年9月12日",
            type: "機能追加",
            title: "作業対象をすべてのサービスで共通に",
            body: "サークルと作品の選択が、ほかのサービスにも引き継がれるようになりました。",
          },
          {
            version: "1.0.0",
            date: "2026年8月28日",
            type: "不具合修正",
            body: "モバイルでメニューを閉じたあと、操作中の位置が失われる問題を修正しました。",
          },
        ]}
      />
      <CommandPalette
        open={palette.open}
        onClose={palette.close}
        groups={GROUPS}
        items={items}
        onSearch={async (q, signal) => {
          await new Promise((r) => setTimeout(r, q === "Steam" ? 350 : 80));
          if (signal.aborted) return [];
          return { services: fail ? { banner: "failed", logset: "forbidden", clip: "not-used", li1: "ready" } : {}, hasMore: fail, items: q
            ? remote.filter((i) =>
                `${i.title} ${i.subtitle}`
                  .toLowerCase()
                  .includes(q.toLowerCase()),
              )
            : [] };
        }}
        aiAvailability={{ enabled: !fail, reason: fail ? "予算上限" : undefined }}
        onAiSearch={async (query, signal) => {
          await action(`ai:${query}`);
          return {
            outcome: "screen",
            items: signal.aborted
              ? []
              : [
                  {
                    id: "ai-security",
                    group: "screens",
                    title: "ログインとセキュリティ",
                    icon: <Gear size={17} />,
                    onSelect: () =>
                      navigate("account", "ログインとセキュリティ"),
                  },
                ],
          };
        }}
      />
    </>
  );
  if (outside) {
    return (
      <>
        {outside === "login" ? (
          <LoginScreen
            {...outsideProps}
            service="li1"
            onPasskey={() => record("login:passkey")}
            onEmail={() => setModal("generic")}
            createAccountHref="#create-account"
            providers={[
              {
                id: "google",
                label: "Google",
                icon: <GoogleLogo size={18} />,
                onClick: () => record("login:google"),
              },
              {
                id: "discord",
                label: "Discord",
                icon: <DiscordLogo size={18} />,
                onClick: () => record("login:discord"),
              },
              {
                id: "github",
                label: "GitHub",
                icon: <GithubLogo size={18} />,
                onClick: () => record("login:github"),
              },
            ]}
          />
        ) : outside === "signed-out" ? (
          <SignedOutScreen
            {...outsideProps}
            service="li1"
            onPrimary={() => setOutside("login")}
            secondary={
              <Button variant="secondary" onClick={() => setModal("logout")}>
                全サービスからログアウト
              </Button>
            }
          />
        ) : outside === "expired" ? (
          <ExpiredScreen
            {...outsideProps}
            service="banner"
            onPrimary={() => setOutside("login")}
            secondary={
              <Button
                variant="secondary"
                onClick={() => {
                  record("expired:retry");
                  setOutside(null);
                }}
              >
                再試行
              </Button>
            }
          />
        ) : outside === "error" ? (
          <LoadErrorScreen
            {...outsideProps}
            service="logset"
            onPrimary={() => {
              record("error:retry");
              setOutside(null);
            }}
            secondary={
              <a className={buttonClass({ variant: "secondary", size: "lg", block: true })} href={supportHref("logset")}>
                サポート
              </a>
            }
            note="LOAD_FAILED · 2026/10/02 14:03"
          />
        ) : (
          <DisabledLinkScreen
            supportHref={supportHref("li1")}
            termsHref={outsideProps.termsHref}
            privacyHref={outsideProps.privacyHref}
            contactHref="mailto:support@releasekit.app"
            contactLabel="support@releasekit.app"
            linkLabel="links.releasekit.example.com/Rt9yU0p"
            onFeedback={outsideProps.onFeedback}
          />
        )}
        {dialogs}
      </>
    );
  }
  return (
    <>
      <AppShell
        service={service}
        title={components ? "共通 UI" : screen}
        routeKey={`${service}:${screen}:${context?.workId}`}
        brand={screen === "support" ? <Brand service="account" /> : undefined}
        mobileBrand={
          screen === "support" ? <Brand service="account" /> : undefined
        }
        productLabel={productLabel}
        defaultCollapsed={defaultCollapsed || undefined}
        autoCollapseSidebar={autoCollapseSidebar || undefined}
        headerEnd={
          showAutoCollapseControl ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="toggle-auto-collapse"
              onClick={() => setAutoCollapseSidebar((value) => !value)}
            >
              {autoCollapseSidebar ? "通常ルートへ" : "自動縮小ルートへ"}
            </Button>
          ) : undefined
        }
        extraNav={extraSections ? (
          <ExtraNavigation
            sections={extraSections}
            renderLink={(item, props) => (
              <a
                {...props}
                onClick={(e) => {
                  e.preventDefault();
                  record(`extra:${item.id}`);
                }}
              />
            )}
          />
        ) : undefined}
        mobileEnd={
          <>
            <SearchButton variant="mobile" onClick={palette.show} />
            {accountMenu("header")}
          </>
        }
        footer={footer}
        {...(headerShell
          ? {
              tabs: (
                <WorkTabs
                  current={service}
                  context={context ? { circleId: context.circleId, workId: context.workId ?? undefined } : {}}
                  source={service}
                  variant="sidebar"
                  inboxCount={3}
                />
              ),
              mobileTabs: (
                <WorkTabs
                  current={service}
                  context={context ? { circleId: context.circleId, workId: context.workId ?? undefined } : {}}
                  source={service}
                  variant="mobile"
                  inboxCount={3}
                />
              ),
              workspace: workspaceNode,
              onSearch: palette.show,
              navigation: null,
            }
          : {
              services: (
                <ServiceRail
                  current={screen === "support" ? undefined : service}
                  renderLink={railLink}
                  unavailable={
                    components
                      ? { banner: "このサークルのバナーを見る権限がありません" }
                      : undefined
                  }
                  onUnavailableSelect={(_s, reason) =>
                    showToast(reason, "info")
                  }
                />
              ),
              mobileServices: (
                <ServiceNavigation
                  current={screen === "support" ? undefined : service}
                  variant="mobile"
                  renderLink={railLink}
                />
              ),
              navigation: (
                <SidebarNavigation
                  items={screen === "support" ? supportNav : navItems}
                  renderLink={(item, props) => (
                    <a
                      {...props}
                      onClick={(e) => {
                        e.preventDefault();
                        if (screen === "support") {
                          document
                            .getElementById(item.id)
                            ?.scrollIntoView({ block: "start" });
                          return;
                        }
                        if (item.id === "common")
                          setContext({
                            circleId: context!.circleId,
                            workId: null,
                          });
                        else setScreen(item.label);
                      }}
                    />
                  )}
                />
              ),
              contextBar: (
                <ContextBar onSearch={palette.show}>
                  {workspaceNode}
                </ContextBar>
              ),
            })}
      >
        {components ? (
          <>
            <PageHeading
              title="共通 UI"
              actions={
                <Button onClick={() => showToast("保存しました")}>
                  トースト
                </Button>
              }
            />
            <div className="gallery-controls">
              <label>
                <input
                  type="checkbox"
                  checked={fail}
                  onChange={(e) => setFail(e.target.checked)}
                />
                操作を失敗させる
              </label>
              <label>
                サマリー
                <select
                  value={summaryState}
                  onChange={(e) => setSummaryState(e.target.value)}
                >
                  <option value="ready">取得済み</option>
                  <option value="states">権限なし・未利用・失敗・100+</option>
                  <option value="zero">公開中なし・予約なし</option>
                  <option value="scheduled">公開中なし・予約あり</option>
                  <option value="limited">公開・予約100+</option>
                </select>
              </label>
              <label>更新履歴の状態<select value={changelogState} onChange={e => setChangelogState(e.target.value)}>
                <option value="ready">取得済み</option><option value="loading">読み込み中</option><option value="error">取得失敗</option><option value="empty">更新履歴なし</option>
              </select></label>
              <Button variant="secondary" onClick={() => setContext({ circleId: "c1", workId: null })}>作品の選択を解除</Button>
              <output aria-live="polite">{lastAction}</output>
            </div>
            <section className="gallery-section" aria-labelledby="heading-examples">
              <h2 id="heading-examples">見出しと操作</h2>
              {["サークル共通", "バナー", "長い名前の作品とサークルの見出し".repeat(4)].map(title => <div key={title} className="gallery-heading-example">
                <PageHeading title={title} actions={<>
                  <Button variant="secondary" onClick={() => record(`${title}: 一覧`)}>一覧</Button>
                  <Button variant="secondary" onClick={() => record(`${title}: 絞り込み`)}><SlidersHorizontal size={16} />絞り込み</Button>
                  <Button variant="secondary" onClick={() => record(`${title}: 公開JSON`)}><BookOpen size={16} />公開JSON</Button>
                  <Button onClick={() => record(`${title}: 作成`)}><Plus size={16} />作成</Button>
                </>} />
              </div>)}
            </section>
            <section className="gallery-section">
              <h2>ダイアログ</h2>
              <div className="gallery-actions">
                {[
                  { id: "generic", label: "汎用" },
                  { id: "confirm", label: "名前入力で削除" },
                  { id: "logout", label: "ログアウト" },
                  { id: "feedback", label: "不具合の報告・ご意見" },
                  { id: "changelog", label: "更新履歴" },
                ].map((m) => (
                  <Button
                    key={m.id}
                    variant="secondary"
                    onClick={() => setModal(m.id)}
                  >
                    {m.label}
                  </Button>
                ))}
              </div>
            </section>
            <section className="gallery-section">
              <h2>ボタン・タグ・アバター</h2>
              <div className="gallery-actions">
                <Button>保存</Button>
                <Button variant="secondary">キャンセル</Button>
                <Button variant="ghost">編集</Button>
                <Button variant="danger">削除</Button>
                <Button variant="danger-solid">削除</Button>
                <Button busy>保存</Button>
                <Button disabled>保存</Button>
                <Button size="sm" variant="secondary">36</Button>
                <Button size="lg" variant="secondary">48</Button>
                <IconButton label="再読み込み">
                  <ArrowsClockwise size={20} />
                </IconButton>
                <IconButton label="メニューを開く" outlined>
                  <ArrowsClockwise size={20} />
                </IconButton>
              </div>
              <div className="gallery-actions">
                {(
                  ["accent", "neutral", "success", "warning", "danger", "outline"] as const
                ).map((t) => (
                  <Tag key={t} tone={t}>
                    {t}
                  </Tag>
                ))}
              </div>
              <div className="gallery-actions">
                {(["sm", "md", "lg", "xl"] as const).map((size) => <Avatar key={size} name={USER.name} size={size} />)}
                {(["sm", "md", "lg", "xl"] as const).map((size) => <Avatar key={`sq-${size}`} name={CIRCLES[0]!.name} size={size} square />)}
                {["Kai Tanaka", "Noa Lin", "宮下 彩", "夜更かし製作所", "灯台舎", "青い鳥文庫"].map((name) => <Avatar key={name} name={name} size="md" />)}
              </div>
            </section>
            <section className="gallery-section" data-testid="badge-row">
              <h2>一覧の行</h2>
              <Surface padding={0} className="panel panel--clip">
                <div className="row">
                  <span className="row__main">
                    <Text as="span" type="body" className="row__title">API 連携</Text>
                    <Text as="span" type="supporting" className="row__sub">
                      <Tag tone="outline"><LinkIcon size={14} aria-hidden="true" />サーバーから接続</Tag>
                      <span className="status">有効</span>
                    </Text>
                  </span>
                </div>
              </Surface>
            </section>
            <section className="gallery-section">
              <h2>セグメント・タブ</h2>
              <RelatedPanel title="作品のサマリー" layout="cards" summaries={componentSummaries} services={HUB_SERVICES} hrefs={{ logset: href("logset"), clip: href("clip") }} onRetry={() => setSummaryState("ready")} />
              <Segments
                label="発行元"
                value={filter}
                onChange={setFilter}
                options={[
                  { id: "all", label: "すべて" },
                  { id: "manual", label: "手動" },
                  { id: "banner", label: "バナー" },
                  { id: "logset", label: "更新履歴" },
                ]}
              />
              <Tabs
                label="確認"
                value={tab}
                onChange={setTab}
                options={[
                  { id: "all", label: "すべて", count: 3, panelId: "demo-all" },
                  ...["要確認", "未解決", "処理済み", "重複の候補"].map((label, i) => ({ id: `extra-${i}`, label, count: i + 1, panelId: `demo-extra-${i}` })),
                  {
                    id: "unclassified",
                    label: "未分類",
                    count: 1,
                    panelId: "demo-unclassified",
                  },
                ]}
              />
              {["all", "unclassified", "extra-0", "extra-1", "extra-2", "extra-3"].map((t) => (
                <div
                  key={t}
                  id={`demo-${t}`}
                  role="tabpanel"
                  aria-labelledby={`demo-${t}-tab`}
                  hidden={tab !== t}
                >
                  {t === "all" ? "3件" : "1件"}
                </div>
              ))}
            </section>
            <div className="gallery-actions">
              <RelatedPanel
                summaries={
                  componentSummaries
                }
                services={HUB_SERVICES}
                hrefs={{
                  li1: href("li1"),
                  banner: href("banner"),
                  logset: href("logset"),
                  clip: href("clip"),
                }}
                onRetry={() => {
                  setSummaryState("ready");
                  showToast("再取得しました");
                }}
              />
            </div>
            <section className="gallery-section">
              <h2>空状態</h2>
              <EmptyState
                icon={<SquaresFour size={30} />}
                title="作品なし"
                actions={
                  <Button onClick={() => setModal("generic")}>
                    <Plus size={16} />
                    作成
                  </Button>
                }
              />
            </section>
            <section className="gallery-section">
              <h2>通知</h2>
              <Notice actions={<Button variant="secondary" size="sm">パスキーを確認</Button>}>メールの確認コードで追加されたパスキーがあります</Notice>
              <Notice tone="warning" actions={<Button variant="secondary" size="sm">支払い方法を確認</Button>}>お支払いを確認できていません。</Notice>
              <Notice tone="success">参加しました。</Notice>
              <Notice announce tone="danger" actions={<Button variant="secondary" size="sm">再試行</Button>}>
                保存できませんでした。
              </Notice>
            </section>
            <section className="gallery-section">
              <h2>シェル・シェル外</h2>
              <div className="gallery-actions">
                {[
                  ...LISTED_SERVICES.map((s) => s.id),
                  "support",
                  "login",
                  "signed-out",
                  "expired",
                  "error",
                  "gone",
                ].map((s) => (
                  <a
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                    key={s}
                    href={`?start=${s}&theme=${theme}`}
                  >
                    {s}
                  </a>
                ))}
              </div>
            </section>
          </>
        ) : screen === "support" ? (
          <>
            <PageHeading title="サポート" />
            <div className="support-content">
              <section id="faq" className="support-faq">
                <label className="field support-faq__filter">
                  <span className="field__label">サービス</span>
                  <span className="select">
                    <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                      <option value="all">すべて</option>
                      {LISTED_SERVICES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <CaretDown size={16} aria-hidden="true" />
                  </span>
                </label>
                <div className="support-faq__list">
                  {FAQ.filter((f) => filter === "all" || f.svc === filter).map(
                    (f) => (
                      <article key={f.q}>
                        <span className="support-faq__service">
                          <ServiceGlyph
                            icon={getService(f.svc).icon}
                            size={15}
                          />
                          {getService(f.svc).name}
                        </span>
                        <h3>{f.q}</h3>
                        <p>{f.a}</p>
                      </article>
                    ),
                  )}
                </div>
              </section>
              <aside className="support-aside">
                <div id="contact" className="support-contact">
                  <h2>お問い合わせ</h2>
                  <a
                    className={buttonClass({ variant: "secondary" })}
                    href="mailto:support@releasekit.app"
                  >
                    <Envelope size={16} />
                    support@releasekit.app
                  </a>
                  <Button onClick={() => setModal("feedback")}>
                    <ChatCircleText size={16} />
                    不具合の報告・ご意見
                  </Button>
                </div>
                <section className="support-guides">
                  <h2>ドキュメント</h2>
                  <div>
                    {GUIDES.map((g) => (
                      <a key={g.url} href={`https://${g.url}`}>
                        {g.label}
                        <ArrowUpRight size={15} />
                      </a>
                    ))}
                  </div>
                </section>
                <div className="support-legal">
                  <a href={outsideProps.termsHref}>利用規約</a>
                  <a href={outsideProps.privacyHref}>プライバシーポリシー</a>
                </div>
              </aside>
            </div>
          </>
        ) : service === "account" ? (
          <>
            <PageHeading title={screen} />
            <SearchButton variant="intent" onClick={palette.show} />
            {CIRCLES.map((c) => (
              <section className="summary-group" key={c.id}>
                <div className="summary-group__heading">
                  <Avatar name={c.name} size="sm" square />
                  <h2>{c.name}</h2>
                  <Tag>{c.roleLabel}</Tag>
                  <a href="#circle">
                    サークル
                    <ArrowRight size={15} />
                  </a>
                </div>
                <div className="summary-table">
                  <div className="summary-table__header">
                    {["作品", "リンク", "バナー", "更新履歴", "エラー監視"].map(
                      (h) => (
                        <span key={h}>{h}</span>
                      ),
                    )}
                  </div>
                  {WORKS.filter((w) => w.circleId === c.id).map((w) => (
                    <div className="summary-table__row" key={w.id}>
                      <button
                        type="button"
                        className="summary-work"
                        onClick={() =>
                          setContext({ circleId: w.circleId, workId: w.id })
                        }
                      >
                        <Avatar name={w.name} size="sm" square />
                        <span>
                          <b>{w.name}</b>
                          <small>{w.detail}</small>
                        </span>
                      </button>
                      {HUB_SERVICES.map((s) => (
                        <SummaryCell
                          key={s}
                          service={s}
                          summary={SUMMARIES[w.id as keyof typeof SUMMARIES][s]}
                          href={href(s)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              </section>
            ))}
            <section className="summary-group">
              <div className="summary-group__heading">
                <h2>サークル</h2>
                <a href="#circles">
                  すべて
                  <ArrowRight size={15} />
                </a>
                <IconButton
                  label="サークルを作成"
                  outlined
                  onClick={() => setModal("generic")}
                >
                  <Plus size={16} />
                </IconButton>
              </div>
              <div className="circle-list">
                {CIRCLES.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setContext({ circleId: c.id, workId: null })}
                  >
                    <Avatar name={c.name} size="sm" square />
                    <span>
                      {c.name}
                      <small>
                        メンバー 6人 · 作品{" "}
                        {WORKS.filter((w) => w.circleId === c.id).length}
                      </small>
                    </span>
                    <Tag>{c.roleLabel}</Tag>
                    <CaretRight size={16} />
                  </button>
                ))}
              </div>
            </section>
          </>
        ) : (
          <>
            <PageHeading
              title={
                service === "banner" && context?.workId === null
                  ? "サークル共通"
                  : screen
              }
              actions={
                <>
                  {service === "banner" && (
                    <Segments
                      label="表示サイズ"
                      value={filter === "all" ? "medium" : filter}
                      onChange={setFilter}
                      options={[
                        { id: "small", label: "小" },
                        { id: "medium", label: "中" },
                        { id: "large", label: "大" },
                      ]}
                    />
                  )}
                  {service === "logset" && (
                    <Button
                      variant="secondary"
                      onClick={() => setModal("generic")}
                    >
                      <SlidersHorizontal size={16} />
                      項目設定
                    </Button>
                  )}
                  {service === "li1" && (
                    <IconButton
                      label="エクスポート"
                      outlined
                      onClick={() => showToast("エクスポートしました")}
                    >
                      <DownloadSimple size={16} />
                    </IconButton>
                  )}
                  {service === "clip" ? (
                    <ClipHealth />
                  ) : (
                    <Button onClick={() => setModal("generic")}>
                      <Plus size={16} />
                      {service === "li1" ? "新しいリンク" : "追加"}
                    </Button>
                  )}
                </>
              }
            />
            {service === "clip" && (
              <Notice tone="warning" announce>
                <WarningCircle size={18} aria-hidden="true" />
                <span className="clip-budget-text">
                  AIの月間予算の上限に達したため、自動整理を停止しています
                </span>
                <Button variant="secondary" onClick={() => setModal("generic")}>
                  利用状況
                </Button>
              </Notice>
            )}
            {!currentWork && ["logset", "clip"].includes(service) ? (
              <EmptyState
                icon={<SquaresFour size={30} />}
                actions={
                  <Button
                    onClick={() => setContext({ circleId: "c1", workId: "w1" })}
                  >
                    作品を選択
                  </Button>
                }
              />
            ) : (
              <div className="service-content">
                <div className="service-primary">
                  <ServiceExample
                    service={service}
                    context={context}
                    bannerSize={
                      filter === "small" || filter === "large"
                        ? filter
                        : "medium"
                    }
                    onEdit={() => setModal("generic")}
                    onDelete={() => setModal("confirm")}
                    onCopy={(text) => {
                      void navigator.clipboard
                        .writeText(text)
                        .then(() => showToast("コピーしました"))
                        .catch(() =>
                          showToast("コピーできませんでした", "info"),
                        );
                    }}
                  />
                </div>
                {summaries && (
                  <RelatedPanel
                    title={currentWork?.name}
                    summaries={summaries}
                    services={HUB_SERVICES.filter((s) => s !== service)}
                    hrefs={{
                      li1: href("li1"),
                      banner: href("banner"),
                      logset: href("logset"),
                      clip: href("clip"),
                    }}
                  />
                )}
              </div>
            )}
          </>
        )}
      </AppShell>
      {dialogs}
    </>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing root");
createRoot(root).render(
  <StrictMode>
    <UIProvider>
      {params.get("device") === "mobile" ? (
        <Preview />
      ) : (
        <ToastProvider>
          <Sample />
        </ToastProvider>
      )}
    </UIProvider>
  </StrictMode>,
);
