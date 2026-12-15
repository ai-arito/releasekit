import { ACCOUNT_ORIGIN } from "@service-arito/brand";
import { managementPath, managementReturnPath, parseContext } from "@service-arito/li1-core/browser";

export const GUIDE_RETURN_TTL_MS = 24 * 60 * 60 * 1_000;

export function embedGuidePath(circleId: string | undefined, openedAt = Date.now()): string {
  if (!circleId) return "/docs/links/embed-guide";
  const query = new URLSearchParams({ returnTo: managementPath({ circleId, source: "account" }, "/app/links"), openedAt: String(openedAt) });
  return `/docs/links/embed-guide?${query}`;
}

export function guideReturn(search: string, current = Date.now()): { path: string; notice: string | null; expiresAt: number | null } {
  const direct = { path: "/app/links", notice: null, expiresAt: null };
  if (!search) return direct;
  try {
    const query = new URLSearchParams(search);
    if ([...query.keys()].some(key => !["returnTo", "openedAt"].includes(key))
      || query.getAll("returnTo").length !== 1 || query.getAll("openedAt").length !== 1) throw new Error();
    const rawTime = query.get("openedAt")!;
    const openedAt = Number(rawTime);
    if (!/^\d+$/u.test(rawTime) || !Number.isSafeInteger(openedAt) || openedAt > current) throw new Error();
    const path = managementReturnPath(query.get("returnTo")!, ACCOUNT_ORIGIN);
    const context = parseContext(new URL(path, ACCOUNT_ORIGIN).search);
    if (!context?.circleId || context.workId !== undefined) throw new Error();
    const expiresAt = openedAt + GUIDE_RETURN_TTL_MS;
    if (current >= expiresAt) return { ...direct, notice: "戻り先の有効期限（24時間）が切れました。管理画面でサークルを選び直してください。" };
    return { path: managementPath({ circleId: context.circleId, source: "account" }, "/app/links"), notice: null, expiresAt };
  } catch {
    return { ...direct, notice: "戻り先を確認できません。管理画面でサークルを選び直してください。" };
  }
}
