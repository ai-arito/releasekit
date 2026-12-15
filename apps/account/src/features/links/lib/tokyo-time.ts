const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

export function toTokyoInput(epochMs: number): string {
  return new Date(epochMs + TOKYO_OFFSET_MS).toISOString().slice(0, 16);
}

export function fromTokyoInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  return Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)) - TOKYO_OFFSET_MS;
}

const parts = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function tokyoDateTime(epochMs: number, withYear = false): string {
  const value = Object.fromEntries(parts.formatToParts(new Date(epochMs)).map(part => [part.type, part.value]));
  const thisYear = Object.fromEntries(parts.formatToParts(new Date()).map(part => [part.type, part.value])).year;
  const date = `${value.month}月${value.day}日 ${value.hour}:${value.minute}`;
  return withYear || value.year !== thisYear ? `${value.year}年${date}` : date;
}
