import { WorkPages } from "../../../components/work-pages";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { contextSearch } from "@service-arito/brand";
import { Button, Checkbox, IconButton, Input, Modal, Skeleton, Switch, Tabs, Tag, UploadProgress, buttonClass, useUnsavedChanges } from "@service-arito/ui";
import { ArrowsClockwise, ArrowUpRight, CopySimple, Info, LinkSimple, MagnifyingGlass, Plus, Trash, UploadSimple, X } from "@phosphor-icons/react";
import { BANNER_NAME_MAX_LENGTH } from "@service-arito/banner-core/browser";
import { DraftMediaPreview, MEDIA_ACCEPT, MEDIA_RULES_LABEL, formatBytes, formatGuidanceText, mediaSelectionError } from "./media-preview";
import { Notice } from "./notice";
import { ReauthNotice, RetryNotice } from "./reauth";
import { api, apiWithProgress, ApiClientError, errorMessage } from "../lib/api";
import { draftFingerprint, targetContains, type BannerTarget } from "../lib/banner-context";
import { OperationScope } from "../lib/operation-scope";
import { dateTimeLocalValue, displayUrl, localeLabel, timeZoneShortLabel } from "../lib/format";
import type { Li1LinkItem, Li1LinkListResponse, ManagedBanner, ManagedBannerVariant } from "../lib/types";

export function useOperationScope(key: string) {
  const scope = useMemo(() => new OperationScope(), [key]);
  useLayoutEffect(() => () => scope.cancel(), [scope]);
  return scope;
}

export type BannerConflict = "updated" | "deleted";

export type BannerDialogTarget = ManagedBanner | "new" | { duplicateOf: ManagedBanner };

export { BANNER_NAME_MAX_LENGTH };

export function duplicateName(name: string | null): string {
  const suffix = "のコピー";
  if (!name) return "";
  const base = [...name].slice(0, BANNER_NAME_MAX_LENGTH - suffix.length).join("");
  return base + suffix;
}

export function isBannerConflict(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409 && error.code === "BANNER_CONFLICT";
}

export async function fetchLatestBanner(
  context: BannerTarget,
  bannerId: string,
  signal: AbortSignal,
): Promise<ManagedBanner | null> {
  const path = context.scope === "circle"
    ? `/circles/${encodeURIComponent(context.id)}/banners`
    : `/banners?${new URLSearchParams({ workId: context.id })}`;
  const banners = await api<ManagedBanner[]>(path, { signal });
  return banners.find((banner) => banner.id === bannerId) ?? null;
}

export function ConflictNotice({ conflict, busy, discardsInput, onReload }: {
  conflict: BannerConflict;
  busy: boolean;
  discardsInput: boolean;
  onReload: () => void;
}) {
  if (conflict === "deleted") return <Notice>このバナーは別の操作で削除されています。</Notice>;
  return (
    <Notice
      title="別の操作で更新されています"
      actions={
        <Button variant="secondary" size="sm" busy={busy} aria-describedby={discardsInput ? "banner-conflict-impact" : undefined} onClick={onReload}>
          最新の内容を読み込む
        </Button>
      }
    >
      {discardsInput && <p className="banner-impact" id="banner-conflict-impact" role="note" tabIndex={-1}><ArrowsClockwise size={16} aria-hidden="true" /><span className="banner-impact__copy">再読み込みで入力内容を破棄します。</span></p>}
    </Notice>
  );
}

type DraftVariant = {
  locale: string;
  useDefaultContent: boolean;
  destinationUrl: string;
  file: File | null;
  existing?: ManagedBannerVariant;
};

function variantsChanged(draft: readonly DraftVariant[], existing: readonly ManagedBannerVariant[]): boolean {
  if (draft.length !== existing.length) return true;
  return draft.some((variant) => {
    if (variant.file) return true;
    const previous = existing.find((item) => item.locale === variant.locale);
    if (!previous || previous.useDefaultContent !== variant.useDefaultContent) return true;
    return !variant.useDefaultContent && variant.destinationUrl !== previous.destinationUrl;
  });
}

type VariantFieldErrors = { destinationUrl?: string; media?: string };
type VariantErrors = Record<string, VariantFieldErrors>;

function hasVariantError(errors: VariantFieldErrors | undefined): boolean {
  return Boolean(errors?.destinationUrl || errors?.media);
}

const MEDIA_ERROR_CODES: ReadonlySet<string> = new Set([
  "EMPTY_MEDIA", "MEDIA_REQUIRED", "MEDIA_TOO_LARGE", "INVALID_FILE_NAME", "UNSUPPORTED_MEDIA_TYPE",
  "MEDIA_TYPE_MISMATCH", "PAYLOAD_TOO_LARGE", "CIRCLE_STORAGE_LIMIT_EXCEEDED",
]);

function variantReady(variant: DraftVariant, defaultVariant?: DraftVariant): boolean {
  const content = variant.useDefaultContent ? defaultVariant : variant;
  return Boolean(content && (content.existing || content.file) && content.destinationUrl.trim());
}

