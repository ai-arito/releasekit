import type { ServiceId, ServiceIconName } from "@service-arito/brand";
import type { SidebarSwitchLink } from "@service-arito/ui";
import { ClipApiError, notifySessionExpired, onClipApiCachesCleared } from "./api";
import { apiFetch } from "./api-activity";

export type DomainProject = {
  circleId: string;
  circleName: string;
  circleIconUrl: string | null;
  id: string;
  name: string;
  iconUrl: string | null;
  permissions: string[];
  accountEmail: string;
  accountId: string;
};

export type SessionService = { id: ServiceId; name: string; href: string; icon: ServiceIconName };

export type SessionCircle = {
  id: string;
  name: string;
  iconUrl: string | null;
  permissions: string[];
  works: { id: string; name: string; iconUrl: string | null }[];
};

export type Session = {
  account: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    theme: "system" | "light" | "dark";
    developerMode: boolean;
  };
  services?: SessionService[];
  circles: SessionCircle[];
  workspaceSwitch?: SidebarSwitchLink;
};

export class SessionError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
    this.name = "SessionError";
  }
}

const SESSION_CACHE_TTL_MS = 30_000;
let sessionCache: { userId: string; data: Session; at: number } | null = null;

export function clearClipSessionCache(): void {
  sessionCache = null;
}

onClipApiCachesCleared(clearClipSessionCache);

export function peekClipSession(userId: string): Session | null {
  if (!sessionCache) return null;
  if (sessionCache.userId !== userId) {
    sessionCache = null;
    return null;
  }
  return Date.now() - sessionCache.at < SESSION_CACHE_TTL_MS ? sessionCache.data : null;
}

export function writeClipSessionCache(userId: string, data: Session): void {
  sessionCache = { userId, data, at: Date.now() };
}

export async function loadSession(signal?: AbortSignal): Promise<Session> {
  let response: Response;
  try {
    response = await apiFetch("/api/v1/clip/session", { signal, credentials: "same-origin" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SessionError(null, "エラー監視に接続できませんでした。通信状態を確認して再試行してください。");
  }
  if (response.status === 401) {
    notifySessionExpired();
    throw new ClipApiError(401, "AUTHENTICATION_REQUIRED", "ログインの有効期限が切れました。");
  }
  if (!response.ok) {
    throw new SessionError(response.status, "現在のアクセス権を確認できません。再試行してください。");
  }
  const payload = (await response.json()) as { data?: Session };
  if (!payload?.data) {
    throw new SessionError(500, "サーバーの応答を確認できませんでした。");
  }
  return payload.data;
}

export function sessionProjects(session: Session): DomainProject[] {
  return session.circles.flatMap((circle) =>
    circle.works.map((work) => ({
      ...work,
      circleId: circle.id,
      circleName: circle.name,
      circleIconUrl: circle.iconUrl,
      permissions: circle.permissions,
      accountEmail: session.account.email,
      accountId: session.account.id,
    })),
  );
}
