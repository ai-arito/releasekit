import { z } from "zod";
import {
  CHANGELOG_CHANNELS,
  CHANGELOG_ENTRY_STATUSES,
  CHANGELOG_OPTIONAL_FIELDS,
  CHANGELOG_PLATFORMS,
  MAX_CHANGELOG_LOCALES,
  MAX_CHANGELOG_UPDATE_TYPES,
  canonicalLocale,
} from "../../shared/changelog";

const values = <T extends readonly { value: string }[]>(options: T) =>
  options.map((option) => option.value) as [T[number]["value"], ...T[number]["value"][]];

export const localeSchema = z.string().trim().min(1).max(35).transform((value, context) => {
  try {
    return canonicalLocale(value);
  } catch {
    context.addIssue({ code: "custom", message: "正しい言語タグを入力してください。" });
    return z.NEVER;
  }
});
export const optionalFieldSchema = z.enum(values(CHANGELOG_OPTIONAL_FIELDS));
export const updateTypeSchema = z.string().trim().min(1).max(60);
export const platformSchema = z.enum(values(CHANGELOG_PLATFORMS));
export const channelSchema = z.enum(values(CHANGELOG_CHANNELS));
export const entryStatusSchema = z.enum(CHANGELOG_ENTRY_STATUSES);

export const outputSettingsInputSchema = z.object({
  updateTypes: z.array(updateTypeSchema).max(MAX_CHANGELOG_UPDATE_TYPES),
  hiddenPublicUpdateTypes: z.array(updateTypeSchema).max(MAX_CHANGELOG_UPDATE_TYPES).optional(),
  optionalFields: z.array(optionalFieldSchema).max(CHANGELOG_OPTIONAL_FIELDS.length),
}).strict();

export const entryInputSchema = z.object({
  version: z.string().trim().min(1).max(100),
  localizations: z.array(z.object({
    locale: localeSchema,
    title: z.string().trim().max(200).optional(),
    content: z.string().trim().min(1).max(20_000),
  }).strict()).min(1).max(MAX_CHANGELOG_LOCALES),
  updateType: updateTypeSchema.optional(),
  platforms: z.array(platformSchema).max(CHANGELOG_PLATFORMS.length).optional(),
  channel: channelSchema.optional(),
  status: entryStatusSchema.optional().default("published"),
  publishedAt: z.number().int().min(0).max(4_102_444_800_000),
}).strict();

export type OutputSettingsInput = z.infer<typeof outputSettingsInputSchema>;
export type EntryInput = z.infer<typeof entryInputSchema>;
