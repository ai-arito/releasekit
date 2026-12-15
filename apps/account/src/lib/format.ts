export function formatDate(value: number): string {
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function roleLabel(role: "owner" | "admin" | "member"): string {
  return { owner: "オーナー", admin: "管理者", member: "メンバー" }[role];
}

export function formatDay(value: number): string {
  return new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric" }).format(new Date(value));
}

export function roleTagTone(role: "owner" | "admin" | "member"): "neutral" | "accent" {
  return role === "member" ? "neutral" : "accent";
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export function remainingLabel(value: number, now = Date.now()): string {
  const left = value - now;
  return left >= DAY ? `あと${Math.floor(left / DAY)}日` : `あと${Math.max(1, Math.ceil(left / HOUR))}時間`;
}

export function relativeTime(value: number, now = Date.now()): string {
  const format = new Intl.RelativeTimeFormat("ja-JP", { numeric: "auto" });
  const seconds = Math.round((value - now) / 1000);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  return format.format(0, "minute");
}
