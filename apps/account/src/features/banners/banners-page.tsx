import { MissingLocaleFilter } from "../../components/missing-locale-filter";
import { WorkPages } from "../../components/work-pages";
import "./styles.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  contextSearch,
  getService,
  readWorkContext,
  serviceHref,
  type WorkContext,
} from "@service-arito/brand";
import type { SavedWorkContext, WorkContextSnapshot } from "@service-arito/brand/contracts";
import {
  Avatar,
  Button,
  Checkbox,
  EmptyState,
  Input,
  Modal,
  PageHeading,
  PermissionNotice,
  Segments,
  ServiceGlyph,
  Surface,
  buttonClass,
  useListKeyboardShortcuts,
  useNavigationGuard,
} from "@service-arito/ui";
import {
  ArrowSquareOut,
  ArrowUpRight,
  BookOpen,
  BracketsCurly,
  CaretDown,
  CaretRight,
  Copy,
  Funnel,
  ImageSquare,
  Images,
  NotePencil,
  Plus,
  Ruler,
  Translate,
  Users,
  Warning,
} from "@phosphor-icons/react";
import { LoadingScreen } from "../../components/ui";
import { WorkLocalesModal } from "../../components/work-locales-modal";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import { api as accountApi, jsonBody as accountJsonBody } from "../../lib/api";
import { BannerCard } from "./components/banner-card";
import { BannerInspector } from "./components/banner-inspector";
import {
  BannerDialog,
  useOperationScope,
  type BannerDialogTarget,
} from "./components/banner-dialog";
import { DeleteDialog } from "./components/delete-dialog";
import { DocsDialog } from "./components/docs-dialog";
import { MediaGuidanceDialog } from "./components/media-guidance-dialog";
import { NoteSection } from "./components/note-section";
import { Notice } from "./components/notice";
import { useStateClock } from "./hooks/use-state-clock";
import { api, ApiClientError, errorMessage, jsonBody } from "./lib/api";
import {
  comparePublicOrder,
  deliveredIn,
  displayState,
  orderedLanguages,
  resolveBannerTarget,
  targetContains,
  targetContext,
  targetDelivers,
  type BannerDisplayState,
  type TargetResolution,
} from "./lib/banner-context";
import { displayUrl } from "./lib/format";
import { noteTarget } from "./lib/notes";
import type {
  BannerPermission,
  IssuedLi1Link,
  ManagedBanner,
  ManagedCircle,
  ManagedWork,
  MediaGuidance,
  Session,
} from "./lib/types";

type CardSize = "small" | "medium" | "large";

const cardSizes: Array<{ value: CardSize; label: string }> = [
  { value: "small", label: "小" },
  { value: "medium", label: "中" },
  { value: "large", label: "大" },
];

const LEGACY_CARD_SIZE_KEY = "banner:card-size";

function cardSizeStorageKey(userId: string): string {
  return `banner:card-size:${userId}`;
}

