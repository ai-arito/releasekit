import { purgeExpiredBotMailMessages } from "./core/bot-mail";
import { purgeExpiredDeletionRequests } from "./core/deletion";
import { purgeExpiredIntegrationAccess } from "./core/integration-access";
import { purgeExpiredEmailVerificationChallenges } from "./core/email-verification";
import { purgeExpiredEmailLoginLinks, purgeExpiredTemporaryData } from "./core/temporary-data";
import {
  purgeDeliveredServiceDeletionNotifications,
  retryServiceDeletionNotifications,
} from "./core/service-deletion-notifications";
import { purgeExpiredIntentNavigationRequests } from "./core/intent-navigation";
import { now } from "./core/crypto";
import { retryWorkLanguageSynchronization } from "./core/work-language-sync";
import { cleanupMcpSessions } from "./mcp/account-mcp-store";
import { purgeExpiredApiMcpUsage, purgeExpiredAuditLogs, purgeExpiredDailyBudgets } from "./core/db";
import type { Bindings } from "./types";

export function runScheduled(
  env: Bindings,
  ctx: ExecutionContext,
  retry: boolean,
  oauthApi: () => Bindings["OAUTH_PROVIDER"],
  purgeOAuth: () => Promise<unknown>,
) {
  if (retry) {
    ctx.waitUntil(cleanupMcpSessions(env.DB));
    ctx.waitUntil((async () => {
      const result = await purgeExpiredDeletionRequests({
        ...env,
        OAUTH_PROVIDER: oauthApi(),
      });
      if (Object.values(result).some((count) => count > 0)) {
        console.log(JSON.stringify({ message: "expired deletion requests processed", ...result }));
      }
      if (result.circlesFailed > 0 || result.usersFailed > 0) {
        throw new Error("Expired deletion requests could not all be processed");
      }
    })());
    ctx.waitUntil((async () => {
      const result = await retryWorkLanguageSynchronization(env);
      if (result.attempted > 0) console.log(JSON.stringify({ message: "work language synchronization retried", ...result }));
    })());
    ctx.waitUntil((async () => {
      const result = await retryServiceDeletionNotifications(env);
      if (result.delivered > 0 || result.failed > 0) {
        console.log(JSON.stringify({ message: "service deletion notifications retried", ...result }));
      }
    })());
    return;
  }
  ctx.waitUntil((async () => {
    const results: { name: string; result?: unknown; error?: string }[] = [];
    const failures: unknown[] = [];
    const cleanup = async (name: string, operation: () => Promise<unknown>): Promise<void> => {
      try {
        results.push({ name, result: await operation() });
      } catch (error) {
        failures.push(error);
        results.push({ name, error: error instanceof Error ? error.message : String(error) });
      }
    };
    await cleanup("botMailMessages", () => purgeExpiredBotMailMessages(env.DB));
    await cleanup("temporaryData", () => purgeExpiredTemporaryData(env.DB));
    await cleanup("serviceDeletionNotifications", () => purgeDeliveredServiceDeletionNotifications(env.DB));
    await cleanup("integrations", () => purgeExpiredIntegrationAccess(env.DB));
    await cleanup("oauth", purgeOAuth);
    await cleanup("emailVerificationChallenges", () => purgeExpiredEmailVerificationChallenges(env.DB));
    await cleanup("emailLoginLinks", () => purgeExpiredEmailLoginLinks(env.DB));
    await cleanup("intentNavigationRequests", () => purgeExpiredIntentNavigationRequests(env.DB, now()));
    await cleanup("auditLogs", () => purgeExpiredAuditLogs(env.DB));
    await cleanup("circleApiMcpUsage", () => purgeExpiredApiMcpUsage(env.DB));
    await cleanup("resourceDailyBudgets", () => purgeExpiredDailyBudgets(env.DB));
    console.log(JSON.stringify({ message: "scheduled cleanup completed", results, failed: failures.length }));
    if (failures.length > 0) throw new AggregateError(failures, "Scheduled cleanup failed");
  })());
}