function LanguageAdd({ locales, busy, onAdd }: { locales: string[]; busy: boolean; onAdd: (locale: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  if (locales.length === 0) return null;
  return (
    <div className="language-add" ref={ref} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
      <Button variant="ghost" size="sm" disabled={busy} aria-expanded={locales.length > 1 ? open : undefined}
        onClick={() => { if (locales.length === 1) onAdd(locales[0]!); else setOpen((current) => !current); }}>
        <Plus size={16} aria-hidden="true" />言語を追加
      </Button>
      {open && (
        <div className="language-add__menu menu" role="menu" aria-label="追加する言語">
          {locales.map((locale) => (
            <button key={locale} className="menu__item" type="button" role="menuitem" onClick={() => { setOpen(false); onAdd(locale); }}>
              {localeLabel(locale)}<span className="menu__meta">{locale}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Li1LinkPicker({ context, onSelect, onClose }: {
  context: BannerTarget;
  onSelect: (shortUrl: string) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; links: readonly Li1LinkItem[] }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const [filter, setFilter] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    const params = new URLSearchParams({ circleId: context.circle.id, limit: "100" });
    api<Li1LinkListResponse>(`/li1-links?${params}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const sorted = [...result.links].sort((a, b) => {
          if (context.scope !== "work") return 0;
          const aMatch = a.workId === context.id ? 0 : 1;
          const bMatch = b.workId === context.id ? 0 : 1;
          return aMatch - bMatch;
        });
        setState({ status: "ready", links: sorted });
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setState({ status: "error", message: errorMessage(caught) });
      });
    return () => controller.abort();
  }, [context.circle.id, context.id, context.scope, attempt]);

  const trimmed = filter.trim().toLowerCase();
  const visible = state.status === "ready"
    ? state.links.filter((item) =>
        !trimmed ||
        item.memo.toLowerCase().includes(trimmed) ||
        item.shortUrl.toLowerCase().includes(trimmed) ||
        item.destinationUrl.toLowerCase().includes(trimmed),
      )
    : [];
  const createHref = `/app/links${contextSearch({
    circleId: context.circle.id,
    ...(context.scope === "work" ? { workId: context.id } : {}),
  }, "account")}`;

  return (
    <div
      className="li1-picker"
      role="region"
      aria-label="固定リンク（li1）から選ぶ"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="li1-picker__head">
        <span className="li1-picker__title">固定リンク（li1）から選ぶ</span>
        <IconButton label="固定リンク選択を閉じる" title="閉じる" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>
      {state.status === "loading" && (
        <div className="li1-picker__loading" role="status" aria-busy="true">
          <span className="vh">固定リンクを読み込んでいます</span>
          {[0, 1, 2].map((index) => (
            <div key={index} className="li1-picker__skeleton" aria-hidden="true">
              <Skeleton variant="text" width={index === 1 ? "45%" : "60%"} height={14} />
              <Skeleton variant="text" width="38%" height={12} />
            </div>
          ))}
        </div>
      )}
      {state.status === "error" && (
        <div className="li1-picker__empty">
          <Notice actions={<Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>再試行</Button>}>
            {state.message}
          </Notice>
        </div>
      )}
      {state.status === "ready" && state.links.length === 0 && (
        <div className="li1-picker__empty">
          <p>このサークルに固定リンクがまだありません。</p>
          <a className="link" href={createHref} target="_blank" rel="noreferrer">
            リンク画面で作成<ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      )}
      {state.status === "ready" && state.links.length > 0 && (
        <>
          <label className="li1-picker__search">
            <MagnifyingGlass size={16} aria-hidden="true" />
            <input
              type="search"
              placeholder="メモ・URL で検索"
              aria-label="固定リンクを検索"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          {visible.length === 0 ? (
            <p className="li1-picker__empty">一致する固定リンクがありません。</p>
          ) : (
            <ul className="li1-picker__list">
              {visible.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="li1-picker__item"
                    onClick={() => onSelect(item.shortUrl)}
                  >
                    <span className="li1-picker__item-head">
                      <span className="li1-picker__memo">{item.memo || "メモなし"}</span>
                      {item.status === "disabled" && <Tag tone="warning">停止中</Tag>}
                    </span>
                    <span className="li1-picker__meta">
                      <code>{displayUrl(item.shortUrl)}</code>
                      <span className="li1-picker__dest">→ {displayUrl(item.destinationUrl)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function BannerDialog({ target, context, circleWorks, writable, expired, retry, onClose, onSaved, onLatest, onDuplicate }: {
  target: BannerDialogTarget | null;
  context: BannerTarget | null;
  circleWorks: readonly { id: string; name: string }[];
  writable: boolean; expired: boolean; retry: () => void;
  onClose: () => void;
  onSaved: (banner: ManagedBanner, creating: boolean) => void;
  onLatest: (bannerId: string, latest: ManagedBanner | null) => void;
  onDuplicate: ((banner: ManagedBanner) => void) | null;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
  const [name, setName] = useState("");
  const [excludedWorkIds, setExcludedWorkIds] = useState<string[]>([]);
  const [priority, setPriority] = useState("100");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [variants, setVariants] = useState<DraftVariant[]>([]);
  const [activeLocale, setActiveLocale] = useState("");
  const [variantErrors, setVariantErrors] = useState<VariantErrors>({});
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number; percent: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<{ message: string; media: boolean } | null>(null);
  const [conflict, setConflict] = useState<BannerConflict | null>(null);
  const [retryAfterSignIn, setRetryAfterSignIn] = useState(false);
  const [savedCreation, setSavedCreation] = useState<{ bannerId: string; message: string } | null>(null);
  const selectNameOnFocus = useRef(false);
  const duplicateSource = target && target !== "new" && "duplicateOf" in target ? target.duplicateOf : null;
  const creating = target === "new" || duplicateSource !== null;
  const initialDraft = useRef<string | null>(null);
  const busyRef = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const dialogKey = target === null ? "closed" : target === "new" ? "new"
    : "duplicateOf" in target ? `copy:${target.duplicateOf.id}` : `edit:${target.id}`;
  const requests = useOperationScope((context ? context.scope + ":" + context.id : "none") + ":" + writable + ":" + dialogKey);
  useLayoutEffect(() => {
    busyRef.current = false;
    setBusy(false);
    setUploadProgress(null);
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
  }, [requests]);
  const dirty = Boolean(target) && savedCreation === null && initialDraft.current !== null && (
    variants.some(variant => variant.file !== null)
    || initialDraft.current !== draftFingerprint(name, priority, startsAt, endsAt, variants) + JSON.stringify(excludedWorkIds));
  const confirmClose = useUnsavedChanges(dirty || busy);
  const existingBanner = target && target !== "new" && !("duplicateOf" in target) ? target : null;
  const changes = existingBanner ? {
    excludedWorkIds: JSON.stringify(excludedWorkIds) !== JSON.stringify(existingBanner.excludedWorkIds),
    name: name.trim() !== (existingBanner.name ?? ""),
    priority: !priority.trim() || Number(priority) !== existingBanner.priority,
    startsAt: startsAt !== dateTimeLocalValue(existingBanner.startsAt),
    endsAt: endsAt !== dateTimeLocalValue(existingBanner.endsAt),
    variants: variantsChanged(variants, existingBanner.variants),
  } : null;
  const unchanged = changes !== null && !Object.values(changes).some(Boolean);
  function requestClose() { if (!busyRef.current) confirmClose(onClose); }

  useEffect(() => {
    if (!retryAfterSignIn || !writable) return;
    setRetryAfterSignIn(false);
    formRef.current?.requestSubmit();
  }, [retryAfterSignIn, writable]);

  useEffect(() => {
    const source = target && target !== "new" ? "duplicateOf" in target ? target.duplicateOf : target : null;
    const banner = source;
    const duplicating = target !== null && target !== "new" && "duplicateOf" in target;
    const firstLocale = context?.languages.find((language) => language.isDefault)?.locale
      ?? context?.languages.find((language) => language.locale === "ja")?.locale
      ?? context?.languages[0]?.locale
      ?? "ja";
    const nextVariants = banner
      ? [...banner.variants].sort((left, right) => (
        Number(right.locale === firstLocale) - Number(left.locale === firstLocale)
        || left.locale.localeCompare(right.locale)
      )).map((variant) => ({
        locale: variant.locale,
        useDefaultContent: variant.useDefaultContent,
        destinationUrl: variant.destinationUrl,
        file: null,
        existing: variant,
      }))
      : firstLocale ? [{ locale: firstLocale, useDefaultContent: false, destinationUrl: "", file: null }] : [];
    const nextName = duplicating ? duplicateName(banner?.name ?? null) : banner?.name ?? "";
    const nextStartsAt = duplicating ? "" : dateTimeLocalValue(banner?.startsAt ?? null);
    const nextEndsAt = duplicating ? "" : dateTimeLocalValue(banner?.endsAt ?? null);
    initialDraft.current = duplicating ? "" : draftFingerprint(nextName, String(banner?.priority ?? 100), nextStartsAt, nextEndsAt, nextVariants) + JSON.stringify(banner?.excludedWorkIds ?? []);
    setName(nextName);
    setExcludedWorkIds(banner?.excludedWorkIds ?? []);
    selectNameOnFocus.current = duplicating && nextName !== "";
    setPriority(String(banner?.priority ?? 100));
    setStartsAt(nextStartsAt);
    setEndsAt(nextEndsAt);
    setVariants(nextVariants);
    setActiveLocale(nextVariants[0]?.locale ?? "");
    setVariantErrors({});
    setPriorityError(null);
    setScheduleError(null);
    setFocusTarget(null);
    setPickerOpen(false);
    setUploadProgress(null);
    setError(null);
    setConflict(null);
    setRetryAfterSignIn(false);
    setSavedCreation(null);
  }, [target, context?.scope, context?.id]);

  useEffect(() => {
    if (!focusTarget) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(focusTarget)?.focus();
      setFocusTarget(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusTarget, activeLocale]);

  const availableLocales = context?.languages
    .map((language) => language.locale)
    .filter((locale) => !variants.some((variant) => variant.locale === locale)) ?? [];
  const defaultLocale = context?.languages.find((language) => language.isDefault)?.locale
    ?? context?.languages.find((language) => language.locale === "ja")?.locale
    ?? "ja";
  const defaultVariant = variants.find((variant) => variant.locale === defaultLocale);
  const activeVariant = variants.find((variant) => variant.locale === activeLocale) ?? variants[0];
  const singleLanguageOnly = context?.scope === "work" && variants.length === 1 && availableLocales.length === 0;
  const removedExistingLocales = existingBanner
    ? existingBanner.variants
        .filter((item) => !variants.some((draft) => draft.locale === item.locale))
        .map((item) => item.locale)
    : [];
  const canPickLi1 = Boolean(context?.linkPermissions.includes("link.view"));

  function activateVariant(locale: string, targetId?: string) {
    setActiveLocale(locale);
    setPickerOpen(false);
    if (targetId) setFocusTarget(targetId);
  }

  function updateVariant(locale: string, update: Partial<DraftVariant>) {
    setVariants((current) => current.map((variant) => variant.locale === locale ? { ...variant, ...update } : variant));
  }

  function setFieldError(locale: string, field: keyof VariantFieldErrors, message: string | undefined) {
    setVariantErrors((current) => {
      const next = { ...current[locale], [field]: message };
      const updated = { ...current };
      if (hasVariantError(next)) updated[locale] = next;
      else delete updated[locale];
      return updated;
    });
  }

  function selectFile(variant: DraftVariant, input: HTMLInputElement) {
    const file = input.files?.[0] ?? null;
    if (error?.media) setError(null);
    const otherBytes = variants.reduce((total, item) => (
      item.locale !== variant.locale && !item.useDefaultContent && item.file ? total + item.file.size : total
    ), 0);
    const problem = file ? mediaSelectionError(file, otherBytes) : null;
    if (problem) {
      // 選び直したときに同じファイルでも change が届くよう、入力欄は空にする。下書きのファイルは変えない
      input.value = "";
      setFieldError(variant.locale, "media", problem);
      return;
    }
    updateVariant(variant.locale, { file });
    setFieldError(variant.locale, "media", undefined);
  }

  function addVariant(locale: string) {
    setVariants((current) => [...current, {
      locale,
      useDefaultContent: false,
      destinationUrl: "",
      file: null,
    }]);
    activateVariant(locale, `banner-media-${locale}`);
  }

  function removeVariant(locale: string) {
    if (variants.length <= 1) return;
    const next = variants.filter((variant) => variant.locale !== locale);
    setVariants(next);
    setActiveLocale(next[0]?.locale ?? "");
    setVariantErrors((current) => {
      const updated = { ...current };
      delete updated[locale];
      return updated;
    });
  }

  async function readSavedCreation(bannerId: string, ticket: ReturnType<OperationScope["begin"]>) {
    if (!context) return;
    const latest = await fetchLatestBanner(context, bannerId, ticket.signal);
    if (!ticket.current()) return;
    if (!latest) throw new Error("保存済みのバナーを取得できませんでした。");
    onSaved(latest, true);
    onClose();
  }

  async function reloadSavedCreation() {
    if (!savedCreation || !context || !writable || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const ticket = requests.begin();
    try {
      await readSavedCreation(savedCreation.bannerId, ticket);
    } catch (caught) {
      if (ticket.current()) setError({ message: errorMessage(caught), media: false });
    } finally {
      if (ticket.current()) { busyRef.current = false; setBusy(false); }
    }
  }

  function cancelUpload() {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    busyRef.current = false;
    setBusy(false);
    setUploadProgress(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || !context || !writable || busyRef.current || conflict || unchanged || savedCreation) return;
    if (!context.permissions.includes(creating ? "banner.create" : "banner.update")) return;
    if (existingBanner && !targetContains(context, existingBanner)) return;
    if (duplicateSource && !targetContains(context, duplicateSource)) return;
    setError(null);
    setPriorityError(null);
    setScheduleError(null);
    const nextErrors: VariantErrors = {};
    for (const variant of variants) {
      if (variant.useDefaultContent) continue;
      const errors: VariantFieldErrors = {};
      if (!variant.destinationUrl.trim()) errors.destinationUrl = "リンク先 URL を入力してください。";
      const selectionError = variantErrors[variant.locale]?.media;
      if (selectionError) errors.media = selectionError;
      else if (!variant.existing && !variant.file) errors.media = "画像または動画を選択してください。";
      if (hasVariantError(errors)) nextErrors[variant.locale] = errors;
    }
    if (Object.keys(nextErrors).length > 0) {
      setVariantErrors(nextErrors);
      const firstInvalid = variants.find((variant) => nextErrors[variant.locale]);
      if (firstInvalid) {
        const firstError = nextErrors[firstInvalid.locale];
        activateVariant(
          firstInvalid.locale,
          firstError?.media ? `banner-media-${firstInvalid.locale}` : `destination-url-${firstInvalid.locale}`,
        );
      }
      return;
    }
    setVariantErrors({});
    const priorityValue = Number(priority);
    if (!priority.trim() || !Number.isInteger(priorityValue) || priorityValue < 0 || priorityValue > 9999) {
      setPriorityError("0〜9999の整数を入力してください。");
      setFocusTarget("banner-priority");
      return;
    }
    if (startsAt && endsAt && new Date(startsAt).getTime() >= new Date(endsAt).getTime()) {
      setScheduleError("表示終了日時は開始日時より後にしてください。");
      setFocusTarget("banner-ends-at");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const ticket = requests.begin();
    const uploadAbort = new AbortController();
    uploadAbortRef.current = uploadAbort;
    const onTicketAbort = () => uploadAbort.abort();
    ticket.signal.addEventListener("abort", onTicketAbort, { once: true });
    try {
      const form = new FormData();
      let hasFiles = false;
      if (!changes || changes.variants) {
        form.set("variants", JSON.stringify(variants.map((variant) => (
          variant.useDefaultContent
            ? { locale: variant.locale, useDefaultContent: true }
            : {
                locale: variant.locale,
                useDefaultContent: false,
                destinationUrl: variant.destinationUrl,
              }
        ))));
        for (const variant of variants) {
          if (!variant.useDefaultContent && variant.file) {
            form.set(`media:${variant.locale}`, variant.file);
            hasFiles = true;
          }
        }
      }
      if (context.scope === "circle" && (!changes || changes.excludedWorkIds)) form.set("excludedWorkIds", JSON.stringify(excludedWorkIds));
      if (!changes || changes.name) form.set("name", name.trim());
      if (!changes || changes.priority) form.set("priority", priority);
      if (!changes || changes.startsAt) form.set("startsAt", startsAt ? new Date(startsAt).toISOString() : "");
      if (!changes || changes.endsAt) form.set("endsAt", endsAt ? new Date(endsAt).toISOString() : "");
      if (creating && context.scope === "work") form.set("workId", context.id);
      if (duplicateSource) form.set("sourceBannerId", duplicateSource.id);
      if (existingBanner) form.set("expectedUpdatedAt", String(existingBanner.updatedAt));
      const path = existingBanner
        ? `/banners/${existingBanner.id}`
        : context.scope === "circle" ? `/circles/${context.id}/banners` : "/banners";
      let saved: ManagedBanner;
      if (hasFiles) {
        setUploadProgress({ loaded: 0, total: 0, percent: 0 });
        saved = await apiWithProgress<ManagedBanner>(path, {
          method: creating ? "POST" : "PATCH",
          body: form,
          signal: uploadAbort.signal,
          onProgress: (progress) => {
            if (!uploadAbort.signal.aborted) setUploadProgress(progress);
          },
        });
      } else {
        saved = await api<ManagedBanner>(path, {
          method: creating ? "POST" : "PATCH",
          body: form,
          signal: uploadAbort.signal,
        });
      }
      if (!ticket.current()) return;
      onSaved(saved, creating);
      onClose();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      if (caught instanceof ApiClientError && caught.status === 401) { setRetryAfterSignIn(true); return; }
      if (!ticket.current()) return;
      if (creating && caught instanceof ApiClientError && caught.details?.mutationSaved === true
        && typeof caught.details.bannerId === "string") {
        const bannerId = caught.details.bannerId;
        setSavedCreation({ bannerId, message: caught.message });
        try {
          await readSavedCreation(bannerId, ticket);
        } catch (readError) {
          if (ticket.current()) {
            setError({ message: errorMessage(readError), media: false });
            setFocusTarget("banner-saved-result");
          }
        }
        return;
      }
      if (isBannerConflict(caught)) {
        setConflict("updated");
        setFocusTarget("banner-conflict-impact");
      }
      else setError({
        message: errorMessage(caught),
        media: caught instanceof ApiClientError && MEDIA_ERROR_CODES.has(caught.code),
      });
    } finally {
      ticket.signal.removeEventListener("abort", onTicketAbort);
      if (uploadAbortRef.current === uploadAbort) uploadAbortRef.current = null;
      if (ticket.current()) {
        busyRef.current = false;
        setBusy(false);
        setUploadProgress(null);
      }
    }
  }

  async function reloadLatest() {
    if (!existingBanner || !context || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const ticket = requests.begin();
    try {
      const latest = await fetchLatestBanner(context, existingBanner.id, ticket.signal);
      if (!ticket.current()) return;
      if (!latest) setConflict("deleted");
      onLatest(existingBanner.id, latest);
    } catch (caught) {
      if (ticket.current()) setError({ message: errorMessage(caught), media: false });
    } finally {
      if (ticket.current()) { busyRef.current = false; setBusy(false); }
    }
  }

  const isDefaultVariant = activeVariant?.locale === defaultLocale;
  const defaultHasLinkedVariants = variants.some((variant) => variant.useDefaultContent);
  const errors = activeVariant ? variantErrors[activeVariant.locale] : undefined;
  const linkUnavailableReason = defaultVariant ? null
    : defaultLocale ? `${localeLabel(defaultLocale)}未設定`
    : context?.scope === "circle" ? "基準言語が不一致"
    : "基準言語未設定";
  const mediaInput = (variant: DraftVariant) => (
    <input
      id={`banner-media-${variant.locale}`}
      className="file-input"
      type="file"
      name={`media:${variant.locale}`}
      required={!variant.existing}
      disabled={busy}
      accept={MEDIA_ACCEPT}
      aria-invalid={errors?.media ? true : undefined}
      aria-describedby={[`media-rules-${variant.locale}`, ...(errors?.media ? [`media-error-${variant.locale}`] : [])].join(" ")}
      onChange={(event) => selectFile(variant, event.currentTarget)}
    />
  );

  const excluded = new Set(excludedWorkIds);
  const available = new Set(circleWorks.map(work => work.id));
  const deliveredWorkCount = circleWorks.filter(work => !excluded.has(work.id)).length;
  const hasPreview = Boolean(activeVariant && (activeVariant.file || activeVariant.existing));

  const footer = savedCreation ? (
    <>
      <Button variant="secondary" disabled={busy} onClick={requestClose}>閉じる</Button>
      <Button id="banner-saved-result" busy={busy} disabled={!writable} onClick={() => void reloadSavedCreation()}>保存済みの内容を読み込む</Button>
    </>
  ) : (
    <>
      {existingBanner && onDuplicate && (
        <span className="modal__foot-start">
          <Button variant="ghost" disabled={busy} onClick={() => confirmClose(() => onDuplicate(existingBanner))}><CopySimple size={16} aria-hidden="true" />複製</Button>
        </span>
      )}
      <Button variant="secondary" disabled={busy} onClick={requestClose}>キャンセル</Button>
      <Button type="submit" form={formId} busy={busy} disabled={!writable || conflict !== null || unchanged || variants.length === 0}>
        {duplicateSource ? "複製" : creating ? "追加" : "保存"}
      </Button>
    </>
  );

  return (
    <Modal open={Boolean(target)} title={duplicateSource ? "バナーを複製" : creating ? "バナーを追加" : "バナーを編集"} onClose={requestClose} footer={footer}>
      <form id={formId} ref={formRef} className="dialog-form banner-form" noValidate aria-busy={busy} onSubmit={(event) => void save(event)}>
        {!writable && (expired ? <ReauthNotice pendingAction={retryAfterSignIn ? "save" : null} savedResult={savedCreation !== null} /> : <RetryNotice onRetry={retry} />)}
        {conflict && <ConflictNotice conflict={conflict} busy={busy} discardsInput onReload={() => void reloadLatest()} />}
        {error && <Notice>{error.message}</Notice>}
        {savedCreation && <div role="status" aria-live="polite"><Notice tone="info">{savedCreation.message}</Notice></div>}
        {uploadProgress && (
          <UploadProgress
            label={uploadProgress.percent < 100 ? "メディアをアップロード中" : "保存処理中…"}
            value={uploadProgress.total > 0 && uploadProgress.percent < 100 ? uploadProgress.percent : undefined}
            detail={uploadProgress.total > 0 ? `${formatBytes(uploadProgress.loaded)} / ${formatBytes(uploadProgress.total)}` : undefined}
            onCancel={cancelUpload}
          />
        )}
        {!savedCreation && <>
        {duplicateSource && <p className="banner-impact"><CopySimple size={16} aria-hidden="true" /><span className="banner-impact__copy">表示期間は引き継がず、新しいバナーとして追加します。</span></p>}
        {variants.length > 0 && activeVariant && (
          <div className="field">
            <label className="field__label" htmlFor="banner-name">管理名<span className="field__opt">任意</span></label>
            <Input
              id="banner-name"
              className="input"
              name="name"
              type="text"
              disabled={busy}
              maxLength={BANNER_NAME_MAX_LENGTH}
              placeholder="例: 9月セール"
              value={name}
              onFocus={(event) => { if (selectNameOnFocus.current) event.currentTarget.select(); }}
              // クリックではフォーカスの後に押した位置へカーソルが置かれるため、ボタンを離したときに選び直す
              onMouseUp={(event) => {
                if (!selectNameOnFocus.current) return;
                selectNameOnFocus.current = false;
                event.preventDefault();
                event.currentTarget.select();
              }}
              onKeyDown={() => { selectNameOnFocus.current = false; }}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        )}
        {variants.length > 0 && activeVariant ? <>
          {!singleLanguageOnly && (
            <div className="banner-form__languages">
              <Tabs label="言語" value={activeVariant.locale} options={variants.map(variant => ({ id: variant.locale, label: localeLabel(variant.locale), panelId: `banner-content-${variant.locale}`, disabled: busy,
                count: hasVariantError(variantErrors[variant.locale]) ? "要確認" : variant.useDefaultContent && !variantReady(variant, defaultVariant) ? "未入力" : variant.useDefaultContent ? "連動" : variant.locale === defaultLocale ? "基準" : undefined }))} onChange={activateVariant} />
              <LanguageAdd locales={availableLocales} busy={busy} onAdd={addVariant} />
              {variants.length > 1 && !(isDefaultVariant && defaultHasLinkedVariants) && (
                <IconButton className="banner-form__remove" disabled={busy} onClick={() => removeVariant(activeVariant.locale)}
                  label={`${localeLabel(activeVariant.locale)}を外す`} title={`${localeLabel(activeVariant.locale)}を外す`}>
                  <Trash size={16} aria-hidden="true" />
                </IconButton>
              )}
            </div>
          )}
          {removedExistingLocales.length > 0 && (
            <p className="banner-impact" id="banner-language-removal-impact" role="status">
              <Info size={16} aria-hidden="true" />
              <span className="banner-impact__copy">保存すると、外した言語（{removedExistingLocales.map(localeLabel).join("・")}）の配信が止まります。</span>
            </p>
          )}
          <div id={`banner-content-${activeVariant.locale}`} role={singleLanguageOnly ? undefined : "tabpanel"} aria-labelledby={singleLanguageOnly ? undefined : `banner-content-${activeVariant.locale}-tab`} className="banner-language-panel">
          {!isDefaultVariant && (
            <div className="banner-form__link-toggle">
              <Switch
                label={defaultVariant ? `${localeLabel(defaultVariant.locale)}と同じ` : "基準言語と同じ"}
                description={linkUnavailableReason ?? undefined}
                value={activeVariant.useDefaultContent}
                isDisabled={busy || !defaultVariant}
                htmlName={`useDefaultContent:${activeVariant.locale}`}
                aria-describedby={!linkUnavailableReason && activeVariant.useDefaultContent ? `use-default-impact-${activeVariant.locale}` : undefined}
                onChange={(checked) => {
                  updateVariant(activeVariant.locale, { useDefaultContent: checked });
                  setVariantErrors((current) => {
                    const updated = { ...current };
                    delete updated[activeVariant.locale];
                    return updated;
                  });
                }}
              />
            </div>
          )}
          {activeVariant.useDefaultContent ? <>
            <p className="banner-impact" id={`use-default-impact-${activeVariant.locale}`}><LinkSimple size={16} aria-hidden="true" /><span className="banner-impact__copy">{defaultLocale ? localeLabel(defaultLocale) : "基準言語"}の画像・動画とリンク先に連動します。</span></p>
            <DraftMediaPreview guidance={context?.mediaGuidance} file={defaultVariant?.file ?? null} existing={defaultVariant?.existing} linked />
            <p className="linked-destination"><LinkSimple size={16} aria-hidden="true" /><span>{defaultVariant?.destinationUrl || "リンク先 URL が未入力"}</span></p>
          </> : <>
            <div className="field">
              {hasPreview ? (
                <DraftMediaPreview guidance={context?.mediaGuidance} file={activeVariant.file} existing={activeVariant.existing}>
                  <label className={`${buttonClass({ variant: "secondary", size: "sm" })} media-frame__replace`} htmlFor={`banner-media-${activeVariant.locale}`}>
                    <ArrowsClockwise size={16} aria-hidden="true" />差し替え
                    {mediaInput(activeVariant)}
                  </label>
                </DraftMediaPreview>
              ) : (
                <label className="dropzone" htmlFor={`banner-media-${activeVariant.locale}`} data-invalid={errors?.media ? true : undefined}>
                  <UploadSimple size={22} aria-hidden="true" />
                  <span>画像・動画を選択</span>
                  {mediaInput(activeVariant)}
                </label>
              )}
              <span className="field__hint" id={`media-rules-${activeVariant.locale}`}>
                {MEDIA_RULES_LABEL}{!hasPreview && context?.mediaGuidance && ` / 推奨 ${formatGuidanceText(context.mediaGuidance)}`}
              </span>
              {errors?.media && <span className="field__error" id={`media-error-${activeVariant.locale}`} role="alert">{errors.media}</span>}
            </div>
            <div className="field">
              <div className="field__label-row">
                <label className="field__label" htmlFor={`destination-url-${activeVariant.locale}`}>リンク先 URL</label>
                {canPickLi1 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    disabled={busy}
                    aria-expanded={pickerOpen}
                    onClick={() => setPickerOpen((open) => !open)}
                  >
                    <LinkSimple size={16} aria-hidden="true" />
                    リンクから選ぶ
                  </Button>
                )}
              </div>
              <input
                id={`destination-url-${activeVariant.locale}`}
                className="input"
                name={`destinationUrl:${activeVariant.locale}`}
                type="text"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                required
                disabled={busy}
                maxLength={2_048}
                placeholder="https://example.com/campaign"
                value={activeVariant.destinationUrl}
                aria-invalid={errors?.destinationUrl ? true : undefined}
                aria-describedby={errors?.destinationUrl ? `destination-error-${activeVariant.locale}` : undefined}
                onChange={(event) => {
                  updateVariant(activeVariant.locale, { destinationUrl: event.target.value });
                  setFieldError(activeVariant.locale, "destinationUrl", undefined);
                }}
              />
              {pickerOpen && canPickLi1 && context && (
                <Li1LinkPicker
                  context={context}
                  onSelect={(shortUrl) => {
                    updateVariant(activeVariant.locale, { destinationUrl: shortUrl });
                    setFieldError(activeVariant.locale, "destinationUrl", undefined);
                    setPickerOpen(false);
                  }}
                  onClose={() => setPickerOpen(false)}
                />
              )}
              {errors?.destinationUrl && (
                <span className="field__error" id={`destination-error-${activeVariant.locale}`} role="alert">
                  {errors.destinationUrl}
                </span>
              )}
            </div>
          </>}
          </div>
          <div className="banner-form__settings">
            <fieldset className="field period-field">
              <legend className="field__label">表示期間 <span className="field__tz">{timeZoneShortLabel(Date.now())}</span></legend>
              <div className="period-field__inputs">
                <div className="period-field__item">
                  <label className="period-field__sublabel" htmlFor="banner-starts-at">開始</label>
                  <input id="banner-starts-at" className="input" name="startsAt" type="datetime-local" disabled={busy} value={startsAt} onChange={(event) => { setStartsAt(event.target.value); setScheduleError(null); }} />
                </div>
                <span className="period-field__sep" aria-hidden="true">〜</span>
                <div className="period-field__item">
                  <label className="period-field__sublabel" htmlFor="banner-ends-at">終了</label>
                  <input id="banner-ends-at" className="input" name="endsAt" type="datetime-local" disabled={busy} min={startsAt || undefined} value={endsAt} aria-invalid={scheduleError ? true : undefined} aria-describedby={scheduleError ? "banner-schedule-error" : undefined} onChange={(event) => { setEndsAt(event.target.value); setScheduleError(null); }} />
                </div>
              </div>
            </fieldset>
            <div className="field banner-priority-field">
              <label className="field__label" htmlFor="banner-priority">優先度</label>
              <div className="banner-priority-field__row">
                <input
                  id="banner-priority"
                  className="input"
                  name="priority"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="9999"
                  step="1"
                  required
                  disabled={busy}
                  value={priority}
                  aria-invalid={priorityError ? true : undefined}
                  aria-describedby={priorityError ? "banner-priority-impact banner-priority-error" : "banner-priority-impact"}
                  onChange={(event) => { setPriority(event.target.value); setPriorityError(null); }}
                />
                <span className="field__hint" id="banner-priority-impact">0〜9999（小さいほど先に表示）</span>
              </div>
            </div>
            {priorityError && <span className="field__error banner-form__settings-error" id="banner-priority-error" role="alert">{priorityError}</span>}
            {scheduleError && <span className="field__error banner-form__settings-error" id="banner-schedule-error" role="alert">{scheduleError}</span>}
          </div>
          {context?.scope === "circle" && circleWorks.length > 0 && (
            <details className="exclusions-details" open={excludedWorkIds.length > 0 || undefined}>
              <summary className="exclusions-details__summary">
                配信対象：{excludedWorkIds.length === 0 ? "すべての作品（変更）" : `${deliveredWorkCount} / ${circleWorks.length} 作品（${excludedWorkIds.length} 作品除外）`}
              </summary>
              <fieldset className="exclusions-details__body">
                <legend className="vh">配信する作品</legend>
                <p className="field__hint" id="banner-exclusions-impact">チェックを入れた作品に配信します。</p>
                <WorkPages works={circleWorks}>{page => page.map((work) => {
                  const included = !excluded.has(work.id);
                  return (
                    <Checkbox
                      key={work.id}
                      checked={included}
                      disabled={busy}
                      aria-describedby="banner-exclusions-impact"
                      onChange={(event) =>
                        setExcludedWorkIds((current) =>
                          event.target.checked
                            ? current.filter((id) => id !== work.id)
                            : [...new Set([...current, work.id])].sort(),
                        )
                      }
                    >
                      <span className="check__text">{work.name}</span>
                    </Checkbox>
                  );
                })}</WorkPages>
                {excludedWorkIds.some((id) => !available.has(id)) && (
                  <div>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setExcludedWorkIds((current) => current.filter((id) => available.has(id)))}>
                      利用できない作品の除外を解除
                    </Button>
                  </div>
                )}
              </fieldset>
            </details>
          )}
        </> : <Notice tone="info">言語未設定</Notice>}
        </>}
      </form>
    </Modal>
  );
}