function readCardSize(userId: string): CardSize {
  try {
    const stored =
      window.localStorage.getItem(cardSizeStorageKey(userId))
      ?? window.localStorage.getItem(LEGACY_CARD_SIZE_KEY);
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
const BANNER_PAGE_SIZE = 50;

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

type BannerBootstrapData = {
  session: Session;
  works: ManagedWork[];
  circles: ManagedCircle[];
  banners: ManagedBanner[];
  savedContext: {
    value: WorkContextSnapshot | null;
    revision: number | null;
    error: string | null;
  };
};

const invalidResolution: TargetResolution = {
  status: "invalid",
  target: null,
  selection: "",
  message: "作業対象の URL を確認して、表示範囲を選び直してください。",
};

export default function BannersPage() {
  const { snapshot: accountSnapshot, bootstrap: accountBootstrap } = useAccount();
  const { showToast } = useToast();
  const guard = useNavigationGuard();
  const location = useLocation();
  const navigate = useNavigate();

  const userId = accountSnapshot.user.id;
  const [data, setData] = useState<BannerBootstrapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const revisionRef = useRef(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    const startedRevision = revisionRef.current;
    try {
      const response = await api<BannerBootstrapData>("/bootstrap", { signal });
      if (signal?.aborted) return;
      setData((previous) => (
        previous && previous.session.account.id === response.session.account.id && startedRevision !== revisionRef.current
          ? {
              ...response,
              works: previous.works,
              banners: previous.banners,
            }
          : response
      ));
      setError(null);
      setExpired(false);
    } catch (caught) {
      if (signal?.aborted) return;
      if (caught instanceof ApiClientError && caught.status === 401) {
        setExpired(true);
        return;
      }
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load, attempt]);

  useEffect(() => {
    const onExpired = () => setExpired(true);
    window.addEventListener("banner:session-expired", onExpired);
    return () => window.removeEventListener("banner:session-expired", onExpired);
  }, []);

  const refresh = useCallback(() => load(), [load]);

  const setBanners = useCallback((update: React.SetStateAction<ManagedBanner[] | null>) => {
    revisionRef.current += 1;
    setData((previous) => (
      previous
        ? {
            ...previous,
            banners: (typeof update === "function" ? update(previous.banners) : update) ?? [],
          }
        : previous
    ));
  }, []);

  const setMediaGuidance = useCallback((workId: string, mediaGuidance: MediaGuidance | null) => {
    revisionRef.current += 1;
    setData((previous) => (
      previous
        ? {
            ...previous,
            works: previous.works.map((work) => (work.id === workId ? { ...work, mediaGuidance } : work)),
          }
        : previous
    ));
  }, []);

  const parsedContext = useMemo(() => {
    try {
      return {
        context: readWorkContext("account", new URL(location.pathname + location.search, window.location.origin)),
        valid: true,
      };
    } catch {
      return { context: {} as WorkContext, valid: false };
    }
  }, [location.pathname, location.search]);

  const explicit = parsedContext.context.circleId !== undefined || parsedContext.context.workId !== undefined;
  const savedWorkContext = data?.savedContext.value?.context ?? accountBootstrap.workContext?.context ?? null;

  const resolution = useMemo(() => {
    if (!parsedContext.valid) return invalidResolution;
    if (!data) return null;
    if (!explicit && data.savedContext.error && !savedWorkContext) {
      return { ...invalidResolution, message: data.savedContext.error };
    }
    return resolveBannerTarget(
      explicit
        ? parsedContext.context
        : savedWorkContext
          ? {
              circleId: savedWorkContext.circleId,
              ...(savedWorkContext.workId ? { workId: savedWorkContext.workId } : {}),
            }
          : {},
      data.works,
      data.circles,
      data.session,
    );
  }, [parsedContext, data, explicit, savedWorkContext]);

  const selectedTarget = resolution?.target ?? null;
  const selection = resolution?.selection ?? "";
  const context = selectedTarget ? targetContext(selectedTarget) : null;
  const contextError = resolution?.status === "invalid" ? resolution.message : null;
  const canMutate = !error && !expired;

  const selectContext = useCallback(async (value: NonNullable<SavedWorkContext>) => {
    if (!data) throw new Error("作業対象を読み込んでください。");
    const next = resolveBannerTarget(
      {
        circleId: value.circleId,
        ...(value.workId ? { workId: value.workId } : {}),
      },
      data.works,
      data.circles,
      data.session,
    );
    if (next.status !== "ready") throw new Error(next.message);
    await new Promise<void>((resolve, reject) =>
      guard.confirm(
        () => resolve(),
        () => reject(new Error("作業対象の変更を取り消しました。")),
      ),
    );
    try {
      const current = await accountApi<WorkContextSnapshot>("/account/work-context");
      await accountApi<WorkContextSnapshot>("/account/work-context", {
        method: "PUT",
        ...accountJsonBody({ context: value, expectedRevision: current.revision }),
      });
    } catch {
      // Context navigation still proceeds even if persisting last selection fails.
    }
    const search = contextSearch(targetContext(next.target), "account");
    navigate(`/app/banners${search}`);
  }, [data, guard, navigate]);

  const setSelection = useCallback((value: string) => {
    if (!data) return;
    const match = /^(work|circle):([A-Za-z0-9_-]{1,128})$/u.exec(value);
    if (!match) return;
    const nextContext = match[1] === "work" ? { workId: match[2]! } : { circleId: match[2]! };
    const next = resolveBannerTarget(nextContext, data.works, data.circles, data.session);
    if (next.status !== "ready") {
      setError(next.message);
      return;
    }
    navigate(`/app/banners${contextSearch(targetContext(next.target), "account")}`);
  }, [data, navigate]);

  const contextKey = `${userId}:${selection}`;
  const [cardSize, setCardSize] = useState<CardSize>(() => readCardSize(userId));
  useEffect(() => {
    setCardSize(readCardSize(userId));
  }, [userId]);

  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [query, setQuery] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [untranslated, setUntranslated] = useState(false);
  const multilingual = (selectedTarget?.languages.length ?? 0) > 1;
  useLayoutEffect(() => {
    if (!multilingual) {
      setUntranslated(false);
      setMissingOnly(false);
    }
  }, [multilingual]);
  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [deliveryModalOpen, setDeliveryModalOpen] = useState(false);
  const [notesModalOpen, setNotesModalOpen] = useState(false);
  const [localesModalOpen, setLocalesModalOpen] = useState(false);
  const [selectedBannerId, setSelectedBannerId] = useState<string | null>(null);
  const [pausingIds, setPausingIds] = useState<ReadonlySet<string>>(new Set());
  const [pauseError, setPauseError] = useState<string | null>(null);
  const now = useStateClock(data?.banners ?? NO_BANNERS);

  const [publicLocale, setPublicLocale] = useState("ja");
  const [issuedPublicLinks, setIssuedPublicLinks] = useState<Record<string, IssuedLi1Link>>({});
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

  const pauseScope = useOperationScope(`${contextKey}:${canMutate}`);
  const publicScope = useOperationScope(
    `${contextKey}:${publicLocale}:${canMutate}:${selectedTarget?.linkPermissions.join(",") ?? ""}`,
  );
  const copyScope = useOperationScope(`${contextKey}:${publicLocale}`);
  const lastWorkByCircle = useMemo(() => new Map<string, string>(), [userId]);

  const localesKey = selectedTarget?.publicUrls.map((item) => `${item.locale}:${item.isDefault}`).join(",") ?? "";

  useLayoutEffect(() => {
    updateEditing(null);
    updateDeleting(null);
    setGuidanceOpen(false);
    setDeliveryModalOpen(false);
    setNotesModalOpen(false);
    setLocalesModalOpen(false);
    setSelectedBannerId(null);
    setIssuedPublicLinks(current => Object.keys(current).length ? {} : current);
    setQuery("");
    setMissingOnly(false);
    setUntranslated(false);
    setPauseError(null);
    setPublicLinkError(null);
    setIssuingPublicUrl(null);
    publicBusy.current = false;
  }, [contextKey]);

  useEffect(() => {
    setPublicLocale((current) =>
      selectedTarget?.publicUrls.some((item) => item.locale === current)
        ? current
        : (selectedTarget?.publicUrls.find((item) => item.isDefault)?.locale
          ?? selectedTarget?.publicUrls.find((item) => item.locale === "ja")?.locale
          ?? selectedTarget?.publicUrls[0]?.locale
          ?? "ja"),
    );
  }, [contextKey, localesKey]);

  useLayoutEffect(() => {
    publicBusy.current = false;
    setIssuingPublicUrl(null);
    setPublicLinkError(null);
  }, [publicScope]);

  useLayoutEffect(() => {
    setPausingIds(current => current.size ? new Set<string>() : current);
  }, [pauseScope]);

  if (selectedTarget?.scope === "work") {
    lastWorkByCircle.set(selectedTarget.circle.id, selectedTarget.id);
  }

  const visibleBanners = useMemo(() => {
    if (!data?.banners || !selectedTarget) return [];
    const banners = data.banners.filter((banner) => targetDelivers(selectedTarget, banner));
    if (selectedTarget.scope === "circle") return sortedBanners(banners);
    const locales = new Set(selectedTarget.languages.map(language => language.locale));
    return sortedBanners(banners.map(banner => banner.scope === "circle"
      ? { ...banner, missingLocales: banner.missingLocales.filter(locale => locales.has(locale)) }
      : banner));
  }, [data?.banners, selectedTarget]);

  const bannerStates = useMemo(
    () => new Map(visibleBanners.map((banner) => [banner.id, displayState(banner, now)])),
    [visibleBanners, now],
  );

  const deliveryCounts = useMemo(() => {
    const byLocale = new Map<string, number>();
    const exclusions = new Map<string, ManagedBanner[]>();
    if (selectedTarget?.scope === "circle") {
      for (const banner of visibleBanners) {
        if (bannerStates.get(banner.id) !== "active") continue;
        for (const locale of new Set(banner.variants.map(variant => variant.locale))) {
          byLocale.set(locale, (byLocale.get(locale) ?? 0) + 1);
        }
        for (const id of new Set(banner.excludedWorkIds)) {
          const excluded = exclusions.get(id);
          if (excluded) excluded.push(banner);
          else exclusions.set(id, [banner]);
        }
      }
    }
    return { byLocale, exclusions };
  }, [selectedTarget, visibleBanners, bannerStates]);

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
  const publicUrl = selectedTarget?.publicUrls.find((item) => item.locale === publicLocale)?.url ?? null;
  const deliveryLocale = selectedTarget?.scope === "work" && publicUrl ? publicLocale : null;

  const deliveryPositions = useMemo(() => {
    const positions = new Map<string, number>();
    if (deliveryLocale === null) return positions;
    for (const banner of visibleBanners) {
      if (deliveredIn(banner, deliveryLocale, now)) positions.set(banner.id, positions.size + 1);
    }
    return positions;
  }, [visibleBanners, deliveryLocale, now]);

  const missingIn = (banner: ManagedBanner) =>
    deliveryLocale !== null && !banner.variants.some((variant) => variant.locale === deliveryLocale);

  const missingCount = visibleBanners.filter(
    (banner) => (stateFilter === "all" || bannerStates.get(banner.id) === stateFilter) && missingIn(banner),
  ).length;

  const matches = visibleBanners.filter(
    (banner) =>
      (stateFilter === "all" || bannerStates.get(banner.id) === stateFilter)
      && (!missingOnly || missingIn(banner))
      && (!searchable || matchesQuery(banner, query)),
  );
  const untranslatedBanners = matches.filter(banner => banner.missingLocales.length > 0);
  const filteredBanners = untranslated ? untranslatedBanners : matches;
  if (stateFilter === "scheduled") {
    filteredBanners.sort((left, right) => (left.startsAt ?? 0) - (right.startsAt ?? 0) || comparePublicOrder(left, right));
  }

  const [bannerPage, setBannerPage] = useState(0);
  useLayoutEffect(() => {
    setBannerPage(0);
  }, [contextKey, query, stateFilter, missingOnly, untranslated, deliveryLocale]);
  const lastPage = Math.max(0, Math.ceil(filteredBanners.length / BANNER_PAGE_SIZE) - 1);
  const currentPage = Math.min(bannerPage, lastPage);
  const start = currentPage * BANNER_PAGE_SIZE;
  const pageBanners = filteredBanners.slice(start, start + BANNER_PAGE_SIZE);

  const canCreate = canMutate && (selectedTarget?.permissions.includes("banner.create") ?? false);
  const hasLanguages = (selectedTarget?.languages.length ?? 0) > 0;
  const [searchRequested, setSearchRequested] = useState(false);
  const shortcuts = useListKeyboardShortcuts({
    items: pageBanners,
    disabled: !data || !selectedTarget,
    onOpen: index => {
      const banner = pageBanners[index];
      if (banner) setSelectedBannerId(banner.id);
    },
    onCreate: canCreate && hasLanguages ? () => setEditing("new") : undefined,
    onFocusSearch: searchable ? () => {
      setSearchRequested(true);
      setFiltersOpen(true);
    } : undefined,
  });

  function upcomingPosition(banner: ManagedBanner, locale: string) {
    const at = banner.startsAt;
    if (at === null || !deliveredIn(banner, locale, at)) return null;
    let position = 1;
    for (const item of visibleBanners) {
      if (item === banner) break;
      if (deliveredIn(item, locale, at)) position++;
    }
    return position;
  }

  const issuedPublicLink = publicUrl
    ? (issuedPublicLinks[publicUrl]
      ?? selectedTarget?.publicUrls.find((item) => item.url === publicUrl)?.li1Link
      ?? undefined)
    : undefined;

  function changeCardSize(next: CardSize) {
    setCardSize(next);
    try {
      window.localStorage.setItem(cardSizeStorageKey(userId), next);
    } catch {
      // Ignore storage quota / private-mode errors.
    }
  }

  async function issuePublicJsonLink() {
    if (
      !publicUrl
      || selectedTarget?.scope !== "work"
      || publicBusy.current
      || !canMutate
      || !selectedTarget.linkPermissions.includes("link.create")
    ) {
      return;
    }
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
      if (ticket.current()) {
        setPublicLinkError(`固定リンクを発行できませんでした。${errorMessage(caught)}`);
      }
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
          ? [savedBanner, ...(current ?? []).filter((banner) => banner.id !== savedBanner.id)]
          : (current?.map((banner) => (banner.id === savedBanner.id ? savedBanner : banner)) ?? [savedBanner]),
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
        current?.map((item) => (item.id === banner.id ? { ...item, paused: nextPaused } : item))
        ?? [{ ...banner, paused: nextPaused }],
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
        sortedBanners(current?.map((item) => (item.id === updated.id ? updated : item)) ?? [updated]),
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
          current?.map((item) => (item.id === previousBanner.id ? previousBanner : item)) ?? [previousBanner],
        ),
      );
      if (caught instanceof ApiClientError && caught.status === 401) return;
      if (caught instanceof ApiClientError && caught.code === "BANNER_CONFLICT") {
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
          ? (current?.map((banner) => (banner.id === bannerId ? latest : banner)) ?? [latest])
          : (current?.filter((banner) => banner.id !== bannerId) ?? []),
      ),
    );
  }

  if (!data) {
    if (error) {
      return (
        <Notice
          actions={
            <Button variant="secondary" size="sm" onClick={() => setAttempt((count) => count + 1)}>
              再試行
            </Button>
          }
        >
          {error}
        </Notice>
      );
    }
    return <LoadingScreen label="バナーを読み込んでいます" />;
  }

  const { session, works, circles } = data;
  const developerMode = accountSnapshot.user.developerMode;
  const circleAvailable = Boolean(selectedTarget && circles.some((circle) => circle.id === selectedTarget.circle.id));
  const languages = orderedLanguages(selectedTarget?.languages ?? []);
  const singleLanguageWork = selectedTarget?.scope === "work" && languages.length <= 1;
  const isTrueEmpty = hasLanguages && visibleBanners.length === 0;

  const addButton = canCreate && hasLanguages ? (
    <Button aria-label="バナーを追加" title="バナーを追加" onClick={() => setEditing("new")}>
      <Plus size={16} aria-hidden="true" />
      追加
    </Button>
  ) : null;

  const openCircle = selectedTarget?.scope === "work" && circleAvailable
    ? () => setSelection(`circle:${selectedTarget.circle.id}`)
    : null;

  const publicLocales = orderedLanguages(selectedTarget?.publicUrls ?? []);
  const canIssueLi1 = selectedTarget?.linkPermissions.includes("link.create") ?? false;
  const circleWorks = selectedTarget?.scope === "circle"
    ? works.filter((work) => work.circle.id === selectedTarget.circle.id)
    : [];
  const membership = selectedTarget
    ? session.circles.find((circle) => circle.id === selectedTarget.circle.id)
    : null;
  const missingAction = selectedTarget ? missingPermissionAction(selectedTarget.permissions) : null;
  const permissionNotice = selectedTarget && missingAction ? (
    <PermissionNotice
      missingAction={missingAction}
      circleName={selectedTarget.circle.name}
      roleLabel={membership ? roleLabel(membership.role) : undefined}
      manageHref={`/app/circles/${selectedTarget.circle.id}${contextSearch(context ?? {}, "account")}`}
    />
  ) : null;

  const circleTarget = selectedTarget?.scope === "work"
    ? resolveBannerTarget({ circleId: selectedTarget.circle.id }, works, circles, session)
    : null;
  const circleNoteTarget = circleTarget?.status === "ready" ? noteTarget(circleTarget.target) : null;
  const circleNoteWritable =
    circleTarget?.status === "ready"
    && canMutate
    && circleTarget.target.permissions.includes("banner.update");

  const lastWork = selectedTarget?.scope === "work"
    ? selectedTarget.id
    : selectedTarget
      ? lastWorkByCircle.get(selectedTarget.circle.id)
      : undefined;
  const selectableCircleList = circles.filter((circle) => circle.permissions.includes("banner.view"));
  const activeWorkForCircle = selectedTarget
    ? (lastWork ?? works.find((item) => item.circle.id === selectedTarget.circle.id)?.id)
    : undefined;
  const activeFilterCount =
    (stateFilter !== "all" ? 1 : 0) + (query.trim() ? 1 : 0) + (missingOnly ? 1 : 0);
  function resetFilters() {
    setStateFilter("all");
    setQuery("");
    setMissingOnly(false);
    setUntranslated(false);
  }
  const currentGuidanceShort = selectedTarget?.mediaGuidance
    ? selectedTarget.mediaGuidance.mode === "pixels"
      ? `${selectedTarget.mediaGuidance.width}×${selectedTarget.mediaGuidance.height}`
      : `${selectedTarget.mediaGuidance.width}:${selectedTarget.mediaGuidance.height}`
    : "未設定";
  const canUpdateWorkLocales = Boolean(
    selectedTarget?.scope === "work" && (
      accountBootstrap.selectedCircle?.id === selectedTarget.circle.id
        ? accountBootstrap.selectedCircle.permissions.includes("work.update")
        : membership && membership.role !== "member"
    ),
  );
  const canManageCirclePermissions = Boolean(
    selectedTarget && accountBootstrap.selectedCircle?.id === selectedTarget.circle.id
      ? accountBootstrap.selectedCircle.permissions.includes("permission.manage")
      : membership && membership.role !== "member",
  );
  const inspectedBanner = selectedBannerId !== "__closed__"
    ? (pageBanners.find((item) => item.id === selectedBannerId) ?? pageBanners[0] ?? null)
    : null;

  return (
    <>
      {shortcuts.helpModal}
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
            <a className={buttonClass({ variant: "secondary", size: "sm" })} href="/login">
              再ログイン
            </a>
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
                <Link className={buttonClass({ variant: "secondary" })} to="/app/circles">
                  サークル管理を開く
                </Link>
              }
            />
          )}
        </>
      ) : (
        <>
          <PageHeading
            title={selectedTarget.scope === "circle" ? "サークル共通" : "バナー"}
            actions={
              <>
                <Segments
                  label="表示範囲"
                  value={selectedTarget.scope}
                  options={[
                    { id: "work", label: "作品", disabled: !activeWorkForCircle },
                    { id: "circle", label: "サークル共通", disabled: !circleAvailable },
                  ]}
                  onChange={(id) => {
                    if (id === "circle") {
                      if (circleAvailable) setSelection(`circle:${selectedTarget.circle.id}`);
                      return;
                    }
                    if (activeWorkForCircle) setSelection(`work:${activeWorkForCircle}`);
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
                    options={cardSizes.map((s) => ({ id: s.value, label: s.label }))}
                    onChange={(id) => changeCardSize(id as CardSize)}
                  />
                </span>
              )}
              {multilingual && visibleBanners.length > 0 && (
                <MissingLocaleFilter count={untranslatedBanners.length} active={untranslated} onChange={setUntranslated} />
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
              {selectedTarget.scope === "work" && !singleLanguageWork && languages.length > 1 && (
                <span className="inline-select public-json__locale">
                  <Translate size={15} className="inline-select__icon" aria-hidden="true" />
                  <select
                    aria-label="表示言語"
                    value={publicLocale}
                    onChange={(event) => {
                      setPublicLocale(event.target.value);
                      setPublicLinkError(null);
                    }}
                  >
                    {languages.map((l) => (
                      <option key={l.locale} value={l.locale}>
                        {l.locale.toUpperCase()}
                      </option>
                    ))}
                  </select>
                  <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
                </span>
              )}
              {selectedTarget.scope === "work" && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="banner-toolbar__btn"
                  aria-label="対応言語を設定"
                  title="対応言語を設定"
                  onClick={() => setLocalesModalOpen(true)}
                >
                  <Translate size={16} aria-hidden="true" />
                  <span>言語</span>
                  {languages.length > 1 && <span className="banner-toolbar__meta num">{languages.length}</span>}
                </Button>
              )}
              {selectedTarget.scope === "work" && publicUrl && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="banner-toolbar__btn"
                  aria-label="配信 URL"
                  title="ゲーム組み込み用 配信 URL"
                  onClick={() => setDeliveryModalOpen(true)}
                >
                  <BracketsCurly size={16} aria-hidden="true" />
                  <span>配信 URL</span>
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="banner-toolbar__btn"
                aria-label="メモ"
                title="共有メモ"
                onClick={() => setNotesModalOpen(true)}
              >
                <NotePencil size={16} aria-hidden="true" />
                <span>メモ</span>
              </Button>
              {selectedTarget.scope === "work" && selectedTarget.permissions.includes("banner.update") && (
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
                  {selectedTarget.mediaGuidance && <span className="banner-toolbar__meta num">{currentGuidanceShort}</span>}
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

              {selectedTarget.scope === "circle" && (
                <details className="circle-delivery">
                  <summary>
                    <Users size={20} aria-hidden="true" />
                    配信状況<span>{circleWorks.length}作品</span>
                  </summary>
                  <WorkPages key={selectedTarget.id} works={circleWorks}>{page => (
                    <div className="circle-delivery__scroll">
                      <table className="circle-delivery__table">
                        <thead>
                          <tr>
                            <th scope="col">作品</th>
                            <th scope="col">言語・配信</th>
                          </tr>
                        </thead>
                        <tbody>
                          {page.map((work) => (
                            <tr key={work.id}>
                              <th scope="row">{work.name}</th>
                              <td>
                                {work.publicUrls.length === 0 ? (
                                  <span>言語未設定</span>
                                ) : (
                                  <ul className="circle-delivery__locales">
                                    {orderedLanguages(work.publicUrls).map((item) => {
                                      const exceptions = deliveryCounts.exclusions.get(work.id) ?? [];
                                      const excluded = exceptions.length;
                                      const delivered = (deliveryCounts.byLocale.get(item.locale) ?? 0)
                                        - exceptions.filter(b => deliveredIn(b, item.locale, now)).length;
                                      const missing = stateCounts.active - excluded - delivered;
                                      return (
                                        <li key={item.locale}>
                                          <a className="link" href={item.url} target="_blank" rel="noreferrer">
                                            {item.locale}
                                            <ArrowSquareOut size={14} aria-hidden="true" />
                                          </a>
                                          <span>配信 {delivered}</span>
                                          {excluded > 0 && <span>除外 {excluded}</span>}
                                          {missing > 0 && (
                                            <span className="status status--warning">
                                              <Warning size={16} aria-hidden="true" />
                                              未設定 {missing}
                                            </span>
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}</WorkPages>
                </details>
              )}

              {!hasLanguages ? (
                <EmptyState
                  icon={<Translate size={24} />}
                  title={selectedTarget.scope === "work" ? "作品の言語が未設定です" : "言語が未設定です"}
                  actions={
                    selectedTarget.scope === "work" ? (
                      <Button variant="secondary" onClick={() => setLocalesModalOpen(true)}>
                        作品の言語を設定
                      </Button>
                    ) : (
                      <Link
                        className={buttonClass({ variant: "secondary" })}
                        to={`/app/circles/${selectedTarget.circle.id}/works`}
                      >
                        作品の言語を設定
                        <ArrowUpRight size={16} aria-hidden="true" />
                      </Link>
                    )
                  }
                />
              ) : visibleBanners.length === 0 ? (
                <EmptyState icon={<ImageSquare size={24} />} title="バナーがありません" actions={addButton} />
              ) : (
                <>
                  {activeFilterCount > 0 && (
                    <div className="state-filter">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="state-filter__summary"
                        onClick={() => setFiltersOpen(true)}
                      >
                        <Funnel size={16} aria-hidden="true" />
                        <span>
                          {stateFilters.find((f) => f.value === stateFilter)?.label}
                          {query && ` / ${query}`}
                          {missingOnly && ` / ${deliveryLocale} 未設定`}
                        </span>
                      </Button>
                      <Button variant="ghost" size="sm" onClick={resetFilters}>解除</Button>
                    </div>
                  )}
                  {filteredBanners.length === 0 && (
                    <p className="state-filter__empty">
                      {query.trim() || missingOnly || untranslated
                        ? "該当するバナーがありません"
                        : stateFilter !== "all"
                          ? emptyFilterLabels[stateFilter]
                          : "バナーがありません"}
                      {untranslated && activeFilterCount === 0 && (
                        <Button variant="ghost" size="sm" onClick={resetFilters}>解除</Button>
                      )}
                    </p>
                  )}
                  {lastPage > 0 && (
                    <nav aria-label="バナーのページ">
                      <Button size="sm" variant="ghost" disabled={!currentPage} onClick={() => setBannerPage(currentPage - 1)}>前へ</Button>
                      <span role="status">{start + 1}〜{start + pageBanners.length} / {filteredBanners.length}件</span>
                      <Button size="sm" variant="ghost" disabled={currentPage === lastPage} onClick={() => setBannerPage(currentPage + 1)}>次へ</Button>
                    </nav>
                  )}
                  {filteredBanners.length > 0 && (
                    <div className={inspectedBanner ? "banner-studio" : undefined}>
                      <section ref={shortcuts.listRef} className={`banner-grid banner-grid--${cardSize}`} aria-label="登録済みバナー">
                        {pageBanners.map((banner) => {
                          const state = bannerStates.get(banner.id)!;
                          const shared = selectedTarget.scope === "work" && banner.scope === "circle";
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
                                        position: deliveryPositions.get(banner.id) ?? null,
                                        upcoming: false,
                                      }
                                    : state === "scheduled"
                                      ? {
                                          locale: deliveryLocale,
                                          position: upcomingPosition(banner, deliveryLocale),
                                          upcoming: true,
                                        }
                                      : null
                              }
                              sharedFromCircle={shared}
                              selected={inspectedBanner?.id === banner.id}
                              totalCount={filteredBanners.length}
                              canUpdate={!shared && canMutate && selectedTarget.permissions.includes("banner.update")}
                              canDelete={!shared && canMutate && selectedTarget.permissions.includes("banner.delete")}
                              canDuplicate={!shared && canCreate}
                              pausing={pausingIds.has(banner.id)}
                              onSelect={() => setSelectedBannerId(banner.id)}
                              onEdit={() => setEditing(banner)}
                              onDelete={() => setDeleting(banner)}
                              onDuplicate={() => setEditing({ duplicateOf: banner })}
                              onTogglePause={() => void togglePause(banner)}
                              onOpenCircle={shared ? openCircle : null}
                            />
                          );
                        })}
                      </section>
                      {inspectedBanner && (() => {
                        const inspectedState = bannerStates.get(inspectedBanner.id)!;
                        const inspectedShared = selectedTarget.scope === "work" && inspectedBanner.scope === "circle";
                        return (
                          <BannerInspector
                            key={inspectedBanner.id}
                            banner={inspectedBanner}
                            state={inspectedState}
                            languages={languages}
                            singleLanguage={singleLanguageWork}
                            activeLocale={deliveryLocale}
                            onLocaleChange={(nextLocale) => {
                              setPublicLocale(nextLocale);
                              setPublicLinkError(null);
                            }}
                            sharedFromCircle={inspectedShared}
                            canUpdate={!inspectedShared && canMutate && selectedTarget.permissions.includes("banner.update")}
                            canDelete={!inspectedShared && canMutate && selectedTarget.permissions.includes("banner.delete")}
                            canDuplicate={!inspectedShared && canCreate}
                            pausing={pausingIds.has(inspectedBanner.id)}
                            onClose={() => setSelectedBannerId("__closed__")}
                            onEdit={() => setEditing(inspectedBanner)}
                            onDelete={() => setDeleting(inspectedBanner)}
                            onDuplicate={() => setEditing({ duplicateOf: inspectedBanner })}
                            onTogglePause={() => void togglePause(inspectedBanner)}
                            onManageLocales={selectedTarget.scope === "work" ? () => setLocalesModalOpen(true) : null}
                          />
                        );
                      })()}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

      {editing
        && selectedTarget
        && editingScope.current === contextKey
        && selectedTarget.permissions.includes(
          editing === "new" || "duplicateOf" in editing ? "banner.create" : "banner.update",
        ) && (
          <BannerDialog
            key={`${contextKey}:${
              editing === "new" ? "new" : "duplicateOf" in editing ? `duplicate:${editing.duplicateOf.id}` : editing.id
            }`}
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
            onDuplicate={canCreate ? (banner) => setEditing({ duplicateOf: banner }) : null}
          />
        )}

      {deleting
        && selectedTarget
        && deletingScope.current === contextKey
        && selectedTarget.permissions.includes("banner.delete") && (
          <DeleteDialog
            key={`${contextKey}:${deleting.id}`}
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
              setBanners((current) => current?.filter((banner) => banner.id !== bannerId) ?? []);
              showToast("バナーを削除しました。");
            }}
          />
        )}

      {guidanceOpen
        && selectedTarget?.scope === "work"
        && selectedTarget.permissions.includes("banner.update") && (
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
              <Button variant="ghost" onClick={resetFilters}>解除</Button>
            </span>
            <Button onClick={() => setFiltersOpen(false)}>表示</Button>
          </>
        }
      >
        <div className="field">
          <label className="field__label" htmlFor="banner-state-filter">状態</label>
          <span className="banner-select banner-select--full">
            <select
              id="banner-state-filter"
              value={stateFilter}
              onChange={(event) => setStateFilter(event.target.value as StateFilter)}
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
          <Checkbox checked={missingOnly} onChange={(event) => setMissingOnly(event.target.checked)}>
            <span className="check__text">
              {deliveryLocale} 未設定のみ
              <span className="check__sub num">{missingCount}件</span>
            </span>
          </Checkbox>
        )}
        {searchable && (
          <div className="field">
            <label className="field__label" htmlFor="banner-search">管理名・リンク先 URL</label>
            <Input
              id="banner-search"
              autoFocus={searchRequested}
              onFocus={() => setSearchRequested(false)}
              className="input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
      </Modal>

      {selectedTarget?.scope === "work" && publicUrl && (
        <Modal
          open={deliveryModalOpen}
          title="配信 URL"
          description={selectedTarget.name}
          onClose={() => setDeliveryModalOpen(false)}
          footer={<Button onClick={() => setDeliveryModalOpen(false)}>閉じる</Button>}
        >
          <div className="dialog-form">
            {!singleLanguageWork && publicLocales.length > 1 && (
              <div className="field">
                <label className="field__label" htmlFor="delivery-modal-locale">言語</label>
                <span className="banner-select banner-select--full">
                  <select
                    id="delivery-modal-locale"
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
                  <CaretDown size={16} aria-hidden="true" />
                </span>
              </div>
            )}
            <div className="delivery-bar__row">
              {developerMode ? (
                <code className="delivery-bar__code" title={publicUrl}>
                  {displayUrl(publicUrl)}
                </code>
              ) : (
                <span>ゲーム組み込み用の配信 URL</span>
              )}
              <span className="delivery-bar__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="配信 URL をコピー"
                  onClick={() => void copyPublicUrl(publicUrl, "配信 URL")}
                >
                  <Copy size={16} aria-hidden="true" />コピー
                </Button>
                {developerMode && (
                  <a
                    className="icon-btn"
                    href={publicUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="公開 JSON を開く"
                  >
                    <ArrowSquareOut size={18} aria-hidden="true" />
                  </a>
                )}
              </span>
            </div>
            {(developerMode || issuedPublicLink || canIssueLi1) && (
              <div className="delivery-bar__fixed-body">
                <ServiceGlyph icon={getService("li1").icon} size={16} />
                <span>固定リンク</span>
                {issuedPublicLink ? (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="public-json__fixed-url"
                      aria-label="配信 URL の固定リンクをコピー"
                      onClick={() => void copyPublicUrl(issuedPublicLink.fixedUrl, "配信 URL の固定リンク")}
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
                  href={serviceHref("li1", context ?? {}, "account")}
                >
                  {getService("li1").name}
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              </div>
            )}
            {publicLinkError && (
              <span className="public-json__error" role="alert">
                {publicLinkError}
              </span>
            )}
          </div>
        </Modal>
      )}

      {selectedTarget && (
        <Modal
          open={notesModalOpen}
          title="共有メモ"
          description={selectedTarget.name}
          onClose={() => setNotesModalOpen(false)}
          footer={<Button onClick={() => setNotesModalOpen(false)}>閉じる</Button>}
        >
          <div className="dialog-form">
            {circleNoteTarget && (
              <NoteSection
                key={`${contextKey}:circle`}
                target={circleNoteTarget}
                label="サークル共通のメモ"
                writable={circleNoteWritable}
                expired={expired}
                retry={() => void refresh()}
              />
            )}
            <NoteSection
              key={`${contextKey}:${selectedTarget.scope}`}
              target={noteTarget(selectedTarget)}
              label={selectedTarget.scope === "work" ? "作品のメモ" : "サークル共通のメモ"}
              writable={canMutate && selectedTarget.permissions.includes("banner.update")}
              expired={expired}
              retry={() => void refresh()}
            />
          </div>
        </Modal>
      )}

      {selectedTarget?.scope === "work" && (
        <WorkLocalesModal
          open={localesModalOpen}
          onClose={() => setLocalesModalOpen(false)}
          circleId={selectedTarget.circle.id}
          circleName={selectedTarget.circle.name}
          roleLabelText={membership ? roleLabel(membership.role) : undefined}
          workId={selectedTarget.id}
          workName={selectedTarget.name}
          initialSettings={
            languages.length > 0
              ? {
                  primaryLocale: languages.find((item) => item.isDefault)?.locale ?? languages[0]!.locale,
                  locales: languages.map((item) => item.locale),
                }
              : undefined
          }
          canUpdate={canUpdateWorkLocales}
          canManagePermissions={canManageCirclePermissions}
          onSaved={async () => {
            await refresh();
          }}
        />
      )}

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
    </>
  );
}
