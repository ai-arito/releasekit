import { z } from "zod";
import {
  MAX_WORK_LOCALES,
  WORK_LANGUAGE_OPTIONS,
  canonicalWorkLocale,
  workLanguageLabel,
  type WorkLanguageSettings,
} from "../../shared/work-languages";

const localeSchema = z.string().trim().min(1).max(63).transform((value, context) => {
  try {
    return canonicalWorkLocale(value);
  } catch {
    context.addIssue({ code: "custom", message: "BCP 47形式の言語コードを入力してください。" });
    return z.NEVER;
  }
});

const selectableLocaleSchema = localeSchema.refine((locale) => workLanguageLabel(locale) !== null, {
  message: `選べる言語（${WORK_LANGUAGE_OPTIONS.map((option) => option.locale).join("、")}）から指定してください。`,
});

function languageSettingsSchema(locale: typeof localeSchema | typeof selectableLocaleSchema) {
  return z.object({
    primaryLocale: locale,
    locales: z.array(locale).min(1).max(MAX_WORK_LOCALES),
  }).strict().superRefine((value, context) => {
    if (new Set(value.locales).size !== value.locales.length) {
      context.addIssue({ code: "custom", path: ["locales"], message: "同じ言語を重複して追加できません。" });
    }
    if (!value.locales.includes(value.primaryLocale)) {
      context.addIssue({ code: "custom", path: ["primaryLocale"], message: "基準言語を使用する言語に含めてください。" });
    }
  });
}

export const workLanguageSettingsSchema = languageSettingsSchema(selectableLocaleSchema);

const storedWorkLanguageSettingsSchema = languageSettingsSchema(localeSchema);

export type WorkLanguageRow = {
  primary_locale: string | null;
  enabled_locales_json: string | null;
};

export function workLanguagesFromRow(row: WorkLanguageRow): WorkLanguageSettings | null {
  if (row.primary_locale === null && row.enabled_locales_json === null) return null;
  if (row.primary_locale === null || row.enabled_locales_json === null) {
    throw new Error("Work language settings are incomplete.");
  }
  let locales: unknown;
  try {
    locales = JSON.parse(row.enabled_locales_json) as unknown;
  } catch {
    throw new Error("Work language settings are not valid JSON.");
  }
  const parsed = storedWorkLanguageSettingsSchema.safeParse({
    primaryLocale: row.primary_locale,
    locales,
  });
  if (!parsed.success) throw new Error("Work language settings are invalid.");
  if (parsed.data.primaryLocale !== row.primary_locale
    || JSON.stringify(parsed.data.locales) !== row.enabled_locales_json) {
    throw new Error("Work language settings are not canonical.");
  }
  return parsed.data;
}
