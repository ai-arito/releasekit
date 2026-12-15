export type ApiMcpUsageActorKind = "user" | "integration";

export type CircleApiMcpUsage = {
  period: string;
  current: number;
  limit: number | null;
  actors: Array<{
    actorKind: ApiMcpUsageActorKind;
    actorId: string;
    name: string;
    api: number;
    mcp: number;
    total: number;
  }>;
};
