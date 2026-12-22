import type { SessionWork } from "../../shared/session";
import { loadCached, cachedData } from "../../../lib/api-cache";
import { featureRequest } from "../../shared/api";
import { checkClipSession } from "./api";

export type DomainProject = SessionWork & {
  circleId: string;
  circleName: string;
  permissions: string[];
};

export type SessionCircle = {
  id: string;
  name: string;
  iconUrl: string | null;
  permissions: string[];
  works: SessionWork[];
};

export type Session = { circles: SessionCircle[] };

export class SessionError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
    this.name = "SessionError";
  }
}

export function peekClipSession(): Session | null {
  return cachedData<Session>("/clip/session") ?? null;
}

export function loadSession(signal?: AbortSignal): Promise<Session> {
  return loadCached("/clip/session", readSession, signal);
}

async function readSession(): Promise<Session> {
  let response: Response;
  try {
    response = await featureRequest("clip", "/session");
  } catch {
    throw new SessionError(null, "エラー監視に接続できませんでした。通信状態を確認して再試行してください。");
  }
  checkClipSession(response);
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
      permissions: circle.permissions,
    })),
  );
}
