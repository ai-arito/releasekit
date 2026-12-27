import { recordIntegrationClientUse } from "../core/oauth-grants";
import type { AccountMcpGrantProps } from "./account-mcp";

export function scheduleMcpUsage(
  ctx: Pick<ExecutionContext, "waitUntil">,
  db: D1Database,
  { userId, clientId }: Pick<AccountMcpGrantProps, "userId" | "clientId">,
): void {
  ctx.waitUntil(recordIntegrationClientUse(db, userId, "remote_mcp", clientId).catch((error: unknown) => {
    console.warn(JSON.stringify({
      message: "mcp usage recording failed",
      error: error instanceof Error ? error.message : String(error),
    }));
  }));
}
