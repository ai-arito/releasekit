export const MAX_WORK_LOCALES = 20;

export type WorkLanguageSettings = {
  primaryLocale: string;
  locales: string[];
};

export const WORK_LANGUAGE_OPTIONS = [
  { locale: "ja", label: "日本語" },
  { locale: "en", label: "英語" },
  { locale: "en-US", label: "英語（アメリカ）" },
  { locale: "en-GB", label: "英語（イギリス）" },
  { locale: "zh-Hans", label: "中国語（簡体字）" },
  { locale: "zh-Hant", label: "中国語（繁体字）" },
  { locale: "ko", label: "韓国語" },
  { locale: "fr", label: "フランス語" },
  { locale: "de", label: "ドイツ語" },
  { locale: "es", label: "スペイン語" },
  { locale: "es-419", label: "スペイン語（中南米）" },
  { locale: "pt-BR", label: "ポルトガル語（ブラジル）" },
  { locale: "it", label: "イタリア語" },
  { locale: "ru", label: "ロシア語" },
  { locale: "uk", label: "ウクライナ語" },
  { locale: "pl", label: "ポーランド語" },
  { locale: "nl", label: "オランダ語" },
  { locale: "tr", label: "トルコ語" },
  { locale: "ar", label: "アラビア語" },
  { locale: "th", label: "タイ語" },
  { locale: "vi", label: "ベトナム語" },
  { locale: "id", label: "インドネシア語" },
] as const satisfies ReadonlyArray<{ locale: string; label: string }>;

const workLanguageLabels: ReadonlyMap<string, string> = new Map(WORK_LANGUAGE_OPTIONS.map((option) => [option.locale, option.label]));

export function canonicalWorkLocale(value: string): string {
  const locales = Intl.getCanonicalLocales(value.trim());
  const locale = locales[0];
  if (locales.length !== 1 || !locale) throw new RangeError("A single language tag is required.");
  return locale;
}

export function workLanguageLabel(locale: string): string | null {
  return workLanguageLabels.get(locale) ?? null;
}
