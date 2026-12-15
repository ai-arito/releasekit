const relative = new Intl.RelativeTimeFormat("ja", { numeric: "auto" });

export function relativeTime(epochMs: number, now = Date.now()): string {
  const seconds = Math.round((epochMs - now) / 1_000);
  if (Math.abs(seconds) < 60) return "たった今";
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, "hour");
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return relative.format(days, "day");
  return new Date(epochMs).toLocaleDateString("ja-JP");
}

export function absoluteTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
}
