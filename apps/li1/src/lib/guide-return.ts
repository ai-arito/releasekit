import { managementPath, managementReturnPath, parseContext } from "../../shared/management-context";

export const GUIDE_RETURN_TTL_MS = 24 * 60 * 60 * 1_000;

export function embedGuidePath(circleId: string | undefined, openedAt = Date.now()): string {
  if (!circleId) return "/guide/embed";
  const query = new URLSearchParams({ returnTo: managementPath({ circleId, source: "li1" }), openedAt: String(openedAt) });
  return `/guide/embed?${query}`;
}

export function guideReturn(search: string, current = Date.now()): { path: string; notice: string | null; expiresAt: number | null } {
  const direct = { path: "/app", notice: null, expiresAt: null };
  if (!search) return direct;
  try {
    const query = new URLSearchParams(search);
    if ([...query.keys()].some(key => !["returnTo", "openedAt"].includes(key))
      || query.getAll("returnTo").length !== 1 || query.getAll("openedAt").length !== 1) throw new Error();
    const rawTime = query.get("openedAt")!;
    const openedAt = Number(rawTime);
    if (!/^\d+$/u.test(rawTime) || !Number.isSafeInteger(openedAt) || openedAt > current) throw new Error();
    const path = managementReturnPath(query.get("returnTo")!, "https://li1.releasekit.example.com");
    const context = parseContext(new URL(path, "https://li1.releasekit.example.com").search);
    if (!context?.circleId || context.workId !== undefined || context.source !== "li1") throw new Error();
    const expiresAt = openedAt + GUIDE_RETURN_TTL_MS;
    if (current >= expiresAt) return { ...direct, notice: "戻り先の有効期限（24時間）が切れました。管理画面でサークルを選び直してください。" };
    return { path: managementPath(context), notice: null, expiresAt };
  } catch {
    return { ...direct, notice: "戻り先を確認できません。管理画面でサークルを選び直してください。" };
  }
}
