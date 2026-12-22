export function languageLabeler(language: string) {
  const names = new Intl.DisplayNames([language], { type: "language" });
  return (locale: string) => {
    try {
      return names.of(locale) ?? locale;
    } catch {
      return locale;
    }
  };
}

export function dateTimeInput(timestamp: number, offsetMinutes: number) {
  return new Date(timestamp + offsetMinutes * 60_000).toISOString().slice(0, 16);
}

export function toTokyoInput(timestamp: number) {
  return dateTimeInput(timestamp, 9 * 60);
}
