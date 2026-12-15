import type { ServiceId, ServiceIconName } from "@service-arito/brand";
import type { SidebarSwitchLink } from "@service-arito/ui";
import { logoutResponseSchema } from "../../shared/unified-ui-api";
import { apiFetch } from "./api-activity";

export type DomainProject = { circleId: string; circleName: string; circleIconUrl: string | null; id: string; name: string; iconUrl: string | null; permissions: string[]; accountEmail: string; accountId: string };
export type SessionService = { id: ServiceId; name: string; href: string; icon: ServiceIconName };
export type Session = {
  account: { id: string; email: string; displayName: string; avatarUrl: string | null; theme: "system" | "light" | "dark"; developerMode: boolean };
  services: SessionService[];
  circles: { id: string; name: string; iconUrl: string | null; permissions: string[]; works: { id: string; name: string; iconUrl: string | null }[] }[];
  workspaceSwitch?: SidebarSwitchLink;
};

export class SessionError extends Error {
  constructor(readonly status: number | null, message: string) { super(message); }
}

export async function loadSession(signal: AbortSignal): Promise<Session> {
  let response: Response;
  try { response = await apiFetch("/api/domain/session", { signal, credentials: "same-origin" }); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new SessionError(null, "エラー監視に接続できませんでした。通信状態を確認して再試行してください。");
  }
  if (response.status === 401) throw new SessionError(401, "ログインの有効期限が切れました。");
  if (!response.ok) throw new SessionError(response.status, "現在のアクセス権を確認できません。再試行してください。");
  return ((await response.json()) as { data: Session }).data;
}

export function sessionProjects(session: Session): DomainProject[] {
  return session.circles.flatMap(circle => circle.works.map(work => ({ ...work, circleId: circle.id, circleName: circle.name, circleIconUrl: circle.iconUrl, permissions: circle.permissions, accountEmail: session.account.email, accountId: session.account.id })));
}

export async function logout(scope: "local" | "all"): Promise<void> {
  let response: Response;
  try {
    response = await apiFetch("/api/v3/auth/logout", { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope }) });
  } catch { throw new Error("ログアウトできませんでした。通信状態を確認して再試行してください。"); }
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(payload?.error?.message ?? "ログアウトできませんでした。再試行してください。");
  }
  const payload = await response.json().catch(() => null) as { data?: unknown } | null;
  const parsed = logoutResponseSchema.safeParse(payload?.data);
  if (!parsed.success || parsed.data.scope !== scope) throw new Error("ログアウトの結果を確認できませんでした。再試行してください。");
}
