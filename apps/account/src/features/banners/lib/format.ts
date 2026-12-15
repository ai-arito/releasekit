import type { ManagedBanner } from "./types";

const languageNames = new Intl.DisplayNames(["ja"], { type: "language" });

export function localeLabel(locale: string): string {
  try {
    return languageNames.of(locale) ?? locale;
  } catch {
    return locale;
  }
}

function compactDate(value: number, forceTime = false, forceYear = false): string {
  const date = new Date(value);
  const year = forceYear || date.getFullYear() !== new Date().getFullYear()
    ? `${date.getFullYear()}年` : "";
  const day = `${year}${date.getMonth() + 1}月${date.getDate()}日`;
  if (!forceTime && date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0 && date.getMilliseconds() === 0) return day;
  const seconds = date.getSeconds() || date.getMilliseconds()
    ? `:${String(date.getSeconds()).padStart(2, "0")}` : "";
  const milliseconds = date.getMilliseconds()
    ? `.${String(date.getMilliseconds()).padStart(3, "0")}` : "";
  return `${day} ${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}${seconds}${milliseconds}`;
}

export function utcOffsetLabel(value: number): string {
  const minutes = -new Date(value).getTimezoneOffset();
  const absolute = Math.abs(minutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const rest = String(absolute % 60).padStart(2, "0");
  return `UTC${minutes < 0 ? "-" : "+"}${hours}:${rest}`;
}

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function timeZoneShortLabel(value: number): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZoneName: "short" }).formatToParts(value)
    .find((part) => part.type === "timeZoneName")?.value ?? utcOffsetLabel(value);
}

export function formatPeriod(banner: Pick<ManagedBanner, "startsAt" | "endsAt">): string {
  const { startsAt, endsAt } = banner;
  if (startsAt !== null && endsAt !== null) {
    const differentOffsets = utcOffsetLabel(startsAt) !== utcOffsetLabel(endsAt);
    const endpoint = (value: number) => `${compactDate(value)}${differentOffsets ? ` ${utcOffsetLabel(value)}` : ""}`;
    return `${endpoint(startsAt)} 〜 ${endpoint(endsAt)}`;
  }
  if (startsAt !== null) return `${compactDate(startsAt, true)} 〜`;
  if (endsAt !== null) return `〜 ${compactDate(endsAt, true)}`;
  return "期間指定なし";
}

function formatDateWithZone(value: number): string {
  return `${compactDate(value, true, true)} ${utcOffsetLabel(value)}`;
}

export function formatFullPeriod(banner: Pick<ManagedBanner, "startsAt" | "endsAt">): string {
  const { startsAt, endsAt } = banner;
  const zone = browserTimeZone();
  if (startsAt !== null && endsAt !== null) return `${formatDateWithZone(startsAt)}〜${formatDateWithZone(endsAt)}（${zone}）`;
  if (startsAt !== null) return `${formatDateWithZone(startsAt)}から（${zone}）`;
  if (endsAt !== null) return `${formatDateWithZone(endsAt)}まで（${zone}）`;
  return "期間指定なし";
}

export function displayUrl(value: string): string {
  return value.replace(/^https?:\/\//u, "").replace(/\/$/u, "");
}

export function dateTimeLocalValue(value: number | null): string {
  if (value === null) return "";
  const date = new Date(value);
  const local = new Date(value - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
