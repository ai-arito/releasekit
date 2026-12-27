import { useQuickCreate } from "../../lib/use-quick-create";
import { copyText } from "../shared/clipboard";
import { toTokyoInput as datetimeInput } from "../shared/format";
import { InfoModal, InlineSelect, missingActionSummary } from "../shared/ui";
import { useDisclosure, useMediaQuery } from "../shared/hooks";
import { EXPLICIT_OVERVIEW_PATH } from "../../../shared/account-types";
import { DraftHistoryButtons } from "../../components/draft-history-buttons";
import { useDraftHistory } from "../../lib/use-draft-history";
import { useListSearch } from "../../lib/use-list-search";
import "../shared/styles.css";
import "./styles.css";
import { MissingLocaleFilter } from "../../components/missing-locale-filter";
import { ShareCardDialog } from "./lazy-share";
import type { ShareEntry } from "./share-card-dialog";
import {
  Avatar,
  buttonClass,
  ConfirmDialog,
  EmptyState,
  IconButton,
  PageHeading,
  PermissionNotice,
  Button,
  Modal,
  Notice,
  SavingIndicator,
  Segments,
  ServiceGlyph,
  Skeleton,
  StatusDot,
  SummaryCell,
  Tag,
  useListKeyboardShortcuts,
  useUnsavedChanges,
} from "@service-arito/ui";
import { contextSearch } from "@service-arito/brand";
import {
  ArrowUpRight,
  BookOpen,
  BracketsCurly,
  CaretDown,
  CaretRight,
  Check,
  Clock,
  ClockCounterClockwise,
  Copy,
  Desktop,
  Eye,
  EyeSlash,
  Funnel,
  GitBranch,
  Globe,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Link } from "react-router-dom";
import {
  CHANGELOG_CHANNELS,
  CHANGELOG_OPTIONAL_FIELDS,
  CHANGELOG_PLATFORMS,
  DEFAULT_OPTIONAL_FIELDS,
  missingLocales,
  optionLabel,
  type ChangelogChannel,
  type ChangelogLocale,
  type ChangelogLocalization,
  type ChangelogOptionalField,
  type ChangelogPlatform,
  type ChangelogSettings,
  type ChangelogUpdateType,
} from "@service-arito/logset-core/browser";
import { ErrorNotice, Select } from "./ui";
import { ChangelogsProvider, logsetApi as api, useChangelogsSession as useSession } from "./changelogs-context";
import { useToast } from "../../context/toast-context";
import { ApiClientError, jsonBody } from "../../lib/api";
import { useWorkPage } from "../work-page";
import { useWorkSummaries } from "../../components/work-summaries";
import { WorkLocalesModal } from "../shared/lazy-panel";
import { formatDate } from "./date";
import type { ChangelogEntry, EntryPublishMode, ManagedOutput, OutputDetail } from "./types";
import { languageName, normalizedEntry, prepareEntry, type EntryDraft, type LocalizationDraft, type LocalizationDrafts } from "./entry-draft";
import { EntryPreview, entrySaveLabel, RESCHEDULE_WARNING } from "./entry-preview";

const DEFAULT_LANGUAGE_SETTINGS = { primaryLocale: "ja", locales: ["ja"] } as const;

type LocalizationStatus = {
  label: string;
  tone: "complete" | "required" | "attention" | "optional";
};

type EditorViewMode = "split" | "edit" | "preview";

function currentDatetimeInTokyo(): string {
  return datetimeInput(Date.now());
}

function publishedTimestamp(value: string): number {
  return Date.parse(`${value}+09:00`);
}

function displayPublicUrl(value: string): string {
  const url = new URL(value);
  return `${url.host}${url.pathname}${url.search}`;
}

function settingsCopy(settings: ChangelogSettings): ChangelogSettings {
  return {
    primaryLocale: settings.primaryLocale || DEFAULT_LANGUAGE_SETTINGS.primaryLocale,
    locales: settings.locales.length > 0 ? [...settings.locales] : [...DEFAULT_LANGUAGE_SETTINGS.locales],
    updateTypes: [...settings.updateTypes],
    hiddenPublicUpdateTypes: [...(settings.hiddenPublicUpdateTypes ?? [])],
    optionalFields: [...settings.optionalFields],
  };
}

function defaultSettingsForWork(languageSettings: Pick<ChangelogSettings, "primaryLocale" | "locales"> | null): ChangelogSettings {
  const languages = languageSettings?.locales.length ? languageSettings : DEFAULT_LANGUAGE_SETTINGS;
  return {
    primaryLocale: languages.primaryLocale || DEFAULT_LANGUAGE_SETTINGS.primaryLocale,
    locales: [...languages.locales],
    updateTypes: [], hiddenPublicUpdateTypes: [], optionalFields: [...DEFAULT_OPTIONAL_FIELDS],
  };
}

function sortEntriesForManagement(entries: readonly ChangelogEntry[]): ChangelogEntry[] {
  return [...entries].sort((left, right) => {
    const leftDraft = left.status === "draft" ? 0 : 1;
    const rightDraft = right.status === "draft" ? 0 : 1;
    if (leftDraft !== rightDraft) return leftDraft - rightDraft;
    const leftKey = left.status === "draft" ? left.updatedAt : left.publishedAt;
    const rightKey = right.status === "draft" ? right.updatedAt : right.publishedAt;
    if (leftKey !== rightKey) return rightKey - leftKey;
    if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt;
    return right.id.localeCompare(left.id);
  });
}

function channelValue(value: string): ChangelogChannel {
  const option = CHANGELOG_CHANNELS.find((item) => item.value === value);
  if (!option) throw new Error(`Unsupported release channel: ${value}`);
  return option.value;
}

function localizationFor(entry: ChangelogEntry, locale: ChangelogLocale): ChangelogLocalization {
  const localization = entry.localizations.find((item) => item.locale === locale) ?? entry.localizations[0];
  if (!localization) throw new Error(`Entry ${entry.id} is missing its primary localization.`);
  return localization;
}

function localizationStatus(
  locale: ChangelogLocale,
  primaryLocale: ChangelogLocale,
  draft: LocalizationDraft | undefined,
): LocalizationStatus {
  if (draft?.content.trim()) return { label: "入力済み", tone: "complete" };
  if (draft?.title.trim()) return { label: "本文が必要", tone: "attention" };
  if (locale === primaryLocale) return { label: "未入力（必須）", tone: "required" };
  return { label: "未入力", tone: "optional" };
}

const SUGGESTED_UPDATE_TYPES = ["新機能", "改善", "不具合修正", "お知らせ"];

const GUIDE_PATH = "/docs/changelogs/guide";

function toggleValue<T>(values: T[], value: T) {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}

const COPY_TARGETS = {
  page: { label: "公開ページの URL", copy: "公開ページ URL をコピー", open: "公開ページを開く" },
  json: { label: "公開 JSON の URL", copy: "公開 JSON をコピー", open: "公開 JSON を開く" },
  link: { label: "固定リンク", copy: "固定リンクをコピー", open: "固定リンクを開く" },
} as const;
type CopyTarget = keyof typeof COPY_TARGETS;

const PUBLISH_MODES: readonly { value: EntryPublishMode; label: string }[] = [
  { value: "now", label: "今すぐ公開" },
  { value: "draft", label: "下書き" },
  { value: "scheduled", label: "日時指定" },
];

const EDITOR_VIEW_MODES_DESKTOP: readonly { id: EditorViewMode; label: string }[] = [
  { id: "split", label: "2ペイン" },
  { id: "edit", label: "編集" },
  { id: "preview", label: "プレビュー" },
];

const EDITOR_VIEW_MODES_COMPACT: readonly { id: "edit" | "preview"; label: string }[] = [
  { id: "edit", label: "編集" },
  { id: "preview", label: "プレビュー" },
];

type EntryFilter = { query: string; hiddenUpdateTypes: ChangelogUpdateType[]; channel: string; platform: string; state: "" | "draft" | "published" | "scheduled"; untranslated: boolean };
const EMPTY_FILTER: EntryFilter = { query: "", hiddenUpdateTypes: [], channel: "", platform: "", state: "", untranslated: false };

function matchesFilter(entry: ChangelogEntry, filter: EntryFilter, now: number): boolean {
  const query = filter.query.trim().toLocaleLowerCase();
  if (query && ![entry.version, ...entry.localizations.flatMap((item) => [item.title ?? "", item.content])].some((text) => text.toLocaleLowerCase().includes(query))) return false;
  if (filter.hiddenUpdateTypes.length > 0 && entry.updateType !== null && filter.hiddenUpdateTypes.includes(entry.updateType)) return false;
  if (filter.channel && entry.channel !== null && entry.channel !== filter.channel) return false;
  if (filter.platform && entry.platforms.length > 0 && !entry.platforms.some((platform) => platform === filter.platform)) return false;
  if (filter.state === "draft" && entry.status !== "draft") return false;
  if (filter.state === "published" && (entry.status !== "published" || entry.publishedAt > now)) return false;
  if (filter.state === "scheduled" && (entry.status !== "published" || entry.publishedAt <= now)) return false;
  return true;
}

function settingsErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError) || !error.details) return undefined;
  const { updateType, field, locale } = error.details;
  if (error.code === "UPDATE_TYPE_IN_USE" && typeof updateType === "string") {
    return `更新種別「${updateType}」は入力済みの更新履歴で使われているため削除できません。絞り込みで該当の履歴を確認できます。`;
  }
  if (error.code === "OPTIONAL_FIELD_IN_USE" && typeof field === "string") {
    const option = CHANGELOG_OPTIONAL_FIELDS.find((item) => item.value === field);
    if (option) return `任意項目「${option.label}」は入力済みの更新履歴で使われているため、無効にできません。`;
  }
  if (error.code === "PRIMARY_LOCALE_INCOMPLETE" && typeof locale === "string") {
    return `${languageName(locale)}の翻訳がない更新履歴があるため、${languageName(locale)}を基準言語にできません。`;
  }
  return undefined;
}

function remainingLabel(milliseconds: number): string {
  const minutes = Math.max(1, Math.ceil(milliseconds / 60_000));
  if (minutes < 60) return `あと${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `あと${hours}時間${minutes % 60 ? `${minutes % 60}分` : ""}`;
  return `あと${Math.floor(hours / 24)}日`;
}

function excerpt(value: string, length = 80): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function markInvalid(event: FormEvent<HTMLInputElement | HTMLTextAreaElement>): void {
  event.currentTarget.setAttribute("aria-invalid", "true");
}

function clearInvalid(event: FormEvent<HTMLInputElement | HTMLTextAreaElement>): void {
  if (event.currentTarget.checkValidity()) event.currentTarget.removeAttribute("aria-invalid");
}

export function DashboardPage() {
  const { selection } = useSession();
  const { selectedWork, invalid } = selection;
  const key = JSON.stringify([selectedWork?.id, selectedWork?.permissions, selectedWork?.languageSettings, invalid]);
  return <WorkDashboard key={key} />;
}

function WorkDashboard() {
  const { snapshot, dashboard, selection, selectWorkspace, contextError } = useSession();
  const developerMode = snapshot.account.developerMode;
  const { showToast } = useToast();
  const [outputs, setOutputs] = useState<ManagedOutput[]>(dashboard.outputs);
  const [detail, setDetail] = useState<OutputDetail | null>(dashboard.detail);
  const [detailError, setDetailError] = useState<unknown>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  const [optimisticIds, setOptimisticIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<ChangelogEntry | "new" | null>(null);
  const [entrySettings, setEntrySettings] = useState<ChangelogSettings>(() => defaultSettingsForWork(null));
  const [entryOutput, setEntryOutput] = useState<ManagedOutput | null>(null);
  const [activeLocale, setActiveLocale] = useState<ChangelogLocale>(DEFAULT_LANGUAGE_SETTINGS.primaryLocale);
  const [editorView, setEditorView] = useState<EditorViewMode>("split");
  const [formError, setFormError] = useState<unknown>(null);
  const [localizationError, setLocalizationError] = useState<{ locale: ChangelogLocale; message: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsUpdateTypes, setSettingsUpdateTypes] = useState<ChangelogUpdateType[]>([]);
  const [settingsHiddenPublicUpdateTypes, setSettingsHiddenPublicUpdateTypes] = useState<ChangelogUpdateType[]>([]);
  const [settingsOptionalFields, setSettingsOptionalFields] = useState<ChangelogOptionalField[]>([]);
  const [updateTypeInput, setUpdateTypeInput] = useState("");
  const [updateTypeInputError, setUpdateTypeInputError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<unknown>(null);
  const [deletingEntry, setDeletingEntry] = useState<ChangelogEntry | null>(null);
  const [issuingLi1OutputId, setIssuingLi1OutputId] = useState<string | null>(null);
  const [li1Error, setLi1Error] = useState<{ outputId: string; error: unknown } | null>(null);
  const [copyFailure, setCopyFailure] = useState<{ target: CopyTarget; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveWarnings, setSaveWarnings] = useState<string[] | null>(null);
  const { params, searchKey, commit } = useListSearch();
  const [now, setNow] = useState(() => Date.now());
  const [shareEntry, setShareEntry] = useState<ShareEntry | null>(null);
  const publicUrlDialog = useDisclosure();
  const localesDialog = useDisclosure();
  const [savedLanguageSettings, setSavedLanguageSettings] = useState<{ primaryLocale: string; locales: string[] } | null>(null);
  const isDesktopStudio = useMediaQuery("(min-width: 1080px)");
  const entryFormId = useId();
  const settingsFormId = useId();
  const localizationContentRef = useRef<HTMLTextAreaElement>(null);
  const localeTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const updateTypeInputRef = useRef<HTMLInputElement>(null);
  const filterQueryRef = useRef<HTMLInputElement>(null);
  const saveWarningsRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const { works, context, selectedWork, invalid } = selection;
  const effectiveLanguageSettings = savedLanguageSettings && savedLanguageSettings.locales.length > 0
    ? savedLanguageSettings
    : selectedWork?.languageSettings && selectedWork.languageSettings.locales.length > 0
      ? selectedWork.languageSettings
      : { primaryLocale: DEFAULT_LANGUAGE_SETTINGS.primaryLocale, locales: [...DEFAULT_LANGUAGE_SETTINGS.locales] };
  const selectedOutput = outputs.find((output) => output.work.id === selectedWork?.id) ?? null;
  const canCreate = selectedWork?.permissions.includes("logset.create") ?? false;
  useQuickCreate(canCreate, () => openEntry());
  const canUpdate = selectedWork?.permissions.includes("logset.update") ?? false;
  const canDelete = selectedWork?.permissions.includes("logset.delete") ?? false;
  const canConfigure = selectedOutput ? canUpdate : canCreate;
  const selectedDetail = detail?.output.id === selectedOutput?.id ? detail : null;
  const isDetailLoading = Boolean(selectedOutput && !selectedDetail && !detailError) || detailLoading;
  const history = useDraftHistory<EntryDraft>({
    version: "", localizationDrafts: {}, updateType: "", platforms: [], channel: "", publishMode: "now", publishedAt: "",
  }, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    onRestore(previous, restored) {
      setSaveWarnings(null);
      setLocalizationError(null);
      setFormError(null);
      const changed = entrySettings.locales.find(locale =>
        previous.localizationDrafts[locale] !== restored.localizationDrafts[locale]);
      if (changed) setActiveLocale(changed);
    },
  });
  const { version, localizationDrafts, updateType, platforms, channel, publishMode, publishedAt } = history.present;

  function updateEntry(patch: Partial<EntryDraft>, coalesceKey?: string) {
    history.set(current => ({ ...current, ...patch }), { coalesceKey });
  }

  const activeDraft = localizationDrafts[activeLocale] ?? { title: "", content: "" };

  const [pageOffset, setPageOffset] = useState(0);

  useEffect(() => setPageOffset(0), [params]);

  const outputSettings = selectedDetail?.output.settings ?? null;
  const showChannel = developerMode && Boolean(outputSettings?.optionalFields.includes("channel"));
  const showPlatform = Boolean(outputSettings?.optionalFields.includes("platforms"));
  const rawState = params.get("state");
  const hidden = params.getAll("hide");
  const filter: EntryFilter = {
    query: params.get("q") ?? "",
    state: rawState === "draft" || rawState === "published" || rawState === "scheduled" ? rawState : "",
    channel: showChannel ? CHANGELOG_CHANNELS.find(item => item.value === params.get("channel"))?.value ?? "" : "",
    platform: showPlatform ? CHANGELOG_PLATFORMS.find(item => item.value === params.get("platform"))?.value ?? "" : "",
    untranslated: effectiveLanguageSettings.locales.length > 1 && params.get("untranslated") === "1",
    hiddenUpdateTypes: hidden.filter(value => selectedDetail?.output.settings.updateTypes.includes(value)),
  };

  function changeFilter(patch: Partial<EntryFilter>, replace = false) {
    const next = new URLSearchParams(params);
    function set(key: string, value: string | undefined) {
      if (value === undefined) return;
      if (value) next.set(key, value);
      else next.delete(key);
    }
    set("q", patch.query);
    set("state", patch.state);
    set("channel", patch.channel);
    set("platform", patch.platform);
    if (patch.untranslated !== undefined) set("untranslated", patch.untranslated ? "1" : "");
    if (patch.hiddenUpdateTypes) {
      next.delete("hide");
      for (const value of patch.hiddenUpdateTypes) next.append("hide", value);
    }
    commit(next, replace);
  }

  const pendingQueryFocus = useRef(false);
  function resetFilter(patch: Partial<EntryFilter>) {
    pendingQueryFocus.current = true;
    changeFilter(patch);
  }
  useLayoutEffect(() => {
    if (!pendingQueryFocus.current) return;
    pendingQueryFocus.current = false;
    focusQuery();
  }, [searchKey]);

  function focusQuery() {
    const input = filterQueryRef.current;
    const panel = input?.closest("details");
    if (panel) panel.open = true;
    input?.focus();
  }

  const entryBaseline = useRef("");
  const settingsBaseline = useRef("");
  const entryDraft = JSON.stringify(history.present);
  const unchanged = editing !== null && editing !== "new" && entryDraft === entryBaseline.current
    && entrySettings.locales.join() === entryOutput?.settings.locales.join();
  const settingsDraft = JSON.stringify([settingsUpdateTypes, settingsHiddenPublicUpdateTypes, settingsOptionalFields]);
  const confirmLeave = useUnsavedChanges(Boolean((editing && entryDraft !== entryBaseline.current) || (settingsOpen && (settingsDraft !== settingsBaseline.current || updateTypeInput)) || busy));
  useEffect(() => { setOutputs(dashboard.outputs); }, [dashboard.outputs]);

  useEffect(() => {
    if (!selectedOutput) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    if (detailReloadKey === 0 && pageOffset === 0 && dashboard.detail?.output.id === selectedOutput.id) {
      setDetail(dashboard.detail); setDetailError(null); setDetailLoading(false); return;
    }
    let active = true;
    setDetailLoading(true);
    setDetailError(null);
    void api<OutputDetail>(`/outputs/${selectedOutput.id}?offset=${pageOffset}`)
      .then((nextDetail) => { if (active) setDetail(nextDetail); })
      .catch((caught: unknown) => { if (active) { setDetail(null); setDetailError(caught); } })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedOutput?.id, detailReloadKey, pageOffset, dashboard.detail]);

  useEffect(() => {
    if (localizationError?.locale !== activeLocale) return;
    localizationContentRef.current?.focus();
  }, [activeLocale, localizationError]);

  useEffect(() => { if (saveWarnings !== null) setSaveWarnings(null); }, [entryDraft, editing]);
  useEffect(() => { if (saveWarnings) saveWarningsRef.current?.scrollIntoView({ block: "nearest" }); }, [saveWarnings]);

  const publicationTimes = selectedDetail?.entries.filter(entry => entry.status === "published").map(entry => entry.publishedAt) ?? [];
  if (editing && publishMode === "scheduled") publicationTimes.push(publishedTimestamp(publishedAt));
  if (editing && editing !== "new" && editing.status === "published") publicationTimes.push(editing.publishedAt);
  const nextScheduledAt = Math.min(...publicationTimes.filter(timestamp => timestamp > now));
  useEffect(() => {
    if (!Number.isFinite(nextScheduledAt)) return;
    const current = Date.now();
    const delay = Math.max(0, Math.min(nextScheduledAt - current, 60_000 - current % 60_000));
    const timer = window.setTimeout(() => setNow(Date.now()), delay + 50);
    return () => window.clearTimeout(timer);
  }, [nextScheduledAt, now]);

  async function selectWork(workId: string) {
    const work = works.find((item) => item.id === workId);
    if (!work) throw new Error("作品が見つかりません。");
    await selectWorkspace({ circleId: work.circle.id, workId });
  }

  function openEntry(entry?: ChangelogEntry, output = selectedOutput) {
    if (!selectedWork) return;
    const settings = output ? settingsCopy(output.settings) : defaultSettingsForWork(effectiveLanguageSettings);
    const drafts: LocalizationDrafts = {};
    for (const localization of entry?.localizations ?? []) {
      drafts[localization.locale] = {
        title: localization.title ?? "",
        content: localization.content,
      };
    }
    if (!drafts[settings.primaryLocale]) drafts[settings.primaryLocale] = { title: "", content: "" };
    const currentNow = Date.now();
    const initialMode: EntryPublishMode = !entry
      ? "now"
      : entry.status === "draft"
        ? "draft"
        : entry.publishedAt > currentNow
          ? "scheduled"
          : "now";
    const publication = entry ? datetimeInput(entry.publishedAt) : currentDatetimeInTokyo();

    setNow(currentNow);
    setEditing(entry ?? "new");
    setEntryOutput(output ?? null);
    setEntrySettings(settings);
    setActiveLocale(settings.primaryLocale || DEFAULT_LANGUAGE_SETTINGS.primaryLocale);
    setEditorView("split");
    const initial: EntryDraft = {
      version: entry?.version ?? "",
      localizationDrafts: drafts,
      updateType: entry?.updateType ?? "",
      platforms: entry?.platforms ?? [],
      channel: entry?.channel ?? "",
      publishMode: initialMode,
      publishedAt: publication,
    };
    history.reset(initial);
    entryBaseline.current = JSON.stringify(initial);
    setSaveWarnings(null);
    setFormError(null);
    setLocalizationError(null);
  }

  function updateLocalization(field: keyof LocalizationDraft, value: string) {
    updateEntry({
      localizationDrafts: {
        ...localizationDrafts,
        [activeLocale]: { ...activeDraft, [field]: value },
      },
    }, `${field}:${activeLocale}`);
    if (localizationError?.locale === activeLocale) setLocalizationError(null);
  }

  function handleLocaleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const locales = entrySettings.locales;
    if (locales.length <= 1) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % locales.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + locales.length) % locales.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = locales.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextLocale = locales[nextIndex];
    if (!nextLocale) return;
    setActiveLocale(nextLocale);
    localeTabRefs.current[nextLocale]?.focus();
  }

  function togglePlatform(platform: ChangelogPlatform) {
    updateEntry({ platforms: toggleValue(platforms, platform) });
  }

  const fallbackPublishedAt = editing && editing !== "new" && editing.status === "published" && editing.publishedAt <= now
    ? editing.publishedAt
    : now;

  const preparedEntry = prepareEntry(entrySettings, {
    ...history.present,
    publishedAt: publishedTimestamp(publishedAt),
    fallbackPublishedAt,
  });
  const saveLabel = entrySaveLabel(editing, publishMode, preparedEntry.payload.publishedAt, now);

  function entryWarnings(): string[] {
    if (!editing) return [];
    const warnings: string[] = [];
    const current = Date.now();
    const wasPublished = editing !== "new" && editing.status === "published" && editing.publishedAt <= current;
    const willBeHidden = publishMode === "draft" || (publishMode === "scheduled" && publishedTimestamp(publishedAt) > current);
    if (wasPublished && willBeHidden) {
      warnings.push(RESCHEDULE_WARNING);
    }
    const nextVersion = version.trim();
    const nextChannel = entrySettings.optionalFields.includes("channel") && channel ? channel : null;
    const duplicate = selectedDetail?.entries.find((entry) => (editing === "new" || entry.id !== editing.id) && entry.version.trim() === nextVersion
      && (entry.channel === nextChannel || entry.channel === null || nextChannel === null));
    if (duplicate) {
      const existingChannel = duplicate.channel ? optionLabel(CHANGELOG_CHANNELS, duplicate.channel) : "チャンネルの指定なし";
      warnings.push(`バージョン「${nextVersion}」の重複（${existingChannel}）${selectedDetail?.hasMore || pageOffset > 0 ? "・取得済み範囲" : ""}`);
      if (duplicate.channel !== nextChannel) warnings.push("チャンネル指定なしは全チャンネル向けのため、公開 JSON に両方が並びます。");
    }
    return warnings;
  }

  function reloadEntriesAfterSave() {
    setDetailLoading(true);
    setDetailReloadKey((current) => current + 1);
  }

  function addOptimisticId(id: string) {
    setOptimisticIds(current => [...current, id]);
  }

  function removeOptimisticId(id: string) {
    setOptimisticIds(current => current.filter(value => value !== id));
  }

  async function persistSettings(workId: string, settings: Pick<ChangelogSettings, "updateTypes" | "hiddenPublicUpdateTypes" | "optionalFields">) {
    const { updateTypes, hiddenPublicUpdateTypes, optionalFields } = settings;
    const saved = await api<ManagedOutput>(`/works/${workId}/settings`, {
      method: "PUT", ...jsonBody({ updateTypes, hiddenPublicUpdateTypes, optionalFields }),
    });
    if (mounted.current) setOutputs(current => current.some(item => item.id === saved.id)
      ? current.map(item => item.id === saved.id ? saved : item) : [saved, ...current]);
    return saved;
  }

  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitEntry(false);
  }

  async function submitEntry(confirmed: boolean) {
    if (busy || unchanged || !editing || !selectedWork) return;
    setFormError(null);
    setLocalizationError(null);
    const problem = preparedEntry.problems[0];
    if (problem) {
      if (problem.locale) {
        setActiveLocale(problem.locale);
        if (editorView === "preview") setEditorView("edit");
        setLocalizationError({ locale: problem.locale, message: problem.message });
      } else setFormError(new Error(problem.message));
      return;
    }
    if (!confirmed) {
      const warnings = entryWarnings();
      if (warnings.length > 0) {
        setSaveWarnings(warnings);
        return;
      }
    }
    setBusy(true);
    const payload = preparedEntry.payload;
    const previousDetail = detail;

    let optimistic = false;
    const creating = editing === "new";
    const id = creating ? `optimistic-${Date.now()}` : editing.id;
    try {
      const output = entryOutput ?? await persistSettings(selectedWork.id, entrySettings);
      if (!mounted.current) return;
      if (!entryOutput) setEntryOutput(output);

      function applyEntry(entry: ChangelogEntry, pending: boolean) {
        if (pageOffset !== 0) return;
        const nextOutput = creating && !pending ? { ...output, updatedAt: entry.updatedAt } : output;
        setDetail(current => {
          const matched = current?.output.id === output.id;
          if (!matched && !creating) return current;
          const entries = matched ? current.entries : [];
          const next = creating && (pending || !matched)
            ? [entry, ...entries]
            : entries.map(item => item.id === id ? entry : item);
          return {
            output: !creating && current ? current.output : nextOutput,
            entries: sortEntriesForManagement(next),
            hasMore: !matched && pending ? false : current?.hasMore ?? false,
          };
        });
      }

      optimistic = true;
      addOptimisticId(id);
      applyEntry({
        id, createdAt: creating ? Date.now() : editing.createdAt, updatedAt: Date.now(),
        ...normalizedEntry(payload),
        missingLocales: missingLocales(entrySettings.locales, payload.localizations),
      }, true);
      const saved = await api<ChangelogEntry>(creating ? `/outputs/${output.id}/entries` : `/entries/${id}`, {
        method: creating ? "POST" : "PUT", ...jsonBody(payload),
      });
      if (!mounted.current) return;
      if (creating) setOutputs(outputs => outputs.map(item =>
        item.id === output.id ? { ...output, updatedAt: saved.updatedAt } : item));
      if (pageOffset === 0) applyEntry(saved, false);
      else reloadEntriesAfterSave();
      showToast(payload.status === "draft" ? "下書きを保存しました。" : creating ? "更新履歴を追加しました。" : "更新履歴を更新しました。");
      setEditing(null);
    } catch (caught) {
      if (optimistic) setDetail(previousDetail);
      setFormError(caught);
    } finally {
      removeOptimisticId(id);
      setBusy(false);
    }
  }

  function openSettings() {
    const settings = selectedOutput
      ? settingsCopy(selectedOutput.settings)
      : defaultSettingsForWork(effectiveLanguageSettings);
    settingsBaseline.current = JSON.stringify([settings.updateTypes, settings.hiddenPublicUpdateTypes, settings.optionalFields]);
    setSettingsUpdateTypes(settings.updateTypes);
    setSettingsHiddenPublicUpdateTypes(settings.hiddenPublicUpdateTypes);
    setSettingsOptionalFields(settings.optionalFields);
    setUpdateTypeInput("");
    setUpdateTypeInputError(null);
    setSettingsError(null);
    setLi1Error(null);
    setCopyFailure(null);
    setSettingsOpen(true);
  }

  function addUpdateType() {
    const value = updateTypeInput.trim();
    const error = !value ? "追加する更新種別を入力してください。"
      : value.length > 60 ? "更新種別は60文字以内で入力してください。"
      : settingsUpdateTypes.includes(value) ? "この更新種別はすでに追加されています。"
      : null;
    if (error) return setUpdateTypeInputError(error);
    setSettingsUpdateTypes((current) => [...current, value]);
    setUpdateTypeInput("");
    setUpdateTypeInputError(null);
  }

  function addSuggestedUpdateType(value: ChangelogUpdateType) {
    setSettingsUpdateTypes((current) => current.includes(value) ? current : [...current, value]);
  }

  function toggleHiddenPublicUpdateType(value: ChangelogUpdateType) {
    setSettingsHiddenPublicUpdateTypes(current => {
      const hidden = new Set(toggleValue(current, value));
      return settingsUpdateTypes.filter(item => hidden.has(item));
    });
  }

  function removeUpdateType(value: ChangelogUpdateType) {
    setSettingsUpdateTypes((current) => current.filter((item) => item !== value));
    setSettingsHiddenPublicUpdateTypes((current) => current.filter((item) => item !== value));
  }

  function toggleOptionalField(field: ChangelogOptionalField) {
    setSettingsOptionalFields(current => toggleValue(current, field));
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !selectedWork) return;
    setBusy(true);
    setSettingsError(null);
    try {
      const saved = await persistSettings(selectedWork.id, {
        updateTypes: settingsUpdateTypes,
        hiddenPublicUpdateTypes: settingsHiddenPublicUpdateTypes,
        optionalFields: settingsOptionalFields,
      });
      if (!mounted.current) return;
      setDetail((current) => current?.output.id === saved.id ? { ...current, output: saved } : current);
      const removed = selectedOutput?.settings.updateTypes.filter(value => !saved.settings.updateTypes.includes(value)) ?? [];
      const remaining = hidden.filter(value => !removed.includes(value));
      const cleanup: Partial<EntryFilter> = {};
      if (remaining.length !== hidden.length) cleanup.hiddenUpdateTypes = remaining;
      if (params.has("channel") && !saved.settings.optionalFields.includes("channel")) cleanup.channel = "";
      if (params.has("platform") && !saved.settings.optionalFields.includes("platforms")) cleanup.platform = "";
      if (Object.keys(cleanup).length) changeFilter(cleanup);
      setSettingsOpen(false);
      setCopyFailure(null);
      showToast("項目設定を保存しました。");
    } catch (caught) {
      setSettingsError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function removeEntry() {
    if (!deletingEntry) return;
    const target = deletingEntry;
    const previousDetail = detail;
    setBusy(true);
    addOptimisticId(target.id);
    if (pageOffset === 0) {
      setDetail((current) => current
        ? { ...current, entries: current.entries.filter((entry) => entry.id !== target.id) }
        : current);
    }
    try {
      await api(`/entries/${target.id}`, { method: "DELETE" });
      if (!mounted.current) return;
      removeOptimisticId(target.id);
      if (pageOffset > 0) reloadEntriesAfterSave();
      setDeletingEntry(null);
      showToast("更新履歴を削除しました。");
    } catch (caught) {
      removeOptimisticId(target.id);
      setDetail(previousDetail);
      throw caught;
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string, target: CopyTarget) {
    if (await copyText(value)) {
      setCopyFailure(null);
      showToast(`${COPY_TARGETS[target].label}${target === "link" ? "" : " "}をコピーしました。`, "info");
    } else {
      setCopyFailure({ target, value });
    }
  }

  function copyFailureNotice() {
    if (!copyFailure) return null;
    const target = COPY_TARGETS[copyFailure.target];
    return <Notice announce tone="danger" actions={<Button variant="ghost" size="sm" onClick={() => setCopyFailure(null)}>閉じる</Button>}>
      <span className="copy-fallback">
        <span>{target.label}{copyFailure.target === "link" ? "" : " "}をコピーできませんでした。</span>
        <span>下の URL を選択して手動でコピーしてください。</span>
        <input className="input mono" readOnly value={copyFailure.value} aria-label={target.label} onFocus={(event) => event.currentTarget.select()} />
      </span>
    </Notice>;
  }

  async function issueLi1Link(output: ManagedOutput) {
    setIssuingLi1OutputId(output.id);
    setLi1Error(null);
    try {
      const issued = await api<ManagedOutput>(`/outputs/${output.id}/li1-link`, { method: "POST" });
      if (!mounted.current) return;
      setOutputs((current) => current.map((item) => item.id === issued.id ? issued : item));
      setDetail((current) => current?.output.id === issued.id ? { ...current, output: issued } : current);
      showToast("固定リンクを発行しました。");
    } catch (caught) {
      setLi1Error({ outputId: output.id, error: caught });
    } finally {
      setIssuingLi1OutputId(null);
    }
  }

  const permissionManageHref = selectedWork
    ? `/app/circles/${selectedWork.circle.id}/permissions${contextSearch({ circleId: selectedWork.circle.id, workId: selectedWork.id }, "account")}`
    : undefined;
  const closeSettings = () => { if (!busy) confirmLeave(() => { setSettingsOpen(false); setCopyFailure(null); }); };

  function urlActions(url: string, target: CopyTarget) {
    const { open, copy: label } = COPY_TARGETS[target];
    return <>
      <code title={url}>{displayPublicUrl(url)}</code>
      <IconButton label={label} onClick={() => void copy(url, target)}><Copy size={16} aria-hidden="true" /></IconButton>
      <a className="icon-btn" href={url} target="_blank" rel="noreferrer" aria-label={open} title={open}><ArrowUpRight size={16} aria-hidden="true" /></a>
    </>;
  }

  function li1Setting(output: ManagedOutput) {
    if (output.li1Url) return urlActions(output.li1Url, "link");
    if (!canCreate) return <span className="muted">—</span>;
    return <Button variant="secondary" size="sm" busy={issuingLi1OutputId === output.id} aria-label="固定リンクを発行" title="固定リンクを発行" onClick={() => void issueLi1Link(output)}>発行</Button>;
  }

  function li1ErrorNotice(output: ManagedOutput) {
    if (li1Error?.outputId !== output.id) return null;
    return <ErrorNotice error={li1Error.error} action={<>
      <Button variant="secondary" size="sm" onClick={() => void issueLi1Link(output)} disabled={issuingLi1OutputId === output.id}>再試行</Button>
      <Button variant="ghost" size="sm" onClick={() => setLi1Error(null)}>閉じる</Button>
    </>} />;
  }

  const matchingEntries = selectedDetail?.entries.filter(entry => matchesFilter(entry, filter, now)) ?? [];
  const untranslated = matchingEntries.filter(entry => entry.missingLocales.length > 0);
  const visibleEntries = filter.untranslated ? untranslated : matchingEntries;
  const shortcuts = useListKeyboardShortcuts({
    items: visibleEntries,
    disabled: invalid || !selectedWork || isDetailLoading || busy || shareEntry !== null,
    onFocusSearch: selectedDetail?.entries.length ? focusQuery : undefined,
    onCreate: canCreate ? () => confirmLeave(() => openEntry()) : undefined,
    onOpen: canUpdate ? index => {
      const entry = visibleEntries[index];
      if (entry && !optimisticIds.includes(entry.id)) confirmLeave(() => openEntry(entry));
    } : undefined,
  });

  if (invalid || !selectedWork) {
    return <>
      <PageHeading title="作品を選択" />
      {invalid && <Notice announce tone="danger">指定された作品を利用できません。</Notice>}
      {contextError && <Notice announce tone="danger">{contextError}</Notice>}
      {works.length > 0 ? <WorkList works={context?.circleId && !invalid ? works.filter((work) => work.circle.id === context.circleId) : works} onSelect={selectWork} />
        : <EmptyState title="作品はありません" icon={<ClockCounterClockwise size={24} />} actions={<Link className={buttonClass({ variant: "primary", size: "sm" })} to={context?.circleId ? `/app?circle=${encodeURIComponent(context.circleId)}&from=account` : EXPLICIT_OVERVIEW_PATH}>アカウントで作品を作成</Link>} />}
    </>;
  }

  const entryCount = selectedDetail?.entries.length ?? 0;
  const hasMore = selectedDetail?.hasMore ?? false;
  const isTrueEmpty = !isDetailLoading && detailError === null && entryCount === 0 && pageOffset === 0;
  const missingAction = missingActionSummary("更新履歴", canCreate, canUpdate, canDelete);
  const languageSummary = effectiveLanguageSettings.locales
    .map((locale) => `${languageName(locale)}${locale === effectiveLanguageSettings.primaryLocale ? "（基準）" : ""}`)
    .join("・");

  const pagination = (pageOffset > 0 || hasMore) && <nav className="pagination" aria-label="更新履歴のページ">
    <Button variant="ghost" size="sm" disabled={pageOffset === 0 || isDetailLoading} onClick={() => setPageOffset((value) => Math.max(0, value - 100))}>前の100件</Button>
    <span className="num">{pageOffset / 100 + 1}ページ</span>
    <Button variant="ghost" size="sm" disabled={!hasMore || isDetailLoading} onClick={() => setPageOffset((value) => value + 100)}>次の100件</Button>
  </nav>;

  const jsonRow = selectedOutput && (
    <div className="public-json-row public-json-row--json">
      <BracketsCurly size={16} aria-hidden="true" />
      <span className="public-json-label">JSON</span>
      {urlActions(selectedOutput.jsonUrl, "json")}
    </div>
  );
  const secondaryLinks = selectedOutput && <>
    <div className="public-json-row public-json-row--link">
      <ServiceGlyph icon="link" size={16} />
      <span className="public-json-label">固定リンク</span>
      {li1Setting(selectedOutput)}
    </div>
    {developerMode ? jsonRow : (
      <details className="public-dev-details">
        <summary>
          <span>JSON URL</span>
          <CaretDown size={14} className="disclosure-caret" aria-hidden="true" />
        </summary>
        {jsonRow}
      </details>
    )}
  </>;
  const publicLinks = selectedOutput && (
    <div className="panel panel--clip public-url-panel">
      <div className="public-json-row public-json-row--primary">
        <Globe size={16} aria-hidden="true" />
        <span className="public-json-label">公開ページ</span>
        {urlActions(selectedOutput.publicUrl, "page")}
        <Link className="more-link public-guide-link" to={GUIDE_PATH}>
          <BookOpen size={15} aria-hidden="true" />
          使い方
        </Link>
      </div>

      <details className="public-secondary-details">
        <summary>
          <span>共有リンク</span>
          <CaretDown size={14} className="disclosure-caret" aria-hidden="true" />
        </summary>
        <div className="public-secondary-rows">{secondaryLinks}</div>
      </details>

      <div className="public-desktop-rows">{secondaryLinks}</div>
    </div>
  );

  const deletingLocalization = deletingEntry && selectedDetail ? localizationFor(deletingEntry, selectedDetail.output.settings.primaryLocale) : null;
  const primaryDraft = localizationDrafts[entrySettings.primaryLocale] ?? { title: "", content: "" };
  const showChannelField = entrySettings.optionalFields.includes("channel") && (developerMode || Boolean(channel));
  const hasSecondaryClassification = showChannelField || entrySettings.optionalFields.includes("platforms");
  const showSuggestions = SUGGESTED_UPDATE_TYPES.some((value) => !settingsUpdateTypes.includes(value)) && settingsUpdateTypes.every((value) => SUGGESTED_UPDATE_TYPES.includes(value));
  const mainOptionalFields = CHANGELOG_OPTIONAL_FIELDS.filter((field) => field.value !== "channel" || developerMode);
  const channelOption = CHANGELOG_OPTIONAL_FIELDS.find((field) => field.value === "channel");

  const editorTitle = editing === "new" ? "更新履歴を追加" : "更新履歴を編集";
  const closeEntryEditor = () => { if (!busy) confirmLeave(() => setEditing(null)); };
  const entryEditorFooter = saveWarnings
    ? <><Button variant="secondary" disabled={busy} onClick={() => setSaveWarnings(null)}>戻る</Button><Button busy={busy} onClick={() => void submitEntry(true)}>{saveLabel}</Button></>
    : <><Button variant="secondary" disabled={busy} onClick={closeEntryEditor}>キャンセル</Button><Button type="submit" form={entryFormId} busy={busy} disabled={unchanged}>{saveLabel}</Button></>;
  const entryEditorForm = (
      <form id={entryFormId} onKeyDown={busy ? undefined : history.onKeyDown} aria-busy={busy || undefined} onSubmit={(event) => void saveEntry(event)}>
        <fieldset className="entry-editor" disabled={busy}>
          {formError !== null && <ErrorNotice error={formError} />}

          <div className="entry-meta-bar">
            <div className="entry-meta-bar__field entry-meta-bar__field--version">
              <label className="entry-field__label" htmlFor="entry-version">バージョン</label>
              <input
                id="entry-version"
                className="input"
                name="version"
                required
                maxLength={100}
                value={version}
                onChange={(event) => updateEntry({ version: event.target.value }, "version")}
                onInvalid={markInvalid}
                onInput={clearInvalid}
                placeholder="例: 1.2.0"
              />
            </div>

            <div className="entry-meta-bar__field entry-meta-bar__field--status">
              <Segments
                label="公開設定"
                value={publishMode}
                options={PUBLISH_MODES.map((option) => ({ id: option.value, label: option.label }))}
                onChange={(nextValue) => {
                  const mode = nextValue as EntryPublishMode;
                  updateEntry({
                    publishMode: mode,
                    publishedAt: mode === "scheduled" && publishedTimestamp(publishedAt) <= Date.now()
                      ? datetimeInput(Date.now() + 60 * 60_000)
                      : publishedAt,
                  });
                }}
                disabled={busy}
              />
            </div>

            {entrySettings.updateTypes.length > 0 && (
              <div className="entry-meta-bar__field entry-meta-bar__field--type">
                <label className="entry-field__label" htmlFor="entry-update-type">更新種別</label>
                <Select id="entry-update-type" value={updateType} onChange={(event) => updateEntry({ updateType: event.target.value })}>
                  <option value="">なし</option>
                  {entrySettings.updateTypes.map((value) => <option key={value} value={value}>{value}</option>)}
                </Select>
              </div>
            )}
          </div>

          {publishMode === "scheduled" && (
            <div className="entry-schedule-row">
              <label className="entry-field__label" htmlFor="entry-published-at">公開日時</label>
              <span className="inline-control">
                <input
                  id="entry-published-at"
                  className="input input--short"
                  name="publishedAt"
                  type="datetime-local"
                  required
                  step={60}
                  value={publishedAt}
                  onChange={(event) => updateEntry({ publishedAt: event.target.value })}
                  onInvalid={markInvalid}
                  onInput={clearInvalid}
                  aria-describedby="entry-published-at-zone"
                />
                <span id="entry-published-at-zone" className="field__hint">日本時間</span>
              </span>
            </div>
          )}

          {editing && editing !== "new" && editing.status === "published" && editing.publishedAt <= now && (publishMode === "draft" || (publishMode === "scheduled" && publishedTimestamp(publishedAt) > now)) && (
            <span className="field__warning" role="status">
              <WarningCircle size={16} weight="fill" aria-hidden="true" />
              {RESCHEDULE_WARNING}
            </span>
          )}

          <div className="entry-toolbar">
            <div className="entry-toolbar__locales">
              {entrySettings.locales.length > 1 && (
                <div className="locale-pills" role="tablist" aria-label="更新内容の言語">
                  {entrySettings.locales.map((locale, index) => {
                    const status = localizationStatus(locale, entrySettings.primaryLocale, localizationDrafts[locale]);
                    const isPrimary = locale === entrySettings.primaryLocale;
                    const isSelected = activeLocale === locale;
                    const dotClass = status.tone === "complete"
                      ? "locale-dot--filled"
                      : status.tone === "attention"
                        ? "locale-dot--attention"
                        : "locale-dot--empty";
                    const fullLabel = `${languageName(locale)}${isPrimary ? "（基準）" : ""}・${status.label}`;
                    const accessibleLabel = `${locale}${isPrimary ? " 基準" : ""}（${languageName(locale)}・${status.label}）`;
                    return (
                      <button
                        key={locale}
                        ref={(node) => { localeTabRefs.current[locale] = node; }}
                        id={`language-panel-${locale}-tab`}
                        type="button"
                        role="tab"
                        tabIndex={isSelected ? 0 : -1}
                        aria-selected={isSelected}
                        aria-controls={isSelected ? `language-panel-${locale}` : undefined}
                        aria-label={accessibleLabel}
                        title={fullLabel}
                        className={`locale-pill${isSelected ? " is-selected" : ""}${status.tone === "complete" ? " is-filled" : ""}`}
                        onClick={() => setActiveLocale(locale)}
                        onKeyDown={(event) => handleLocaleTabKeyDown(event, index)}
                      >
                        <span className={`locale-dot ${dotClass}`} aria-hidden="true" />
                        <span className="locale-pill__code">{locale}</span>
                        {isPrimary && <span className="locale-pill__primary">基準</span>}
                      </button>
                    );
                  })}
                </div>
              )}
              {canConfigure && (
                <Button variant="ghost" size="sm" {...WorkLocalesModal.intent} onClick={localesDialog.show}>
                  <Globe size={14} aria-hidden="true" />
                  {entrySettings.locales.length > 1 ? "対応言語" : "対応言語を追加"}
                </Button>
              )}
            </div>

            <div className="entry-toolbar__view">
              <DraftHistoryButtons history={history} disabled={busy} />
              <div className="entry-view-desktop">
                <Segments
                  label="表示モード"
                  value={editorView}
                  options={EDITOR_VIEW_MODES_DESKTOP}
                  onChange={(nextValue) => setEditorView(nextValue as EditorViewMode)}
                />
              </div>
              <div className="entry-view-compact">
                <Segments
                  label="表示モード"
                  value={editorView === "preview" ? "preview" : "edit"}
                  options={EDITOR_VIEW_MODES_COMPACT}
                  onChange={(nextValue) => setEditorView(nextValue as EditorViewMode)}
                />
              </div>
            </div>
          </div>

          <div className={`entry-workbench entry-workbench--${editorView}`}>
            <section className="locale-editor entry-workbench__edit" aria-label="言語別の内容">
              {activeLocale && (
                <div
                  id={`language-panel-${activeLocale}`}
                  role={entrySettings.locales.length > 1 ? "tabpanel" : undefined}
                  aria-labelledby={entrySettings.locales.length > 1 ? `language-panel-${activeLocale}-tab` : undefined}
                  className="locale-editor__fields"
                >
                  {activeLocale !== entrySettings.primaryLocale && (
                    <figure className="source-text">
                      <figcaption>原文（{languageName(entrySettings.primaryLocale)}）</figcaption>
                      {entrySettings.optionalFields.includes("title") && primaryDraft.title.trim() && <b className="source-text__title" lang={entrySettings.primaryLocale}>{primaryDraft.title}</b>}
                      {primaryDraft.content.trim() ? <p className="source-text__content" lang={entrySettings.primaryLocale}>{primaryDraft.content}</p> : <p className="muted">未入力</p>}
                    </figure>
                  )}
                  {entrySettings.optionalFields.includes("title") && (
                    <div className="entry-field">
                      <label className="entry-field__label" htmlFor={`entry-title-${activeLocale}`}>
                        タイトル <span className="entry-field__opt">任意</span>
                      </label>
                      <input
                        id={`entry-title-${activeLocale}`}
                        className="input"
                        name={`title-${activeLocale}`}
                        lang={activeLocale}
                        maxLength={200}
                        value={activeDraft.title}
                        onChange={(event) => updateLocalization("title", event.target.value)}
                        placeholder="例: 新ステージ追加と不具合修正"
                      />
                    </div>
                  )}
                  <div className="entry-field">
                    <label className="entry-field__label" htmlFor={`entry-content-${activeLocale}`}>
                      更新内容{activeLocale !== entrySettings.primaryLocale && <span className="entry-field__opt"> 任意</span>}
                    </label>
                    <textarea
                      id={`entry-content-${activeLocale}`}
                      ref={localizationContentRef}
                      className="textarea"
                      name={`content-${activeLocale}`}
                      lang={activeLocale}
                      required={activeLocale === entrySettings.primaryLocale}
                      maxLength={20_000}
                      rows={7}
                      value={activeDraft.content}
                      placeholder="変更した内容を入力"
                      aria-invalid={localizationError?.locale === activeLocale ? true : undefined}
                      aria-describedby={localizationError?.locale === activeLocale ? "entry-content-error" : undefined}
                      onChange={(event) => updateLocalization("content", event.target.value)}
                      onInvalid={(event) => { markInvalid(event); setLocalizationError({ locale: activeLocale, message: "基準言語の更新内容を入力してください。" }); }}
                      onInput={clearInvalid}
                    />
                  </div>
                  {localizationError?.locale === activeLocale && <span className="field__error" id="entry-content-error" role="alert">{localizationError.message}</span>}
                </div>
              )}

              {hasSecondaryClassification && (
                <div className="entry-extra-fields">
                  <hr className="rule" />
                  <div className="labeled-grid">
                    {showChannelField && <>
                      <label className="labeled-grid__label" htmlFor="entry-channel">チャンネル</label>
                      <Select id="entry-channel" value={channel} onChange={(event) => updateEntry({ channel: event.target.value ? channelValue(event.target.value) : "" })}><option value="">なし</option>{CHANGELOG_CHANNELS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>
                    </>}
                    {entrySettings.optionalFields.includes("platforms") && <>
                      <span className="labeled-grid__label labeled-grid__label--top" id="entry-platforms">対象</span>
                      <div className="chip-group" role="group" aria-labelledby="entry-platforms">{CHANGELOG_PLATFORMS.map((platform) => <ToggleChip key={platform.value} name="platforms" value={platform.value} checked={platforms.includes(platform.value)} onChange={() => togglePlatform(platform.value)}>{platform.label}</ToggleChip>)}</div>
                    </>}
                  </div>
                </div>
              )}
            </section>

            <div className="entry-workbench__preview">
              <EntryPreview
                onShare={setShareEntry}
                settings={entrySettings}
                prepared={preparedEntry}
                editing={editing}
                publishMode={publishMode}
                activeLocale={activeLocale}
                now={now}
                developerMode={developerMode}
              />
            </div>
          </div>

          {saveWarnings && (
            <div ref={saveWarningsRef}>
              <Notice announce>
                <ul className="save-confirm__list save-confirm__list--warnings">{saveWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
              </Notice>
            </div>
          )}
        </fieldset>
      </form>
  );

  return <>
    {shortcuts.helpModal}
    <PageHeading
      title="更新履歴"
      actions={
        <>
          <Link className={buttonClass({ variant: "ghost", size: "md" })} to={GUIDE_PATH}>
            <BookOpen size={16} aria-hidden="true" />
            使い方
          </Link>
          {selectedOutput && (
            <Button variant="secondary" aria-label="公開 URL" title="公開 URL" onClick={publicUrlDialog.show}>
              <Globe size={16} aria-hidden="true" />
              公開 URL
            </Button>
          )}
          {canConfigure && (
            <Button variant="secondary" aria-label="項目設定" title="項目設定" onClick={() => openSettings()}>
              <SlidersHorizontal size={16} aria-hidden="true" />
              設定
            </Button>
          )}
          {canCreate && !isTrueEmpty && (
            <Button aria-label="更新履歴を追加" title="更新履歴を追加" onClick={() => openEntry()}>
              <Plus size={16} aria-hidden="true" />
              追加
            </Button>
          )}
        </>
      }
    />

    {missingAction && (
      <PermissionNotice
        missingAction={missingAction}
        circleName={selectedWork.circle.name}
        manageHref={permissionManageHref}
      />
    )}

    <div className={`dashboard-columns chg-studio${isDesktopStudio && Boolean(editing) ? " chg-studio--open" : ""}`}><section className="dashboard-content">
      {!settingsOpen && selectedOutput && li1ErrorNotice(selectedOutput)}
      {!settingsOpen && copyFailureNotice()}
      {detailError !== null && (
        <ErrorNotice
          error={detailError}
          action={selectedOutput && <Button variant="secondary" size="sm" onClick={() => { setDetailReloadKey((current) => current + 1); }}>再読み込み</Button>}
        />
      )}

      {isDetailLoading && !selectedDetail ? (
        <div className="skel-stack" role="status" aria-busy="true">
          <span className="vh">読み込んでいます</span>
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} variant="row" />)}
        </div>
      ) : detailError !== null && !selectedDetail ? null
        : entryCount === 0 && pageOffset > 0 ? (
          <div className="panel panel--clip">
            <EmptyState title="更新履歴はありません" icon={<ClockCounterClockwise size={24} />} />
            {pagination}
          </div>
        ) : entryCount === 0 ? (
          <div className="panel panel--clip">
            <EmptyState
              title="更新履歴はまだありません"
              icon={<ClockCounterClockwise size={24} />}
              actions={canCreate ? (
                <Button aria-label="最初の更新履歴を追加" title="最初の更新履歴を追加" onClick={() => openEntry()}>
                  <Plus size={16} aria-hidden="true" />
                  追加
                </Button>
              ) : undefined}
            />
          </div>
        ) : selectedDetail && outputSettings && (
          <section className="panel panel--clip" aria-label={`${selectedWork.name}の更新履歴`} aria-busy={isDetailLoading || undefined} inert={isDetailLoading || undefined}>
            <EntryFilters
              filter={filter}
              onChange={changeFilter}
              settings={outputSettings}
              missingCount={untranslated.length}
              total={entryCount}
              shown={visibleEntries.length}
              partial={hasMore || pageOffset > 0}
              queryRef={filterQueryRef}
              searchKey={searchKey}
              showChannel={showChannel}
              showPlatform={showPlatform}
              onResetTypes={() => resetFilter({ hiddenUpdateTypes: [] })}
            />
            {visibleEntries.length === 0 ? (
              <div className="entry-filters__empty">
                <p>該当なし</p>
                <Button variant="ghost" size="sm" onClick={() => resetFilter(EMPTY_FILTER)}>絞り込みを解除</Button>
              </div>
            ) : (
              <ol ref={shortcuts.listRef} className="entry-list entry-list--timeline">
                {visibleEntries.map((entry) => {
                  const localization = localizationFor(entry, outputSettings.primaryLocale);
                  const missing = entry.missingLocales;
                  const isDraft = entry.status === "draft";
                  const scheduled = !isDraft && entry.publishedAt > now;
                  const isOptimistic = optimisticIds.includes(entry.id);
                  const dotState = isDraft ? "empty" : scheduled ? "scheduled" : "active";
                  const statusLabel = isDraft ? "下書き" : scheduled ? "公開予約" : "公開中";
                  return (
                    <li tabIndex={-1} key={entry.id} id={`entry-${entry.id}`} className={`entry-row entry-row--timeline${isOptimistic ? " is-optimistic" : ""}${editing && editing !== "new" && editing.id === entry.id ? " is-editing" : ""}`}>
                      <div className="entry-timeline__rail">
                        <StatusDot state={dotState} label={statusLabel} />
                      </div>
                      <div className="entry-timeline__main">
                        <div className="entry-row__head">
                          <div className="entry-row__identity">
                            <h2 className="entry-row__version">{entry.version}</h2>
                            <div className="tags entry-row__tags">
                              {entry.updateType && <Tag tone="accent">{entry.updateType}</Tag>}
                              {developerMode && (entry.channel ? <Tag>{optionLabel(CHANGELOG_CHANNELS, entry.channel)}</Tag> : filter.channel && <Tag tone="outline">全チャンネル向け</Tag>)}
                              {isOptimistic && <SavingIndicator />}
                            </div>
                          </div>
                          <div className="entry-row__aside">
                            {isDraft ? (
                              <span className="entry-row__draft-date" title="下書き（未公開）">
                                <span aria-hidden="true">—</span>
                                <span className="vh">未公開</span>
                              </span>
                            ) : (
                              <time className="entry-row__time num" title="日本時間" dateTime={new Date(entry.publishedAt).toISOString()}>{formatDate(entry.publishedAt)}</time>
                            )}
                            <div className="entry-row__actions">
                              <Button size="sm" variant="ghost" disabled={isOptimistic}
                                {...ShareCardDialog.intent} onClick={() => setShareEntry({ ...entry, initial: localization })}>告知画像</Button>
                              {canUpdate && <IconButton label={`${entry.version}を編集`} disabled={isOptimistic} onClick={() => openEntry(entry)}><PencilSimple size={16} aria-hidden="true" /></IconButton>}
                              {canDelete && <IconButton label={`${entry.version}を削除`} disabled={isOptimistic} onClick={() => setDeletingEntry(entry)}><Trash size={16} aria-hidden="true" /></IconButton>}
                            </div>
                          </div>
                        </div>

                        <div className="entry-row__body">
                          {localization.title && <h3 className="entry-row__title">{localization.title}</h3>}
                          <p className="entry-row__excerpt">{localization.content}</p>
                        </div>

                        {(entry.platforms.length > 0 || Boolean(filter.platform) || (outputSettings.locales.length > 1 && missing.length > 0) || scheduled) && (
                          <div className="entry-row__meta">
                            {outputSettings.locales.length > 1 && missing.length > 0 && (
                              <span className="entry-row__locales">
                                {missing.map((locale) => {
                                  const fullLabel = `${languageName(locale)}${locale === outputSettings.primaryLocale ? "（基準）" : ""}・未翻訳`;
                                  return (
                                    <span
                                      key={locale}
                                      className="locale-status-chip is-empty"
                                      title={fullLabel}
                                    >
                                      <span className="locale-dot locale-dot--empty" aria-hidden="true" />
                                      <span aria-hidden="true">{`${locale} 未翻訳`}</span>
                                      <span className="vh">{fullLabel}</span>
                                    </span>
                                  );
                                })}
                              </span>
                            )}
                            {entry.platforms.length > 0 ? <span>{entry.platforms.map((platform) => optionLabel(CHANGELOG_PLATFORMS, platform)).join("・")}</span>
                              : filter.platform && <span>全対象</span>}
                            {scheduled && (
                              <span className="entry-row__remaining" title={`公開予定まで ${remainingLabel(entry.publishedAt - now)}`}>
                                <Clock size={12} aria-hidden="true" />
                                {remainingLabel(entry.publishedAt - now)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {pagination}
          </section>
        )}
    </section>
    {isDesktopStudio && Boolean(editing) && (
      <aside className="panel panel--clip chg-studio__pane" aria-label={editorTitle}>
        <div className="chg-studio__head">
          <h2 className="chg-studio__title">{editorTitle}</h2>
          <IconButton label="エディタを閉じる" disabled={busy} onClick={closeEntryEditor}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
        <div className="chg-studio__body">
          {entryEditorForm}
        </div>
        <div className="chg-studio__foot">
          {entryEditorFooter}
        </div>
      </aside>
    )}
    </div>

    {!isDesktopStudio && (
      <Modal
        open={Boolean(editing)}
        onClose={closeEntryEditor}
        size="lg"
        className="entry-modal"
        title={editorTitle}
        footer={entryEditorFooter}
      >
        {Boolean(editing) ? entryEditorForm : null}
      </Modal>
    )}

    {shareEntry && <ShareCardDialog entry={shareEntry} work={selectedWork.name} circle={selectedWork.circle.name}
      publicUrl={selectedOutput ? selectedOutput.li1Url ?? selectedOutput.publicUrl : null}
      onClose={() => setShareEntry(null)} />}

    <InfoModal secondary title="公開 URL" open={publicUrlDialog.open && Boolean(selectedOutput)} onClose={publicUrlDialog.onClose}>
      <div className="public-url-modal-stack">
        {publicLinks}
        {selectedOutput && li1ErrorNotice(selectedOutput)}
        {copyFailureNotice()}
      </div>
    </InfoModal>

    {localesDialog.open && <WorkLocalesModal
      {...localesDialog.props}
      circleId={selectedWork.circle.id}
      circleName={selectedWork.circle.name}
      workId={selectedWork.id}
      workName={selectedWork.name}
      initialSettings={effectiveLanguageSettings}
      canUpdate={selectedWork.permissions.includes("work.update") || canConfigure}
      onSaved={(nextSettings) => {
        setSavedLanguageSettings(nextSettings);
        if (nextSettings.locales.length <= 1) changeFilter({ untranslated: false });
        const applyLocales = (settings: ChangelogSettings) => ({
          ...settings, primaryLocale: nextSettings.primaryLocale, locales: [...nextSettings.locales],
        });
        const updateOutput = (output: ManagedOutput) => output.work.id === selectedWork.id
          ? { ...output, settings: applyLocales(output.settings) } : output;
        setEntrySettings(applyLocales);
        setActiveLocale(locale => nextSettings.locales.includes(locale) ? locale : nextSettings.primaryLocale);
        setOutputs(outputs => outputs.map(updateOutput));
        setDetail(detail => detail?.output.work.id === selectedWork.id ? {
          ...detail, output: updateOutput(detail.output),
          entries: detail.entries.map(entry => ({ ...entry, missingLocales: missingLocales(nextSettings.locales, entry.localizations) })),
        } : detail);
      }}
    />}

    <Modal
      open={settingsOpen}
      onClose={closeSettings}
      title="項目設定"
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={closeSettings}>キャンセル</Button>
          <Button type="submit" form={settingsFormId} busy={busy}>保存</Button>
        </>
      }
    >
      <form id={settingsFormId} aria-busy={busy || undefined} onSubmit={(event) => void saveSettings(event)}>
        <fieldset className="settings-form" disabled={busy}>
          {settingsError !== null && <ErrorNotice error={settingsError} message={settingsErrorMessage(settingsError)} />}
          <div className="labeled-grid">
            <span className="labeled-grid__label labeled-grid__label--top" id="settings-update-types">更新種別</span>
            <div className="labeled-grid__control">
              <ul className="chip-group" aria-labelledby="settings-update-types">
                {settingsUpdateTypes.map((value) => {
                  const isHiddenPublic = settingsHiddenPublicUpdateTypes.includes(value);
                  const visibilityLabel = isHiddenPublic
                    ? `${value}：公開ページで非表示（押すと表示）`
                    : `${value}：公開ページに表示中（押すと非表示）`;
                  return (
                    <li key={value} className={`removable-chip${isHiddenPublic ? " is-hidden-public" : ""}`}>
                      <span className="removable-chip__label">{value}</span>
                      <button
                        type="button"
                        className="icon-btn removable-chip__vis"
                        aria-pressed={!isHiddenPublic}
                        aria-label={visibilityLabel}
                        title={visibilityLabel}
                        onClick={() => toggleHiddenPublicUpdateType(value)}
                      >
                        {isHiddenPublic ? <EyeSlash size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => removeUpdateType(value)}
                        aria-label={`${value}を削除`}
                        title="削除"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
                <li className="chip-input">
                  <input ref={updateTypeInputRef} name="updateTypeInput" aria-label="追加する更新種別" value={updateTypeInput} maxLength={60} aria-invalid={updateTypeInputError ? true : undefined} aria-describedby={updateTypeInputError ? "update-type-error" : undefined}
                    onChange={(event) => { setUpdateTypeInput(event.target.value); setUpdateTypeInputError(null); }}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); addUpdateType(); } }}
                    placeholder="追加" />
                  <button type="button" className="icon-btn" onClick={() => { addUpdateType(); updateTypeInputRef.current?.focus(); }} aria-label="更新種別を追加" title="追加"><Plus size={12} aria-hidden="true" /></button>
                </li>
              </ul>
              {settingsUpdateTypes.length > 0 && (
                <span className="settings-vis-legend">
                  <span className="settings-vis-legend__item"><Eye size={13} aria-hidden="true" />公開ページに表示</span>
                  <span className="settings-vis-legend__item"><EyeSlash size={13} aria-hidden="true" />公開ページで非表示</span>
                </span>
              )}
              {showSuggestions && <div className="suggestion-chips" role="group" aria-label="更新種別の候補">
                <span className="field__hint">候補</span>
                {SUGGESTED_UPDATE_TYPES.filter((value) => !settingsUpdateTypes.includes(value)).map((value) => <button key={value} type="button" className="suggestion-chip" onClick={() => addSuggestedUpdateType(value)} aria-label={`${value}を更新種別に追加`}><Plus size={12} aria-hidden="true" />{value}</button>)}
              </div>}
              {updateTypeInputError && <span className="field__error" id="update-type-error" role="alert">{updateTypeInputError}</span>}
            </div>
            <span className="labeled-grid__label labeled-grid__label--top" id="settings-optional-fields">任意項目</span>
            <div className="labeled-grid__control">
              <div className="chip-group" role="group" aria-labelledby="settings-optional-fields">
                {mainOptionalFields.map((field) => (
                  <ToggleChip key={field.value} name="optionalFields" value={field.value} checked={settingsOptionalFields.includes(field.value)} onChange={() => toggleOptionalField(field.value)}>{field.label}</ToggleChip>
                ))}
              </div>
              {!developerMode && channelOption && (
                <details className="settings-dev-details" open={settingsOptionalFields.includes("channel")}>
                  <summary>
                    <span>詳細設定（開発者向け）</span>
                    <CaretDown size={14} className="disclosure-caret" aria-hidden="true" />
                  </summary>
                  <div className="chip-group">
                    <ToggleChip name="optionalFields" value={channelOption.value} checked={settingsOptionalFields.includes(channelOption.value)} onChange={() => toggleOptionalField(channelOption.value)}>{channelOption.label}</ToggleChip>
                  </div>
                </details>
              )}
            </div>
          </div>
          <hr className="rule" />
          <dl className="labeled-grid">
            <dt className="labeled-grid__label">言語</dt>
            <dd className="language-summary">
              <span>{languageSummary}</span>
              <Button variant="ghost" size="sm" {...WorkLocalesModal.intent} onClick={localesDialog.show}>対応言語を変更</Button>
            </dd>
          </dl>
        </fieldset>
      </form>
    </Modal>

    <ConfirmDialog
      open={Boolean(deletingEntry)}
      onClose={() => setDeletingEntry(null)}
      title={`${deletingEntry?.version ?? ""}を削除しますか？`}
      confirmLabel="削除"
      danger
      impacts={deletingEntry ? [
        deletingEntry.status === "draft" ? "下書き" : formatDate(deletingEntry.publishedAt),
        ...(deletingLocalization ? [excerpt(deletingLocalization.title ? `${deletingLocalization.title} — ${deletingLocalization.content}` : deletingLocalization.content)] : []),
        "すべての言語の更新内容が削除されます。",
        "削除は取り消せません。",
      ] : []}
      onConfirm={removeEntry}
    />
  </>;
}

function EntryFilters({ filter, onChange: update, settings, missingCount, total, shown, partial, queryRef, searchKey, showChannel, showPlatform, onResetTypes }: {
  missingCount: number;
  filter: EntryFilter;
  onChange: (patch: Partial<EntryFilter>, replace?: boolean) => void;
  settings: ChangelogSettings;
  total: number;
  shown: number;
  partial: boolean;
  queryRef: RefObject<HTMLInputElement | null>;
  searchKey: string;
  showChannel: boolean;
  showPlatform: boolean;
  onResetTypes: () => void;
}) {
  return <details className="entry-filter-panel">
    <summary title="絞り込み">
      <span className="entry-filter-panel__title">
        <Funnel size={15} aria-hidden="true" />
        絞り込み
      </span>
      {settings.locales.length > 1 && (
        <MissingLocaleFilter count={missingCount} active={filter.untranslated} onChange={untranslated => update({ untranslated })} />
      )}
      <span className="entry-filter-panel__right">
        <span className="entry-filter-panel__count num" role="status">
          {shown === total ? `${total}` : `${shown} / ${total}`}{partial ? "+" : ""}
          <span className="vh">件</span>
        </span>
        <CaretDown size={15} className="disclosure-caret" aria-hidden="true" />
      </span>
    </summary>
    <div className="entry-filters" role="search" aria-label="更新履歴の絞り込み">
      <div className="inline-search entry-filters__search">
        <MagnifyingGlass size={16} aria-hidden="true" />
        <input ref={queryRef} className="input" type="search" key={searchKey} defaultValue={filter.query} onChange={(event) => update({ query: event.target.value }, true)} placeholder="バージョン・タイトル・本文" aria-label="キーワードで絞り込み" />
      </div>
      {settings.updateTypes.length > 0 && (
        <div className="entry-type-filters" role="group" aria-label="更新種別の絞り込み">
          {settings.updateTypes.map((value) => {
            const isHidden = filter.hiddenUpdateTypes.includes(value);
            const isHiddenPublic = settings.hiddenPublicUpdateTypes.includes(value);
            const toggle = () => update({
              hiddenUpdateTypes: isHidden
                ? filter.hiddenUpdateTypes.filter((item) => item !== value)
                : [...filter.hiddenUpdateTypes, value],
            });
            const stateDesc = isHidden ? "非表示（押すと表示）" : "表示中（押すと非表示）";
            const publicDesc = isHiddenPublic ? "・公開ページで非表示" : "";
            const label = `${value}：${stateDesc}${publicDesc}`;
            return (
              <button
                key={value}
                type="button"
                className={`type-filter-chip${isHidden ? "" : " is-active"}`}
                aria-pressed={!isHidden}
                aria-label={label}
                title={label}
                onClick={toggle}
              >
                <span className="type-filter-chip__dot" aria-hidden="true" />
                <span>{value}</span>
                {isHiddenPublic && <EyeSlash size={12} className="type-filter-chip__hidden-icon" aria-hidden="true" />}
              </button>
            );
          })}
          {filter.hiddenUpdateTypes.length > 0 && (
            <button
              type="button"
              className="type-filter-chip type-filter-chip__reset"
              aria-label="すべての更新種別を表示"
              title="すべての更新種別を表示"
              onClick={onResetTypes}
            >
              すべて
            </button>
          )}
        </div>
      )}
      {([
        { key: "channel", visible: showChannel, icon: GitBranch, label: "チャンネル", all: "すべてのチャンネル", options: CHANGELOG_CHANNELS },
        { key: "platform", visible: showPlatform, icon: Desktop, label: "対象プラットフォーム", all: "すべての対象", options: CHANGELOG_PLATFORMS },
        { key: "state", visible: true, icon: Funnel, label: "状態", all: "すべての状態", options: [
          { value: "published", label: "公開中" }, { value: "scheduled", label: "公開予約" }, { value: "draft", label: "下書き" },
        ] },
      ] as const).map(({ key, visible, icon: Icon, label, all, options }) => visible && (
        <InlineSelect key={key} icon={Icon} label={label} value={filter[key]}
          onChange={({ target: { value } }) => update({ [key]: key === "state" && !options.some(item => item.value === value) ? "" : value })}>
          <option value="">{all}</option>
          {options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </InlineSelect>
      ))}
    </div>
  </details>;
}

type Work = ReturnType<typeof useSession>["selection"]["works"][number];

function WorkList({ works, onSelect }: { works: Work[]; onSelect: (workId: string) => Promise<void> }) {
  const page = useWorkPage(works);
  const summaries = useWorkSummaries(page.items.map((work) => ({ circleId: work.circle.id, workId: work.id })));
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<string | null>(null);
  const byWork = new Map(summaries.works?.map((item) => [`${item.circleId}:${item.workId}`, item.services.logset]));
  async function choose(id: string) {
    setPending(id); setError(null);
    try { await onSelect(id); } catch (caught) { setError(caught); } finally { setPending(null); }
  }
  return <>
    {error !== null && <ErrorNotice error={error} />}
    {summaries.error !== null && <ErrorNotice error={summaries.error} action={<Button variant="secondary" size="sm" onClick={summaries.retry}>再試行</Button>} />}
    {summaries.works === null && summaries.error === null && <span className="vh" role="status">読み込み中</span>}
    {page.controls}
    <div className="work-grid">{page.items.map((work) => {
      const summary = byWork.get(`${work.circle.id}:${work.id}`);
      return <article key={work.id} className="panel work-card">
        <button className="work-card__select" type="button" disabled={pending !== null} aria-busy={pending === work.id || undefined} onClick={() => void choose(work.id)}><Avatar square size="md" name={work.name} src={work.iconUrl} /><span className="work-card__name"><b>{work.name}</b><small>{work.circle.name}</small></span><CaretRight size={16} aria-hidden="true" /></button>
        {summaries.works === null && summaries.error === null && <div className="summary-cell" aria-hidden="true"><span className="summary-cell__columns"><span><small>公開中</small><Skeleton variant="text" width="4em" /></span><span><small>公開予約</small><Skeleton variant="text" width="4em" /></span></span></div>}
        {summary && <SummaryCell service="logset" layout="columns" summary={summary} onRetry={summaries.retry} />}
      </article>;
    })}</div>
  </>;
}

function ToggleChip({ name, value, checked, onChange, children }: { name: string; value: string; checked: boolean; onChange: () => void; children: ReactNode }) {
  return <label className="toggle-chip"><input type="checkbox" name={name} value={value} checked={checked} onChange={onChange} /><Check size={12} aria-hidden="true" />{children}</label>;
}

export default function ChangelogsPage() {
  return <ChangelogsProvider><DashboardPage /></ChangelogsProvider>;
}
