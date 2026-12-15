import type { CircleAuthorization } from "./permissions";

export type CircleOperationContext = {
  circleId: string;
  actor: { userId: string | null; auditMetadata: Record<string, unknown>; allowedWorkIds: readonly string[] | null };
};
export type AuthorizedCircleOperationContext = CircleOperationContext & { authorization: CircleAuthorization };
