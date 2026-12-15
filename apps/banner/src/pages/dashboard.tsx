import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  pageTitle,
  ACCOUNT_ORIGIN,
  contextSearch,
  getService,
  LISTED_SERVICES,
  serviceHref,
} from "@service-arito/brand";
import { supportHref, type LogoutScope, type WorkSummaryResponse } from "@service-arito/brand/contracts";
import {
  AppShell,
  AppShellSkeleton,
  AccountMenuSkeleton,
  Avatar,
  Button,
  Checkbox,
  IconButtonSkeleton,
  Input,
  buttonClass,
  SidebarFooter,
  AccountMenu,
  SearchButton,
  Surface,
  WorkspaceSwitcher,
  CommandPalette,
  useCommandPalette,
  OnboardingTour,
  PageHeading,
  PermissionNotice,
  Segments,
  EmptyState,
  LogoutDialog,
  FeedbackDialog,
  Modal,
  ServiceGlyph,
  OutsideScreen,
  SignedOutScreen,
  ExpiredScreen,
  LoadErrorScreen,
  SidebarSwitchButton,
  useNavigationGuard,
  useUnsavedChanges,
  type OnboardingStep,
  type PaletteItem,
  type SidebarDocItem,
} from "@service-arito/ui";
import { version } from "../../package.json";
import { MediaGuidanceDialog } from "../components/media-guidance-dialog";
import { NoteSection } from "../components/note-section";
import { BannerCard } from "../components/banner-card";
import {
  BannerDialog,
  useOperationScope,
  type BannerDialogTarget,
} from "../components/banner-dialog";
import { DeleteDialog } from "../components/delete-dialog";
import { DocsDialog } from "../components/docs-dialog";
import { useChangelog } from "../components/changelog-button";
import { captureFeedback, submitFeedback } from "../components/feedback-button";
import {
  ArrowSquareOut,
  ArrowUpRight,
  BookOpen,
  BracketsCurly,
  CaretDown,
  CaretRight,
  CheckCircle,
  Copy,
  ImageSquare,
  Images,
  MagnifyingGlass,
  Plus,
  Translate,
  Users,
  Warning,
  WarningCircle,
  Funnel,
  Ruler,
} from "@phosphor-icons/react";
import { Notice } from "../components/notice";
import { WorkTabs } from "../components/service-navigation";
import { useToast } from "../context/toast-context";
import { useBannerWorkspace } from "../hooks/use-banner-workspace";
import { useStateClock } from "../hooks/use-state-clock";
import {
  paletteGroups,
  useSharedNavigation,
} from "../hooks/use-shared-navigation";
import { feedbackAvailable, useSentryUser, warmCaptureFonts } from "../lib/analytics";
import { api, ApiClientError, errorMessage, jsonBody } from "../lib/api";
import { suppressAutomaticSignIn } from "../lib/auth";
import {
  comparePublicOrder,
  deliveredIn,
  displayState,
  orderedLanguages,
  resolveBannerTarget,
  targetContains,
  targetDelivers,
  type BannerDisplayState,
} from "../lib/banner-context";
import { displayUrl } from "../lib/format";
import { noteTarget } from "../lib/notes";
import type { BannerPermission, IssuedLi1Link, ManagedBanner } from "../lib/types";
type CardSize = "small" | "medium" | "large";

const cardSizes: Array<{ value: CardSize; label: string }> = [
  { value: "small", label: "小" },
  { value: "medium", label: "中" },
  { value: "large", label: "大" },
];
const CARD_SIZE_KEY = "banner:card-size";

function readCardSize(): CardSize {
  try {
    const stored = window.localStorage.getItem(CARD_SIZE_KEY);
    return stored === "small" || stored === "large" ? stored : "medium";
  } catch {
    return "medium";
  }
}

function sortedBanners(banners: ManagedBanner[]): ManagedBanner[] {
  return [...banners].sort(comparePublicOrder);
}

function roleLabel(role: "owner" | "admin" | "member"): string {
  return role === "owner" ? "オーナー" : role === "admin" ? "管理者" : "メンバー";
}

function missingPermissionAction(permissions: readonly BannerPermission[]): string | null {
  if (!permissions.includes("banner.view")) return "バナーの閲覧";
  const missing: string[] = [];
  if (!permissions.includes("banner.create")) missing.push("追加");
  if (!permissions.includes("banner.update")) missing.push("編集");
  if (!permissions.includes("banner.delete")) missing.push("削除");
  return missing.length > 0 ? `バナーの${missing.join("・")}` : null;
}

type StateFilter = "all" | BannerDisplayState;
const stateFilters: Array<{ value: StateFilter; label: string }> = [
  { value: "all", label: "すべて" },
  { value: "active", label: "公開中" },
  { value: "scheduled", label: "予約" },
  { value: "paused", label: "停止中" },
  { value: "ended", label: "終了" },
];
const emptyFilterLabels: Record<BannerDisplayState, string> = {
  active: "公開中のバナーはありません",
  scheduled: "予約中のバナーはありません",
  paused: "一時停止中のバナーはありません",
  ended: "終了したバナーはありません",
};
const SEARCH_THRESHOLD = 6;

function matchesQuery(banner: ManagedBanner, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    banner.name ?? "",
    ...banner.variants.map((variant) => variant.destinationUrl),
  ]
    .join("\n")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}
const NO_BANNERS: ManagedBanner[] = [];

const BANNER_ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    title: "画像・動画を登録",
    description: "期間と優先度もまとめて設定",
    visual: (
      <div className="ob-vis ob-vis--banner">
        <div className="ob-vis__frame">
          <span className="ob-vis__state-pill"><span className="vdot vdot--sm vdot--active" /></span>
          <svg className="ob-vis__pic" viewBox="0 0 80 44" width="80" height="44" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="22" cy="15" r="5" />
            <path d="M8 38 L30 20 L46 32 L58 22 L72 38 Z" />
          </svg>
        </div>
        <div className="ob-vis__caption">
          <span className="ob-vis__line ob-vis__line--lg" />
          <span className="ob-vis__chip">P10</span>
        </div>
      </div>
    ),
  },
  {
    title: "言語ごとに切替",
    description: "日本語は自動、多言語も一括管理",
    visual: (
      <div className="ob-vis ob-vis--locales">
        <div className="ob-vis__chips">
          <span className="ob-vis__locale ob-vis__locale--ok"><span className="vdot vdot--sm vdot--active" />ja</span>
          <span className="ob-vis__locale"><span className="vdot vdot--sm vdot--empty" />en</span>
          <span className="ob-vis__locale"><span className="vdot vdot--sm vdot--scheduled" />zh</span>
        </div>
        <span className="ob-vis__line ob-vis__line--md" />
      </div>
    ),
  },
  {
    title: "配信 URL を貼るだけ",
    description: "差し替えも予約も管理画面で完結",
    visual: (
      <div className="ob-vis ob-vis--deliver">
        <span className="ob-vis__url-pill">{`{ }`} banners.json?locale=ja</span>
        <span className="ob-vis__arrow">↓</span>
        <div className="ob-vis__mini-grid">
          <span className="ob-vis__tile" />
          <span className="ob-vis__tile" />
        </div>
      </div>
    ),
  },
];

