import { languageLabeler } from "../shared/format";
import type {
  ChangelogChannel,
  ChangelogEntryStatus,
  ChangelogPlatform,
  ChangelogSettings,
} from "@service-arito/logset-core/browser";
import type { EntryPublishMode } from "./types";

export type LocalizationDraft = { title: string; content: string };
export type LocalizationDrafts = Record<string, LocalizationDraft>;

export type EntryDraft = {
  version: string;
  localizationDrafts: LocalizationDrafts;
  updateType: string;
  platforms: ChangelogPlatform[];
  channel: ChangelogChannel | "";
  publishMode: EntryPublishMode;
  publishedAt: string;
};

type TimedEntry = Omit<EntryDraft, "publishedAt"> & { publishedAt: number; fallbackPublishedAt: number };

export function prepareEntry(settings: ChangelogSettings, draft: TimedEntry) {
  const problems: Array<{ locale?: string; message: string }> = [];
  const localizations: Array<{ locale: string; title?: string; content: string }> = [];
  const version = draft.version.trim();
  if (!version) problems.push({ message: "バージョンを入力してください。" });

  const status: ChangelogEntryStatus = draft.publishMode === "draft" ? "draft" : "published";
  const resolvedPublishedAt = draft.publishMode === "scheduled"
    ? draft.publishedAt
    : draft.fallbackPublishedAt;

  if (
    draft.publishMode === "scheduled"
    && (!Number.isInteger(resolvedPublishedAt) || resolvedPublishedAt < 0 || resolvedPublishedAt > 4_102_444_800_000)
  ) {
    problems.push({ message: "公開日時を正しく入力してください。" });
  }
  for (const locale of settings.locales) {
    const value = draft.localizationDrafts[locale];
    const title = settings.optionalFields.includes("title") ? value?.title.trim() ?? "" : "";
    const content = value?.content.trim() ?? "";
    if (!content && locale === settings.primaryLocale) {
      problems.push({ locale, message: "基準言語の更新内容を入力してください。" });
    } else if (title && !content) {
      problems.push({ locale, message: "タイトルを入力した言語では更新内容も入力してください。" });
    }
    if (content) localizations.push({ locale, ...(title ? { title } : {}), content });
  }
  const payload = {
    version,
    localizations,
    ...(settings.updateTypes.length > 0 && draft.updateType ? { updateType: draft.updateType.trim() } : {}),
    ...(settings.optionalFields.includes("platforms") && draft.platforms.length > 0 ? { platforms: draft.platforms } : {}),
    ...(settings.optionalFields.includes("channel") && draft.channel ? { channel: draft.channel } : {}),
    status,
    publishedAt: Number.isInteger(resolvedPublishedAt) && resolvedPublishedAt >= 0 && resolvedPublishedAt <= 4_102_444_800_000
      ? resolvedPublishedAt
      : Date.now(),
  };
  return { payload, problems };
}

export const languageName = languageLabeler("ja-JP");

export function normalizedEntry(payload: ReturnType<typeof prepareEntry>["payload"]) {
  return {
    ...payload,
    localizations: payload.localizations.map((item) => ({ ...item, title: item.title ?? null })),
    updateType: payload.updateType ?? null,
    platforms: payload.platforms ?? [],
    channel: payload.channel ?? null,
  };
}
