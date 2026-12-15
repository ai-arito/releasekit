import { contextSearch, readWorkContext, type WorkContext } from "@service-arito/brand";

export function managementReturnPath(value: string, origin: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.length > 2_048 || /[\\\x00-\x20\x7f]/u.test(value)) {
    throw new Error("ログイン後の移動先を確認してください。");
  }
  const url = new URL(value, origin);
  if (url.origin !== new URL(origin).origin || !/^\/app(?:\/links)?\/?$/.test(url.pathname) || url.hash) {
    throw new Error("ログイン後の移動先を確認してください。");
  }
  for (const key of url.searchParams.keys()) {
    if (!["circle", "work", "from"].includes(key)) throw new Error("ログイン後の移動先を確認してください。");
  }
  readWorkContext("li1", url);
  return url.pathname + url.search;
}

export function managementPath(context: WorkContext, basePath = "/app"): string {
  return `${basePath}${contextSearch(context, context.source ?? "li1")}`;
}

export function parseContext(search: string): WorkContext | null {
  try { return readWorkContext("li1", new URL(`/app${search}`, "https://li1.releasekit.example.com")); }
  catch { return null; }
}

export function selectableCircles<T extends { permissions: readonly string[] }>(circles: readonly T[]): T[] {
  return circles.filter(circle => circle.permissions.includes("link.view") || circle.permissions.includes("link.create"));
}

export function resolveCircle<T extends { id: string; permissions: readonly string[]; works: readonly { id: string }[] }>(
  circles: readonly T[], context: WorkContext | null,
): T | null {
  if (!context) return null;
  const allowed = selectableCircles(circles);
  if (context.workId !== undefined) {
    return allowed.find(circle => circle.works.some(work => work.id === context.workId)
      && (context.circleId === undefined || circle.id === context.circleId)) ?? null;
  }
  if (context.circleId !== undefined) return allowed.find(circle => circle.id === context.circleId) ?? null;
  return allowed.length === 1 ? allowed[0]! : null;
}
