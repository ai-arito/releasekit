import { now } from "./crypto";
import { isMissingRememberedBrowsersTable } from "./db";


export async function purgeExpiredTemporaryData(db: D1Database, current = now()): Promise<{
  signupRequests: number;
  oauthFlows: number;
  authChallenges: number;
  accountRestorationTickets: number;
  sessions: number;
  rememberedBrowsers: number;
  rateLimits: number;
  sensitiveActionChallenges: number;
  sensitiveActionAuthorizations: number;
  emailChangeRequests: number;
}> {
  const [signupRequests, oauthFlows, authChallenges, accountRestorationTickets, sessions, rateLimits, sensitiveActionChallenges, sensitiveActionAuthorizations, emailChangeRequests] = await db.batch([
    db.prepare(
      `DELETE FROM signup_requests
       WHERE expires_at <= ?
          OR email IN (SELECT email FROM users WHERE status <> 'active')`,
    ).bind(current),
    db.prepare("DELETE FROM oauth_flows WHERE expires_at <= ?").bind(current),
    db.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(current),
    db.prepare(
      "DELETE FROM account_restoration_tickets WHERE expires_at <= ? OR consumed_at IS NOT NULL",
    ).bind(current),
    db.prepare("DELETE FROM sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL").bind(current),
    db.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(current),
    db.prepare("DELETE FROM sensitive_action_challenges WHERE expires_at <= ?").bind(current),
    db.prepare("DELETE FROM sensitive_action_authorizations WHERE expires_at <= ?").bind(current),
    db.prepare("DELETE FROM email_change_requests WHERE expires_at <= ? AND consumed_at IS NULL").bind(current),
  ]);
  let rememberedBrowsers = 0;
  try {
    rememberedBrowsers = (await db.prepare("DELETE FROM remembered_browsers WHERE expires_at <= ?").bind(current).run()).meta.changes;
  } catch (error) {
    if (!isMissingRememberedBrowsersTable(error)) throw error;
  }
  return {
    signupRequests: signupRequests?.meta.changes ?? 0,
    oauthFlows: oauthFlows?.meta.changes ?? 0,
    authChallenges: authChallenges?.meta.changes ?? 0,
    accountRestorationTickets: accountRestorationTickets?.meta.changes ?? 0,
    sessions: sessions?.meta.changes ?? 0,
    rememberedBrowsers,
    rateLimits: rateLimits!.meta.changes,
    sensitiveActionChallenges: sensitiveActionChallenges!.meta.changes,
    sensitiveActionAuthorizations: sensitiveActionAuthorizations!.meta.changes,
    emailChangeRequests: emailChangeRequests!.meta.changes,
  };
}

export async function purgeExpiredEmailLoginLinks(db: D1Database, current = Date.now()): Promise<number> {
  const result = await db.prepare("DELETE FROM email_login_links WHERE expires_at <= ?").bind(current).run();
  return result.meta.changes;
}
