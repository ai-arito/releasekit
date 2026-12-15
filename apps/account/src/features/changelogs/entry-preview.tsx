import { CaretDown, WarningCircle } from "@phosphor-icons/react";
import type { ShareEntry } from "./share-card-dialog";
import { Button, StatusDot, Tag } from "@service-arito/ui";
import {
  CHANGELOG_CHANNELS,
  CHANGELOG_PLATFORMS,
  optionLabel,
  publicChangelogEntry,
  type ChangelogLocale,
  type ChangelogSettings,
} from "@service-arito/logset-core/browser";
import type { ChangelogEntry, EntryPublishMode } from "./types";
import type { prepareEntry } from "./entry-draft";
import { formatDate } from "./date";

export const RESCHEDULE_WARNING = "公開中の更新履歴は、公開ページと公開 JSON から外れます。";

export function entrySaveLabel(
  editing: ChangelogEntry | "new" | null,
  publishMode: EntryPublishMode,
  publishedAt: number,
  now: number,
): string {
  if (publishMode === "draft") return "下書き保存";
  if (publishMode === "scheduled" && Number.isFinite(publishedAt) && publishedAt > now) return "公開予約";
  if (!Number.isFinite(publishedAt)) return "保存";
  return editing && editing !== "new" && editing.status === "published" && editing.publishedAt <= now
    ? "更新"
    : "公開";
}

const languageNames = new Intl.DisplayNames(["ja-JP"], { type: "language" });

function safeLanguageName(locale: string): string {
  try {
    return languageNames.of(locale) ?? locale;
  } catch {
    return locale;
  }
}

export function EntryPreview({
  settings,
  prepared,
  editing,
  publishMode,
  activeLocale,
  now,
  developerMode,
  onShare,
}: {
  onShare: (entry: ShareEntry) => void;
  settings: ChangelogSettings;
  prepared: ReturnType<typeof prepareEntry>;
  editing: ChangelogEntry | "new" | null;
  publishMode: EntryPublishMode;
  activeLocale: ChangelogLocale;
  now: number;
  developerMode: boolean;
}) {
  const { payload, problems } = prepared;
  const isDraft = publishMode === "draft";
  const scheduled = !isDraft && payload.publishedAt > now;
  const wasPublished = Boolean(editing && editing !== "new" && editing.status === "published" && editing.publishedAt <= now);
  const willUnpublish = wasPublished && (isDraft || scheduled);
  const projection = !isDraft && problems.length === 0 ? publicChangelogEntry({
    ...payload,
    localizations: payload.localizations.map((item) => ({ ...item, title: item.title ?? null })),
    updateType: payload.updateType ?? null,
    platforms: payload.platforms ?? [],
    channel: payload.channel ?? null,
  }, settings.optionalFields.includes("title")) : null;

  const previewLocale = settings.locales.includes(activeLocale) ? activeLocale : settings.primaryLocale;
  const activeLoc = payload.localizations.find((item) => item.locale === previewLocale);
  const activeProblem = problems.find((item) => item.locale === previewLocale);

  const previewDotState = isDraft ? "empty" : scheduled ? "scheduled" : "active";
  const previewDotLabel = isDraft ? "下書き" : scheduled ? "公開予約" : "公開中";

  return (
    <section className="entry-preview" aria-label="プレビュー">
      <div className="entry-preview__head">
        <span className="entry-preview__label">プレビュー</span>
        {payload.version && activeLoc && (
          <Button type="button" variant="ghost" size="sm"
            onClick={() => onShare({ ...payload, initial: activeLoc })}>告知画像</Button>
        )}
        <span className="entry-preview__status" role="status">
          {problems.length === 0 && willUnpublish && <WarningCircle size={14} aria-hidden="true" />}
          {problems.length > 0
            ? "未入力あり"
            : willUnpublish
              ? "非公開に変更"
              : isDraft
                ? "下書き"
                : scheduled
                  ? "予約"
                  : wasPublished
                    ? "公開更新"
                    : "公開"}
        </span>
      </div>

      <div className="entry-preview__body">
        <article className="entry-preview__card">
          <div className="entry-preview__card-top">
            <h3 className="entry-preview__version">
              <StatusDot state={previewDotState} label={previewDotLabel} size="sm" />
              {payload.version || <span className="muted">v0.0.0</span>}
            </h3>
            {isDraft ? (
              <span className="entry-preview__date">—</span>
            ) : (
              <time
                className="entry-preview__date num"
                dateTime={Number.isFinite(payload.publishedAt) ? new Date(payload.publishedAt).toISOString() : undefined}
              >
                {Number.isFinite(payload.publishedAt) ? formatDate(payload.publishedAt) : "日時未設定"}
              </time>
            )}
          </div>

          <div className="tags entry-preview__tags">
            {payload.updateType && <Tag tone="accent">{payload.updateType}</Tag>}
            {developerMode && settings.optionalFields.includes("channel") && payload.channel && (
              <Tag>{optionLabel(CHANGELOG_CHANNELS, payload.channel)}</Tag>
            )}
            {settings.locales.length > 1 && previewLocale && (
              <Tag tone="outline">{safeLanguageName(previewLocale)}</Tag>
            )}
          </div>

          {activeLoc ? (
            <div className="entry-preview__loc" lang={previewLocale}>
              {settings.optionalFields.includes("title") && activeLoc.title && (
                <h4 className="entry-preview__title">{activeLoc.title}</h4>
              )}
              <p className="entry-preview__content">{activeLoc.content}</p>
            </div>
          ) : (
            <p className="entry-preview__placeholder">
              {activeProblem ? activeProblem.message : "本文を入力"}
            </p>
          )}

          {settings.optionalFields.includes("platforms") && payload.platforms && payload.platforms.length > 0 && (
            <div className="entry-preview__platforms">
              {payload.platforms.map((value) => optionLabel(CHANGELOG_PLATFORMS, value)).join(" / ")}
            </div>
          )}
        </article>

        {problems.length > 0 && (
          <ul className="save-confirm__list">
            {problems.map((problem, index) => (
              <li key={index}>{problem.locale && `${safeLanguageName(problem.locale)}: `}{problem.message}</li>
            ))}
          </ul>
        )}

        {developerMode && projection && (
          <details className="entry-preview__json-panel">
            <summary>
              <span>公開 JSON の内容</span>
              <CaretDown size={14} className="disclosure-caret" aria-hidden="true" />
            </summary>
            <pre className="entry-preview__json">{JSON.stringify(projection, null, 2)}</pre>
          </details>
        )}
      </div>
    </section>
  );
}