export function DashboardPage() {
  const { showToast } = useToast();
  const guard = useNavigationGuard();
  const { confirm } = guard;
  const {
    session,
    works,
    circles,
    banners,
    setBanners,
    setMediaGuidance,
    selectedTarget,
    selection,
    setSelection,
    context,
    contextError,
    contextLoadError,
    error,
    expired,
    signingIn,
    authError,
    canMutate,
    refresh,
    authenticate,
    accountHref,
    routeKey,
    requestedScope,
    selectContext,
    saveTheme,
    clearWorkspace,
  } = useBannerWorkspace();
  const contextKey = (session?.account.id ?? "") + ":" + selection;
  const [cardSize, setCardSize] = useState<CardSize>(readCardSize);
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [query, setQuery] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [pausingIds, setPausingIds] = useState<ReadonlySet<string>>(new Set());
  const [pauseError, setPauseError] = useState<string | null>(null);
  const now = useStateClock(banners ?? NO_BANNERS);
  const [inboxCount, setInboxCount] = useState<number | null>(null);
  useEffect(() => {
    if (!selectedTarget || selectedTarget.scope !== "work") {
      setInboxCount(null);
      return;
    }
    const controller = new AbortController();
    api<WorkSummaryResponse>("/shared/work-summary", {
      method: "POST",
      signal: controller.signal,
      ...jsonBody({
        targets: [
          {
            circleId: selectedTarget.circle.id,
            workId: selectedTarget.id,
          },
        ],
      }),
    }).then(
      (result) => {
        if (controller.signal.aborted) return;
        const clip = result.works[0]?.services.clip;
        setInboxCount(
          clip?.status === "ready" ? clip.value.attention.value : null,
        );
      },
      () => {
        if (!controller.signal.aborted) setInboxCount(null);
      },
    );
    return () => controller.abort();
  }, [
    selectedTarget?.circle.id,
    selectedTarget?.id,
    selectedTarget?.scope,
  ]);
  const [publicLocale, setPublicLocale] = useState("ja");
  const [issuedPublicLinks, setIssuedPublicLinks] = useState<
    Record<string, IssuedLi1Link>
  >({});
  const [issuingPublicUrl, setIssuingPublicUrl] = useState<string | null>(null);
  const publicBusy = useRef(false);
  const [publicLinkError, setPublicLinkError] = useState<string | null>(null);
  const [editing, updateEditing] = useState<BannerDialogTarget | null>(null);
  const [deleting, updateDeleting] = useState<ManagedBanner | null>(null);
  const editingScope = useRef("");
  const deletingScope = useRef("");
  function setEditing(value: BannerDialogTarget | null) {
    if (value) editingScope.current = contextKey;
    updateEditing(value);
  }
  function setDeleting(value: ManagedBanner | null) {
    if (value) deletingScope.current = contextKey;
    updateDeleting(value);
  }
  const pauseScope = useOperationScope(contextKey + ":" + canMutate);
  const publicScope = useOperationScope(
    contextKey +
      ":" +
      publicLocale +
      ":" +
      canMutate +
      ":" +
      (selectedTarget?.linkPermissions.join(",") ?? ""),
  );
  const copyScope = useOperationScope(contextKey + ":" + publicLocale);
  const logoutScope = useOperationScope("logout");
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const logoutBusyRef = useRef(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const lastWorkByCircle = useMemo(
    () => new Map<string, string>(),
    [session?.account.id],
  );
  useUnsavedChanges(logoutBusy);
  useSentryUser(loggedOut ? null : (session?.account ?? null));
  const localesKey =
    selectedTarget?.publicUrls
      .map((item) => item.locale + ":" + item.isDefault)
      .join(",") ?? "";
  useLayoutEffect(() => {
    updateEditing(null);
    updateDeleting(null);
    setGuidanceOpen(false);
    setIssuedPublicLinks({});
    setQuery("");
    setMissingOnly(false);
    setPauseError(null);
    setPublicLinkError(null);
    setIssuingPublicUrl(null);
    publicBusy.current = false;
  }, [contextKey]);
  useEffect(() => {
    setPublicLocale((current) =>
      selectedTarget?.publicUrls.some((item) => item.locale === current)
        ? current
        : (selectedTarget?.publicUrls.find((item) => item.isDefault)?.locale ??
          selectedTarget?.publicUrls.find((item) => item.locale === "ja")?.locale ??
          selectedTarget?.publicUrls[0]?.locale ??
          "ja"),
    );
  }, [contextKey, localesKey]);
  useLayoutEffect(() => {
    publicBusy.current = false;
    setIssuingPublicUrl(null);
    setPublicLinkError(null);
  }, [publicScope]);
  useLayoutEffect(() => {
    setPausingIds(new Set());
  }, [pauseScope]);
  if (selectedTarget?.scope === "work")
    lastWorkByCircle.set(selectedTarget.circle.id, selectedTarget.id);
  const documentTitle =
    selectedTarget && !loggedOut
      ? pageTitle("banner", `${selectedTarget.scope === "work" ? selectedTarget.name : "サークル共通"} · ${selectedTarget.circle.name}`)
      : pageTitle("banner");
  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);
  useEffect(
    () => () => {
      document.title = pageTitle("banner");
    },
    [],
  );

  async function logout(scope: LogoutScope) {
    if (logoutBusyRef.current) return;
    logoutBusyRef.current = true;
    setLogoutBusy(true);
    const ticket = logoutScope.begin();
    try {
      await api("/auth/logout", {
        method: "POST",
        ...jsonBody({ scope }),
        signal: ticket.signal,
      });
      if (!ticket.current()) return;
      suppressAutomaticSignIn();
      publicScope.cancel();
      copyScope.cancel();
      clearWorkspace();
      setLoggedOut(true);
    } finally {
      if (ticket.current()) {
        logoutBusyRef.current = false;
        setLogoutBusy(false);
      }
    }
  }

  const circleAvailable = Boolean(
    selectedTarget &&
    circles?.some((circle) => circle.id === selectedTarget.circle.id),
  );
  const navigate = useNavigate();
  const palette = useCommandPalette(Boolean(session) && !loggedOut);
  const changelog = useChangelog();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  async function follow(href: string) {
    const url = new URL(href);
    if (url.origin === "https://banner.releasekit.example.com") {
      navigate(url.pathname + url.search);
      return;
    }
    await new Promise<void>((resolve, reject) =>
      confirm(
        () => resolve(),
        () => reject(new Error("移動を取り消しました。")),
      ),
    );
    guard.allowUnload();
    window.location.assign(url.href);
  }
  const sharedNavigation = useSharedNavigation(
    loggedOut ? undefined : session?.account.id,
    selectedTarget,
    palette.open,
    follow,
  );
  const visibleBanners = useMemo(() => {
    if (!banners || !selectedTarget) return [];
    return sortedBanners(
      banners.filter((banner) => targetDelivers(selectedTarget, banner)),
    );
  }, [banners, selectedTarget]);
  const bannerStates = useMemo(
    () =>
      new Map(
        visibleBanners.map((banner) => [banner.id, displayState(banner, now)]),
      ),
    [visibleBanners, now],
  );
  const stateCounts = useMemo(() => {
    const counts: Record<StateFilter, number> = {
      all: visibleBanners.length,
      active: 0,
      scheduled: 0,
      paused: 0,
      ended: 0,
    };
    for (const state of bannerStates.values()) counts[state] += 1;
    return counts;
  }, [visibleBanners, bannerStates]);
  const searchable = visibleBanners.length >= SEARCH_THRESHOLD || query !== "";

  const publicUrl =
    selectedTarget?.publicUrls.find((item) => item.locale === publicLocale)
      ?.url ?? null;
  const deliveryLocale =
    selectedTarget?.scope === "work" && publicUrl ? publicLocale : null;
  const deliveryPositions = useMemo(() => {
    const positions = new Map<string, number>();
    if (deliveryLocale === null) return positions;
    for (const banner of visibleBanners)
      if (deliveredIn(banner, deliveryLocale, now))
        positions.set(banner.id, positions.size + 1);
    return positions;
  }, [visibleBanners, deliveryLocale, now]);
  const upcomingPositions = useMemo(() => {
    const positions = new Map<string, number>();
    if (deliveryLocale === null) return positions;
    for (const banner of visibleBanners) {
      const startsAt = banner.startsAt;
      if (
        startsAt === null ||
        displayState(banner, now) !== "scheduled" ||
        !deliveredIn(banner, deliveryLocale, startsAt)
      )
        continue;
      positions.set(
        banner.id,
        visibleBanners
          .filter((item) => deliveredIn(item, deliveryLocale, startsAt))
          .indexOf(banner) + 1,
      );
    }
    return positions;
  }, [visibleBanners, deliveryLocale, now]);
  const missingIn = (banner: ManagedBanner) =>
    deliveryLocale !== null &&
    !banner.variants.some((variant) => variant.locale === deliveryLocale);
  const missingCount = visibleBanners.filter(
    (banner) =>
      (stateFilter === "all" || bannerStates.get(banner.id) === stateFilter) &&
      missingIn(banner),
  ).length;
  const filteredBanners = visibleBanners.filter(
    (banner) =>
      (stateFilter === "all" || bannerStates.get(banner.id) === stateFilter) &&
      (!missingOnly || missingIn(banner)) &&
      (!searchable || matchesQuery(banner, query)),
  );
  if (stateFilter === "scheduled")
    filteredBanners.sort(
      (left, right) =>
        (left.startsAt ?? 0) - (right.startsAt ?? 0) ||
        comparePublicOrder(left, right),
    );
  const issuedPublicLink = publicUrl
    ? (issuedPublicLinks[publicUrl] ??
      selectedTarget?.publicUrls.find((item) => item.url === publicUrl)
        ?.li1Link ??
      undefined)
    : undefined;

  function changeCardSize(next: CardSize) {
    setCardSize(next);
    try {
      window.localStorage.setItem(CARD_SIZE_KEY, next);
    } catch {
    }
  }

  async function issuePublicJsonLink() {
    if (
      !publicUrl ||
      selectedTarget?.scope !== "work" ||
      publicBusy.current ||
      !canMutate ||
      !selectedTarget.linkPermissions.includes("link.create")
    )
      return;
    publicBusy.current = true;
    const ticket = publicScope.begin();
    setIssuingPublicUrl(publicUrl);
    setPublicLinkError(null);
    try {
      const link = await api<IssuedLi1Link>("/public-json-links", {
        method: "POST",
        ...jsonBody({ workId: selectedTarget.id, locale: publicLocale }),
        signal: ticket.signal,
      });
      if (!ticket.current()) return;
      setIssuedPublicLinks((current) => ({ ...current, [publicUrl]: link }));
      showToast("配信 URL の固定リンクを発行しました。");
      void refresh();
    } catch (caught) {
      if (ticket.current())
        setPublicLinkError(
          `固定リンクを発行できませんでした。${errorMessage(caught)}`,
        );
    } finally {
      if (ticket.current()) {
        publicBusy.current = false;
        setIssuingPublicUrl(null);
      }
    }
  }

  async function copyPublicUrl(url: string, label: string) {
    const ticket = copyScope.begin();
    try {
      await navigator.clipboard.writeText(url);
      if (!ticket.current()) return;
      showToast(`${label} をコピーしました。`);
    } catch {
      if (!ticket.current()) return;
      setPublicLinkError(`${label} をコピーできませんでした。`);
    }
  }

  function saved(savedBanner: ManagedBanner, creating: boolean) {
    setBanners((current) =>
      sortedBanners(
        creating
          ? [savedBanner, ...(current ?? []).filter(banner => banner.id !== savedBanner.id)]
          : (current?.map((banner) =>
              banner.id === savedBanner.id ? savedBanner : banner,
            ) ?? [savedBanner]),
      ),
    );
    showToast(creating ? "バナーを追加しました。" : "保存しました。");
  }

  async function togglePause(banner: ManagedBanner) {
    if (!canMutate || pausingIds.has(banner.id)) return;
    const nextPaused = !banner.paused;
    const previousBanner = banner;
    setPausingIds((current) => {
      const next = new Set(current);
      next.add(banner.id);
      return next;
    });
    setPauseError(null);
    setBanners((current) =>
      sortedBanners(
        current?.map((item) =>
          item.id === banner.id ? { ...item, paused: nextPaused } : item,
        ) ?? [{ ...banner, paused: nextPaused }],
      ),
    );
    const ticket = pauseScope.begin();
    try {
      const form = new FormData();
      form.set("expectedUpdatedAt", String(banner.updatedAt));
      form.set("paused", String(nextPaused));
      const updated = await api<ManagedBanner>(`/banners/${banner.id}`, {
        method: "PATCH",
        body: form,
        signal: ticket.signal,
      });
      if (!ticket.current()) return;
      setBanners((current) =>
        sortedBanners(
          current?.map((item) => (item.id === updated.id ? updated : item)) ?? [
            updated,
          ],
        ),
      );
      const label = banner.name ? `「${banner.name}」` : "バナー";
      showToast(
        nextPaused
          ? `${label}を一時停止しました（表示期間を変えず公開から外しました）。`
          : `${label}の公開を再開しました。`,
      );
    } catch (caught) {
      if (!ticket.current()) return;
      setBanners((current) =>
        sortedBanners(
          current?.map((item) =>
            item.id === previousBanner.id ? previousBanner : item,
          ) ?? [previousBanner],
        ),
      );
      if (caught instanceof ApiClientError && caught.status === 401) return;
      if (
        caught instanceof ApiClientError &&
        caught.code === "BANNER_CONFLICT"
      ) {
        setPauseError(
          "別の操作で更新されていたため、一時停止・再開できませんでした。最新の内容を読み込みました。もう一度お試しください。",
        );
        void refresh();
      } else {
        setPauseError(errorMessage(caught));
      }
    } finally {
      if (ticket.current()) {
        setPausingIds((current) => {
          const next = new Set(current);
          next.delete(banner.id);
          return next;
        });
      }
    }
  }

  function latestLoaded(bannerId: string, latest: ManagedBanner | null) {
    setBanners((current) =>
      sortedBanners(
        latest
          ? (current?.map((banner) =>
              banner.id === bannerId ? latest : banner,
            ) ?? [latest])
          : (current?.filter((banner) => banner.id !== bannerId) ?? []),
      ),
    );
  }

  const outsideDialogs = (
    <>
      {changelog.dialog}
      {feedbackAvailable() && (
        <FeedbackDialog
          open={feedbackOpen}
          onClose={() => setFeedbackOpen(false)}
          captureScreenshot={captureFeedback}
          onSubmit={submitFeedback}
        />
      )}
    </>
  );
  const outsideVersion = (
    <Button variant="ghost" block onClick={() => void changelog.show()}>
      v{version} 更新履歴
    </Button>
  );
  const outside = {
    onFeedback: feedbackAvailable() ? () => setFeedbackOpen(true) : undefined,
    service: "banner" as const,
    termsHref: `${ACCOUNT_ORIGIN}/terms/banner`,
    privacyHref: `${ACCOUNT_ORIGIN}/privacy/banner`,
    supportHref: supportHref("banner"),
  };
  if (loggedOut)
    return (
      <>
        <SignedOutScreen
          {...outside}
          onPrimary={authenticate}
          secondary={outsideVersion}
        />
        {outsideDialogs}
      </>
    );
  if (!session && expired && authError)
    return (
      <>
        <OutsideScreen
          {...outside}
          title="ログインできませんでした"
          icon={<WarningCircle size={28} />}
          actions={
            <Button size="lg" block onClick={authenticate}>
              もう一度ログイン
            </Button>
          }
          note={outsideVersion}
        >
          <Notice>{authError}</Notice>
        </OutsideScreen>
        {outsideDialogs}
      </>
    );
  if (!session || works === null || circles === null || banners === null) {
    if (expired && !signingIn)
      return (
        <>
          <ExpiredScreen
            {...outside}
            onPrimary={authenticate}
            secondary={
              <>
                <Button
                  variant="secondary"
                  size="lg"
                  block
                  onClick={() => void refresh()}
                >
                  再試行
                </Button>
                {outsideVersion}
              </>
            }
          />
          {outsideDialogs}
        </>
      );
    if (error && !signingIn)
      return (
        <>
          <LoadErrorScreen
            {...outside}
            onPrimary={() => void refresh()}
            secondary={outsideVersion}
            note={<span role="alert">{error}</span>}
          />
          {outsideDialogs}
        </>
      );
    return (
      <>
        <AppShellSkeleton
          service="banner"
          brandHref="/app"
          navigationLabel="バナーナビゲーション"
          title={requestedScope === "circle" ? "サークル共通" : "バナー"}
          contentWidth="wide"
          bodyVariant="grid"
          tabs={
            <WorkTabs variant="sidebar" services={LISTED_SERVICES} context={{}} />
          }
          mobileTabs={
            <WorkTabs variant="mobile" services={LISTED_SERVICES} context={{}} />
          }
          mobileEnd={
            <>
              <IconButtonSkeleton icon={<MagnifyingGlass size={20} />} />
              <AccountMenuSkeleton variant="header" />
            </>
          }
          footer={<SidebarFooter accountMenu={<AccountMenuSkeleton />} />}
        />
        {outsideDialogs}
      </>
    );
  }
  const developerMode = session.account.developerMode;
  const canCreate =
    canMutate &&
    (selectedTarget?.permissions.includes("banner.create") ?? false);
  const hasLanguages = (selectedTarget?.languages.length ?? 0) > 0;
  const languages = orderedLanguages(selectedTarget?.languages ?? []);
  const singleLanguageWork =
    selectedTarget?.scope === "work" && languages.length <= 1;
  const isTrueEmpty = hasLanguages && visibleBanners.length === 0;
  const addButton =
    canCreate && hasLanguages ? (
      <Button
        aria-label="バナーを追加"
        title="バナーを追加"
        onClick={() => setEditing("new")}
      >
        <Plus size={16} aria-hidden="true" />
        追加
      </Button>
    ) : null;
  const openCircle =
    selectedTarget?.scope === "work" && circleAvailable
      ? () => setSelection(`circle:${selectedTarget.circle.id}`)
      : null;
  const publicLocales = orderedLanguages(selectedTarget?.publicUrls ?? []);
  const canIssueLi1 =
    selectedTarget?.linkPermissions.includes("link.create") ?? false;
  const circleWorks =
    selectedTarget?.scope === "circle"
      ? works.filter((work) => work.circle.id === selectedTarget.circle.id)
      : [];
  const membership = selectedTarget
    ? session.circles.find((c) => c.id === selectedTarget.circle.id)
    : null;
  const missingAction = selectedTarget
    ? missingPermissionAction(selectedTarget.permissions)
    : null;
  const permissionNotice =
    selectedTarget && missingAction ? (
      <PermissionNotice
        missingAction={missingAction}
        circleName={selectedTarget.circle.name}
        roleLabel={membership ? roleLabel(membership.role) : undefined}
        manageHref={`${ACCOUNT_ORIGIN}/app/circles/${selectedTarget.circle.id}${contextSearch(context ?? {}, "banner")}`}
      />
    ) : null;
  const circleTarget =
    selectedTarget?.scope === "work"
      ? resolveBannerTarget(
          { circleId: selectedTarget.circle.id },
          works,
          circles,
          session,
        )
      : null;
  const circleNoteTarget =
    circleTarget?.status === "ready" ? noteTarget(circleTarget.target) : null;
  const circleNoteWritable =
    circleTarget?.status === "ready" &&
    canMutate &&
    circleTarget.target.permissions.includes("banner.update");
  const activeBanners = visibleBanners.filter(
    (banner) => bannerStates.get(banner.id) === "active",
  );
  const lastWork =
    selectedTarget?.scope === "work"
      ? selectedTarget.id
      : selectedTarget
        ? lastWorkByCircle.get(selectedTarget.circle.id)
        : undefined;
  const bannerDocs: SidebarDocItem[] = [
    { id: "guide", label: "ゲームへの組み込み方", onSelect: () => setDocsOpen(true), audience: "all" },
    { id: "public-json-md", label: "公開 JSON の仕様", href: "/docs/public-json.md", external: true, audience: "developer" },
  ];
  const accountMenu = (variant: "sidebar" | "header") => (
    <AccountMenu
      variant={variant}
      user={{
        name: session.account.displayName,
        email: session.account.email,
        avatarUrl: session.account.avatarUrl,
      }}
      theme={session.account.theme}
      onThemeChange={saveTheme}
      settingsHref={accountHref("/app/account/profile")}
      securityHref={accountHref("/app/account/security")}
      integrationsHref={accountHref("/app/account/integrations")}
      version={version}
      onChangelog={() => void changelog.show()}
      docs={bannerDocs}
      developerMode={developerMode}
      onReplayOnboarding={() => setOnboardingOpen(true)}
      supportHref={outside.supportHref}
      onFeedback={feedbackAvailable() ? () => { warmCaptureFonts(); setFeedbackOpen(true); } : undefined}
      onLogout={() => confirm(() => setLogoutOpen(true))}
      termsHref={outside.termsHref}
      privacyHref={outside.privacyHref}
    />
  );
  const actions: PaletteItem[] = [
    ...(addButton
      ? [
          {
            id: "banner:action:add",
            group: "actions",
            title: "バナーを追加",
            icon: <Plus size={18} />,
            onSelect: () => setEditing("new"),
          },
        ]
      : []),
    {
      id: "banner:action:docs",
      group: "actions",
      title: "ゲームへの組み込み方",
      icon: <BookOpen size={18} />,
      onSelect: () => setDocsOpen(true),
    },
  ];
  const workIconById = new Map(
    session.circles.flatMap((c) => c.works.map((w) => [w.id, w.iconUrl] as const)),
  );
  const workspaceSwitcher = (
    <WorkspaceSwitcher
      circles={session.circles.map((c) => ({
        id: c.id,
        name: c.name,
        iconUrl: c.iconUrl,
        workCount: works.filter((w) => w.circle.id === c.id).length,
        roleLabel: c.role !== "member" ? roleLabel(c.role) : undefined,
      }))}
      works={works.map((w) => ({
        id: w.id,
        circleId: w.circle.id,
        name: w.name,
        iconUrl: workIconById.get(w.id) ?? null,
      }))}
      value={
        selectedTarget
          ? {
              circleId: selectedTarget.circle.id,
              workId:
                selectedTarget.scope === "work" ? selectedTarget.id : null,
            }
          : null
      }
      noneLabel="サークル共通"
      managementHref={`${ACCOUNT_ORIGIN}/app/circles${contextSearch(context ?? {}, "banner")}`}
      onSelect={selectContext}
      error={contextLoadError ?? undefined}
      onRetry={() => void refresh()}
    />
  );
  const breadcrumb = (
    <>
      {selectedTarget && (
        <span>
          {selectedTarget.circle.name}
          <span className="topbar__sep" aria-hidden="true"> / </span>
        </span>
      )}
      {selectedTarget && (
        <span>
          {selectedTarget.scope === "work" ? selectedTarget.name : "サークル共通"}
          <span className="topbar__sep" aria-hidden="true"> / </span>
        </span>
      )}
      <span className="topbar__title">バナー</span>
    </>
  );
  const shellTitle = selectedTarget
    ? selectedTarget.scope === "work"
      ? selectedTarget.name
      : `${selectedTarget.circle.name} · 共通`
    : "バナー";
  const selectableCircleList = circles.filter((circle) =>
    circle.permissions.includes("banner.view"),
  );
  const activeWorkForCircle = selectedTarget
    ? (lastWork ??
      works.find((item) => item.circle.id === selectedTarget.circle.id)?.id)
    : undefined;
  const activeFilterCount =
    (stateFilter !== "all" ? 1 : 0) +
    (query.trim() ? 1 : 0) +
    (missingOnly ? 1 : 0);
  const currentGuidanceShort = selectedTarget?.mediaGuidance
    ? selectedTarget.mediaGuidance.mode === "pixels"
      ? `${selectedTarget.mediaGuidance.width}×${selectedTarget.mediaGuidance.height}`
      : `${selectedTarget.mediaGuidance.width}:${selectedTarget.mediaGuidance.height}`
    : "未設定";
  const showLocaleLegend =
    selectedTarget !== null &&
    filteredBanners.length > 0 &&
    (selectedTarget.scope === "circle" || !singleLanguageWork);
  const hasScheduledBanner = visibleBanners.some(
    (banner) => bannerStates.get(banner.id) === "scheduled",
  );
  const hasPausedBanner = visibleBanners.some(
    (banner) => bannerStates.get(banner.id) === "paused",
  );
  const hasEndedBanner = visibleBanners.some(
    (banner) => bannerStates.get(banner.id) === "ended",
  );
  function handleBrandClick(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    confirm(() => navigate("/app"));
  }
  const workspaceSwitch = session.workspaceSwitch;
  return (
    <>
      <AppShell
        service="banner"
        brandHref="/app"
        onBrandClick={handleBrandClick}
        routeKey={routeKey}
        title={shellTitle}
        breadcrumb={breadcrumb}
        contentWidth="wide"
        navigationLabel="バナーナビゲーション"
        navigation={null}
        tabs={
          <WorkTabs
            variant="sidebar"
            services={session.services}
            context={context ?? {}}
            inboxCount={inboxCount}
          />
        }
        mobileTabs={
          <WorkTabs
            variant="mobile"
            services={session.services}
            context={context ?? {}}
            inboxCount={inboxCount}
          />
        }
        mobileEnd={
          <>
            <SearchButton variant="mobile" onClick={palette.show} />
            {accountMenu("header")}
          </>
        }
        onSearch={palette.show}
        workspace={workspaceSwitcher}
        footer={
          <SidebarFooter
            accountMenu={accountMenu("sidebar")}
            switchAction={
              workspaceSwitch ? <SidebarSwitchButton {...workspaceSwitch} /> : undefined
            }
          />
        }
      >
        {error && (
          <Notice
            actions={
              <Button variant="secondary" size="sm" onClick={() => void refresh()}>
                再試行
              </Button>
            }
          >
            {error}
          </Notice>
        )}
        {pauseError && (
          <Notice
            actions={
              <Button variant="ghost" size="sm" onClick={() => setPauseError(null)}>
                閉じる
              </Button>
            }
          >
            {pauseError}
          </Notice>
        )}
        {expired && (
          <Notice
            actions={
              <Button variant="secondary" size="sm" onClick={authenticate}>
                再ログイン
              </Button>
            }
          >
            ログインの有効期限が切れました
          </Notice>
        )}
        {!selectedTarget ? (
          <>
            <PageHeading title="バナー" />
            {contextError && (
              <Notice
                tone="info"
                actions={
                  <Button variant="secondary" size="sm" onClick={() => void refresh()}>
                    再試行
                  </Button>
                }
              >
                {contextError}
              </Notice>
            )}
            {selectableCircleList.length > 0 ? (
              <section className="circle-select" aria-labelledby="banner-circle-select-title">
                <h2 id="banner-circle-select-title" className="section-title">サークルを選択</h2>
                <Surface padding={0} className="panel panel--clip">
                  {selectableCircleList.map((circle) => {
                    const circleMembership = session.circles.find((item) => item.id === circle.id);
                    const circleWork = works.find((item) => item.circle.id === circle.id);
                    return (
                      <button
                        key={circle.id}
                        type="button"
                        className="circle-select__option"
                        onClick={() =>
                          void selectContext({
                            circleId: circle.id,
                            workId: circleWork?.id ?? null,
                          }).catch((caught) => showToast(errorMessage(caught), "info"))
                        }
                      >
                        <Avatar name={circle.name} src={circleMembership?.iconUrl} size="md" square />
                        <span className="circle-select__name">{circle.name}</span>
                        <CaretRight size={16} aria-hidden="true" />
                      </button>
                    );
                  })}
                </Surface>
              </section>
            ) : (
              <EmptyState
                icon={<Images size={24} />}
                title="利用できるサークルがありません"
                actions={
                  <a className={buttonClass({ variant: "secondary" })} href={accountHref("/app")}>
                    アカウント管理を開く
                  </a>
                }
              />
            )}
          </>
        ) : (
          <>
            <div className="banner-mobile-context" aria-label="現在の作業対象">
              <button
                type="button"
                className="banner-mobile-context__btn"
                onClick={palette.show}
                title="作業対象を切り替える"
              >
                <Avatar
                  name={selectedTarget.scope === "work" ? selectedTarget.name : selectedTarget.circle.name}
                  src={
                    selectedTarget.scope === "work"
                      ? (workIconById.get(selectedTarget.id) ?? null)
                      : (membership?.iconUrl ?? null)
                  }
                  size="sm"
                  square
                />
                <span className="banner-mobile-context__text">
                  <span className="banner-mobile-context__circle">{selectedTarget.circle.name}</span>
                  <span className="banner-mobile-context__work">
                    {" / "}
                    {selectedTarget.scope === "work" ? selectedTarget.name : "サークル共通"}
                  </span>
                </span>
                <CaretDown size={14} aria-hidden="true" />
              </button>
            </div>
            <PageHeading
              title={
                selectedTarget.scope === "circle" ? "サークル共通" : "バナー"
              }
              actions={
                <>
                  <Segments
                    label="表示範囲"
                    value={selectedTarget.scope}
                    options={[
                      {
                        id: "work",
                        label: "作品",
                        disabled: !activeWorkForCircle,
                      },
                      {
                        id: "circle",
                        label: "サークル共通",
                        disabled: !circleAvailable,
                      },
                    ]}
                    onChange={(id) => {
                      if (id === "circle") {
                        if (circleAvailable)
                          setSelection(`circle:${selectedTarget.circle.id}`);
                        return;
                      }
                      if (activeWorkForCircle)
                        setSelection(`work:${activeWorkForCircle}`);
                    }}
                  />
                  {!isTrueEmpty && addButton}
                </>
              }
            />
            <section className="banner-toolbar" aria-label="表示と設定">
              <div className="banner-toolbar__start">
                {!isTrueEmpty && (
                  <span className="banner-size-segments">
                    <Segments
                      label="表示サイズ"
                      value={cardSize}
                      options={cardSizes.map((s) => ({
                        id: s.value,
                        label: s.label,
                      }))}
                      onChange={(id) => changeCardSize(id as CardSize)}
                    />
                  </span>
                )}
                {visibleBanners.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="banner-toolbar__btn"
                    onClick={() => setFiltersOpen(true)}
                  >
                    <Funnel size={16} aria-hidden="true" />
                    <span>絞り込み</span>
                    {activeFilterCount > 0 && (
                      <span className="banner-toolbar__badge num">
                        <span aria-hidden="true">{activeFilterCount}</span>
                        <span className="vh">適用中の条件 {activeFilterCount} 件</span>
                      </span>
                    )}
                  </Button>
                )}
              </div>
              <div className="banner-toolbar__end">
                {selectedTarget.scope === "work" &&
                  selectedTarget.permissions.includes("banner.update") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="banner-toolbar__btn"
                      aria-label={`推奨サイズ ${currentGuidanceShort}`}
                      title={`推奨サイズ: ${currentGuidanceShort}`}
                      onClick={() => setGuidanceOpen(true)}
                    >
                      <Ruler size={16} aria-hidden="true" />
                      <span>サイズ</span>
                      <span className="banner-toolbar__meta num">
                        {currentGuidanceShort}
                      </span>
                    </Button>
                  )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="banner-toolbar__btn"
                  title="ゲームへの組み込みガイド"
                  onClick={() => setDocsOpen(true)}
                >
                  <BookOpen size={16} aria-hidden="true" />
                  <span>ガイド</span>
                </Button>
              </div>
            </section>
            {permissionNotice}
            <div className="banner-content">
              <div className="banner-main">
                {selectedTarget.scope === "work" && publicUrl && (
                  <section
                    className={`delivery-bar${developerMode ? " delivery-bar--dev" : ""}`}
                    aria-label="ゲーム組み込み用 配信 URL"
                    aria-busy={issuingPublicUrl === publicUrl}
                  >
                    <div className="delivery-bar__row">
                      <span className="delivery-bar__title">
                        <BracketsCurly size={16} aria-hidden="true" />
                        <span className="delivery-bar__label">配信 URL</span>
                      </span>
                      {!singleLanguageWork && (
                        <span className="inline-select public-json__locale">
                          <Translate size={15} className="inline-select__icon" aria-hidden="true" />
                          <select
                            aria-label="配信 URL の言語"
                            value={publicLocale}
                            onChange={(event) => {
                              setPublicLocale(event.target.value);
                              setPublicLinkError(null);
                            }}
                          >
                            {publicLocales.map((l) => (
                              <option key={l.locale} value={l.locale}>
                                {l.locale}
                              </option>
                            ))}
                          </select>
                          <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
                        </span>
                      )}
                      {developerMode && (
                        <code className="delivery-bar__code" title={publicUrl}>
                          {displayUrl(publicUrl)}
                        </code>
                      )}
                      <span className="delivery-bar__actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label="配信 URL をコピー"
                          title="配信 URL をコピー"
                          onClick={() =>
                            void copyPublicUrl(publicUrl, "配信 URL")
                          }
                        >
                          <Copy size={16} aria-hidden="true" />
                          コピー
                        </Button>
                        {developerMode && (
                          <a
                            className="icon-btn"
                            href={publicUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="公開 JSON を開く"
                            title="公開 JSON を開く"
                          >
                            <ArrowSquareOut size={18} aria-hidden="true" />
                          </a>
                        )}
                      </span>
                    </div>
                    {(developerMode || issuedPublicLink || canIssueLi1) && (
                      <details className="delivery-bar__fixed" open={developerMode || undefined}>
                        <summary className="delivery-bar__fixed-summary">
                          <ServiceGlyph icon={getService("li1").icon} size={16} />
                          <span>固定リンク（li1）</span>
                          {issuedPublicLink && (
                            <span className="status status--ok">
                              <CheckCircle size={14} aria-hidden="true" />
                              済
                            </span>
                          )}
                        </summary>
                        <div className="delivery-bar__fixed-body">
                          {issuedPublicLink ? (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                className="public-json__fixed-url"
                                title={issuedPublicLink.fixedUrl}
                                aria-label="配信 URL の固定リンクをコピー"
                                onClick={() =>
                                  void copyPublicUrl(
                                    issuedPublicLink.fixedUrl,
                                    "配信 URL の固定リンク",
                                  )
                                }
                              >
                                <span>{issuedPublicLink.fixedUrl.replace("https://", "")}</span>
                                <Copy size={16} aria-hidden="true" />
                              </Button>
                              <a
                                className="icon-btn"
                                href={issuedPublicLink.fixedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label="配信 URL の固定リンクを開く"
                                title="開く"
                              >
                                <ArrowSquareOut size={18} aria-hidden="true" />
                              </a>
                            </>
                          ) : (
                            canIssueLi1 && (
                              <Button
                                variant="secondary"
                                size="sm"
                                aria-label="配信 URL の固定リンクを発行"
                                title="配信 URL の固定リンクを発行"
                                busy={issuingPublicUrl === publicUrl}
                                disabled={!canMutate || issuingPublicUrl !== null}
                                onClick={() => void issuePublicJsonLink()}
                              >
                                発行
                              </Button>
                            )
                          )}
                          <a
                            className={`${buttonClass({ variant: "ghost", size: "sm" })} public-json__service`}
                            href={serviceHref("li1", context ?? {}, "banner")}
                          >
                            {getService("li1").name}
                            <ArrowUpRight size={16} aria-hidden="true" />
                          </a>
                        </div>
                      </details>
                    )}
                    {publicLinkError && (
                      <span className="public-json__error" role="alert">
                        {publicLinkError}
                      </span>
                    )}
                  </section>
                )}
                {selectedTarget.scope === "circle" && (
                  <details className="circle-delivery">
                    <summary>
                      <Users size={20} aria-hidden="true" />
                      配信状況<span>{circleWorks.length}作品</span>
                    </summary>
                    <div className="circle-delivery__scroll">
                      <table className="circle-delivery__table">
                        <thead>
                          <tr>
                            <th scope="col">作品</th>
                            <th scope="col">言語・配信</th>
                          </tr>
                        </thead>
                        <tbody>
                          {circleWorks.map((work) => (
                            <tr key={work.id}>
                              <th scope="row">{work.name}</th>
                              <td>
                                {work.publicUrls.length === 0 ? (
                                  <span>言語未設定</span>
                                ) : (
                                  <ul className="circle-delivery__locales">
                                    {orderedLanguages(work.publicUrls).map(
                                      (item) => {
                                        const eligible = activeBanners.filter(
                                          (b) =>
                                            !b.excludedWorkIds.includes(
                                              work.id,
                                            ),
                                        );
                                        const excluded =
                                          activeBanners.length -
                                          eligible.length;
                                        const delivered = eligible.filter((b) =>
                                          deliveredIn(b, item.locale, now),
                                        ).length;
                                        const missing =
                                          eligible.length - delivered;
                                        return (
                                          <li key={item.locale}>
                                            <a
                                              className="link"
                                              href={item.url}
                                              target="_blank"
                                              rel="noreferrer"
                                            >
                                              {item.locale}
                                              <ArrowSquareOut
                                                size={14}
                                                aria-hidden="true"
                                              />
                                            </a>
                                            <span>配信 {delivered}</span>
                                            {excluded > 0 && (
                                              <span>除外 {excluded}</span>
                                            )}
                                            {missing > 0 && (
                                              <span className="status status--warning">
                                                <Warning
                                                  size={16}
                                                  aria-hidden="true"
                                                />
                                                未設定 {missing}
                                              </span>
                                            )}
                                          </li>
                                        );
                                      },
                                    )}
                                  </ul>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
                <div className="note-bar">
                  {circleNoteTarget && (
                    <NoteSection
                      key={contextKey + ":circle"}
                      target={circleNoteTarget}
                      label="サークル共通のメモ"
                      writable={circleNoteWritable}
                      expired={expired}
                      retry={() => void refresh()}
                    />
                  )}
                  <NoteSection
                    key={contextKey + ":" + selectedTarget.scope}
                    target={noteTarget(selectedTarget)}
                    label={
                      selectedTarget.scope === "work"
                        ? "作品のメモ"
                        : "サークル共通のメモ"
                    }
                    writable={
                      canMutate &&
                      selectedTarget.permissions.includes("banner.update")
                    }
                    expired={expired}
                    retry={() => void refresh()}
                  />
                </div>
                {!hasLanguages ? (
                  <EmptyState
                    icon={<Translate size={24} />}
                    title={selectedTarget.scope === "work" ? "作品の言語が未設定です" : "言語が未設定です"}
                    actions={
                      <a
                        className={buttonClass({ variant: "secondary" })}
                        href={accountHref("/app")}
                      >
                        {selectedTarget.scope === "work"
                          ? "作品の言語を設定"
                          : "アカウント管理で言語を設定"}
                        <ArrowUpRight size={16} aria-hidden="true" />
                      </a>
                    }
                  />
                ) : visibleBanners.length === 0 ? (
                  <EmptyState
                    icon={<ImageSquare size={24} />}
                    title="バナーがありません"
                    actions={addButton}
                  />
                ) : (
                  <>
                    {(stateFilter !== "all" || query || missingOnly) && (
                      <div className="state-filter">
                        <Button
                          variant="secondary"
                          size="sm"
                          className="state-filter__summary"
                          onClick={() => setFiltersOpen(true)}
                        >
                          <Funnel size={16} aria-hidden="true" />
                          <span>
                            {
                              stateFilters.find((f) => f.value === stateFilter)
                                ?.label
                            }
                            {query && ` / ${query}`}
                            {missingOnly && ` / ${deliveryLocale} 未設定`}
                          </span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setStateFilter("all");
                            setQuery("");
                            setMissingOnly(false);
                          }}
                        >
                          解除
                        </Button>
                      </div>
                    )}
                    {filteredBanners.length === 0 && (
                      <p className="state-filter__empty">
                        {query.trim() || missingOnly
                          ? "該当するバナーがありません"
                          : stateFilter !== "all"
                            ? emptyFilterLabels[stateFilter]
                            : "バナーがありません"}
                      </p>
                    )}
                    {showLocaleLegend && (
                      <div className="locale-legend" role="note" aria-label="言語チップの凡例">
                        <span className="locale-legend__item">
                          <span className="locale-chip__mark locale-chip__mark--active" aria-hidden="true" />
                          配信中
                        </span>
                        <span className="locale-legend__item">
                          <span className="locale-chip__mark locale-chip__mark--missing" aria-hidden="true" />
                          未設定
                        </span>
                        {hasScheduledBanner && (
                          <span className="locale-legend__item">
                            <span className="locale-chip__mark locale-chip__mark--scheduled" aria-hidden="true" />
                            予約
                          </span>
                        )}
                        {hasPausedBanner && (
                          <span className="locale-legend__item">
                            <span className="locale-chip__mark locale-chip__mark--paused" aria-hidden="true" />
                            停止中
                          </span>
                        )}
                        {hasEndedBanner && (
                          <span className="locale-legend__item">
                            <span className="locale-chip__mark locale-chip__mark--ended" aria-hidden="true" />
                            終了
                          </span>
                        )}
                      </div>
                    )}
                    {filteredBanners.length > 0 && (
                      <section
                        className={`banner-grid banner-grid--${cardSize}`}
                        aria-label="登録済みバナー"
                      >
                        {filteredBanners.map((banner) => {
                          const state = bannerStates.get(banner.id)!;
                          const shared =
                            selectedTarget.scope === "work" &&
                            banner.scope === "circle";
                          return (
                            <BannerCard
                              key={banner.id}
                              banner={banner}
                              state={state}
                              languages={languages}
                              singleLanguage={singleLanguageWork}
                              isCircleScope={selectedTarget.scope === "circle"}
                              previewLocale={deliveryLocale}
                              delivery={
                                deliveryLocale === null
                                  ? null
                                  : state === "active"
                                    ? {
                                        locale: deliveryLocale,
                                        position:
                                          deliveryPositions.get(banner.id) ??
                                          null,
                                        upcoming: false,
                                      }
                                    : state === "scheduled"
                                      ? {
                                          locale: deliveryLocale,
                                          position:
                                            upcomingPositions.get(banner.id) ??
                                            null,
                                          upcoming: true,
                                        }
                                      : null
                              }
                              sharedFromCircle={shared}
                              canUpdate={
                                !shared &&
                                canMutate &&
                                selectedTarget.permissions.includes(
                                  "banner.update",
                                )
                              }
                              canDelete={
                                !shared &&
                                canMutate &&
                                selectedTarget.permissions.includes(
                                  "banner.delete",
                                )
                              }
                              canDuplicate={!shared && canCreate}
                              pausing={pausingIds.has(banner.id)}
                              onEdit={() => setEditing(banner)}
                              onDelete={() => setDeleting(banner)}
                              onDuplicate={() =>
                                setEditing({ duplicateOf: banner })
                              }
                              onTogglePause={() => void togglePause(banner)}
                              onOpenCircle={shared ? openCircle : null}
                            />
                          );
                        })}
                      </section>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </AppShell>
      {editing &&
        selectedTarget &&
        editingScope.current === contextKey &&
        selectedTarget.permissions.includes(
          editing === "new" || "duplicateOf" in editing
            ? "banner.create"
            : "banner.update",
        ) && (
          <BannerDialog
            key={
              contextKey +
              ":" +
              (editing === "new"
                ? "new"
                : "duplicateOf" in editing
                  ? "duplicate:" + editing.duplicateOf.id
                  : editing.id)
            }
            target={editing}
            circleWorks={circleWorks}
            context={selectedTarget}
            writable={canMutate}
            expired={expired}
            retry={() => void refresh()}
            onClose={() => setEditing(null)}
            onSaved={saved}
            onLatest={(bannerId, latest) => {
              latestLoaded(bannerId, latest);
              if (latest) setEditing(latest);
            }}
            onDuplicate={
              canCreate ? (banner) => setEditing({ duplicateOf: banner }) : null
            }
          />
        )}
      {deleting &&
        selectedTarget &&
        deletingScope.current === contextKey &&
        selectedTarget.permissions.includes("banner.delete") && (
          <DeleteDialog
            key={contextKey + ":" + deleting.id}
            target={deleting}
            context={selectedTarget}
            onLatest={(bannerId, latest) => {
              latestLoaded(bannerId, latest);
              if (latest) setDeleting(latest);
            }}
            writable={canMutate && targetContains(selectedTarget, deleting)}
            expired={expired}
            retry={() => void refresh()}
            onClose={() => setDeleting(null)}
            onDeleted={(bannerId) => {
              setBanners(
                (current) =>
                  current?.filter((banner) => banner.id !== bannerId) ?? [],
              );
              showToast("バナーを削除しました。");
            }}
          />
        )}
      {guidanceOpen &&
        selectedTarget?.scope === "work" &&
        selectedTarget.permissions.includes("banner.update") && (
          <MediaGuidanceDialog
            key={contextKey}
            target={selectedTarget}
            writable={canMutate}
            expired={expired}
            retry={() => void refresh()}
            onClose={() => setGuidanceOpen(false)}
            onSaved={(guidance) => {
              setMediaGuidance(selectedTarget.id, guidance);
              setGuidanceOpen(false);
              showToast("保存しました。");
            }}
          />
        )}
      <Modal
        open={filtersOpen}
        title="絞り込み"
        onClose={() => setFiltersOpen(false)}
        footer={
          <>
            <span className="modal__foot-start">
              <Button
                variant="ghost"
                onClick={() => {
                  setStateFilter("all");
                  setQuery("");
                  setMissingOnly(false);
                }}
              >
                解除
              </Button>
            </span>
            <Button onClick={() => setFiltersOpen(false)}>表示</Button>
          </>
        }
      >
        <div className="field">
          <label className="field__label" htmlFor="banner-state-filter">
            状態
          </label>
          <span className="banner-select banner-select--full">
            <select
              id="banner-state-filter"
              value={stateFilter}
              onChange={(event) =>
                setStateFilter(event.target.value as StateFilter)
              }
            >
              {stateFilters.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label} {stateCounts[f.value]}
                </option>
              ))}
            </select>
            <CaretDown size={16} aria-hidden="true" />
          </span>
        </div>
        {deliveryLocale !== null && !singleLanguageWork && (missingCount > 0 || missingOnly) && (
          <Checkbox
            checked={missingOnly}
            onChange={(event) => setMissingOnly(event.target.checked)}
          >
            <span className="check__text">
              {deliveryLocale} 未設定のみ
              <span className="check__sub num">{missingCount}件</span>
            </span>
          </Checkbox>
        )}
        {searchable && (
          <div className="field">
            <label className="field__label" htmlFor="banner-search">
              管理名・リンク先 URL
            </label>
            <Input
              id="banner-search"
              className="input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
      </Modal>
      {docsOpen && (
        <DocsDialog
          open={docsOpen}
          onClose={() => setDocsOpen(false)}
          target={selectedTarget}
          publicUrl={publicUrl}
          publicLocale={publicLocale}
          issuedFixedUrl={issuedPublicLink?.fixedUrl ?? null}
        />
      )}
      <OnboardingTour
        service="banner"
        storageKey="arito:onboarding:v1:banner"
        steps={BANNER_ONBOARDING_STEPS}
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        autoOpen={!expired && !loggedOut}
      />
      <LogoutDialog
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        logout={logout}
      />
      <CommandPalette
        open={palette.open}
        onClose={palette.close}
        groups={paletteGroups}
        items={actions}
        onSearch={sharedNavigation.search}
        onAiSearch={sharedNavigation.ai}
        aiAvailability={sharedNavigation.aiAvailability}
      />
      {outsideDialogs}
    </>
  );
}
