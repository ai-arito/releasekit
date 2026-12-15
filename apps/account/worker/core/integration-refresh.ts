import { now, randomToken, sha256 } from "./crypto";
import { ApiError } from "./http";
import type { verifyIntegrationClient } from "./integration-access";

type IntegrationClient = Awaited<ReturnType<typeof verifyIntegrationClient>>;

export type UserIntegrationTokens = {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
};

const REFRESH_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000;

function liveGrantPredicate(alias: "authorization" | "family"): string {
  return `EXISTS (
    SELECT 1 FROM circle_integrations integration
    JOIN circles circle ON circle.id = integration.circle_id AND circle.status = 'active'
    JOIN circle_entitlements entitlement ON entitlement.circle_id = integration.circle_id
    JOIN circle_integration_credentials credential ON credential.integration_id = integration.id
    JOIN circle_integration_user_grants user_grant
      ON user_grant.integration_id = integration.id AND user_grant.revoked_at IS NULL
    JOIN users user ON user.id = user_grant.user_id AND user.status = 'active'
    WHERE integration.id = ${alias}.integration_id
      AND user_grant.id = ${alias}.grant_id AND user_grant.user_id = ${alias}.user_id
      AND integration.mode = 'user_authorized' AND integration.status = 'active'
      AND entitlement.external_integrations_enabled = 1 AND credential.secret_hash = ?
      AND (
        (integration.member_only = 0 AND user_grant.member_only = 0)
        OR EXISTS (
          SELECT 1 FROM circle_members membership
          WHERE membership.circle_id = integration.circle_id AND membership.user_id = user.id
        )
      )
  )`;
}

async function candidateTokens(expiresAt: number, current: number) {
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  const expiresIn = Math.min(3_600, Math.floor((expiresAt - current) / 1_000));
  if (expiresIn <= 0) throw invalidRefresh();
  const [accessHash, refreshHash] = await Promise.all([sha256(accessToken), sha256(refreshToken)]);
  return {
    tokens: { accessToken, refreshToken, expiresIn, refreshExpiresIn: Math.floor((expiresAt - current) / 1_000) },
    accessHash, refreshHash,
  };
}

export async function exchangeIntegrationCode(
  db: D1Database,
  client: IntegrationClient,
  input: { codeHash: string; grantId: string; userId: string },
): Promise<UserIntegrationTokens> {
  const current = now();
  const expiresAt = current + REFRESH_LIFETIME_MS;
  const familyId = crypto.randomUUID();
  const candidate = await candidateTokens(expiresAt, current);
  const results = await db.batch([
    db.prepare(
      `UPDATE circle_integration_authorization_codes AS authorization SET used_at = ?
       WHERE code_hash = ? AND integration_id = ? AND grant_id = ? AND user_id = ?
         AND used_at IS NULL AND expires_at > ? AND ${liveGrantPredicate("authorization")}`,
    ).bind(current, input.codeHash, client.id, input.grantId, input.userId, current, client.secret_hash),
    db.prepare(
      `INSERT INTO circle_integration_refresh_families
        (id, integration_id, grant_id, user_id, credential_hash, created_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(familyId, client.id, input.grantId, input.userId, client.secret_hash, current, expiresAt),
    db.prepare(
      `INSERT INTO circle_integration_refresh_tokens (token_hash, family_id, created_at)
       SELECT ?, ?, ? WHERE changes() = 1`,
    ).bind(candidate.refreshHash, familyId, current),
    db.prepare(
      `INSERT INTO circle_integration_tokens
        (token_hash, integration_id, grant_id, user_id, created_at, expires_at, refresh_family_id)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(candidate.accessHash, client.id, input.grantId, input.userId,
      current, current + candidate.tokens.expiresIn * 1_000, familyId),
  ]);
  if (results.length !== 4 || results.some((result) => result.meta.changes !== 1)) {
    throw new ApiError(400, "INVALID_AUTHORIZATION_CODE", "認可コードまたは現在の許可を確認してください。");
  }
  return candidate.tokens;
}

export async function refreshIntegrationTokens(
  db: D1Database,
  client: IntegrationClient,
  rawRefreshToken: string,
): Promise<UserIntegrationTokens> {
  const tokenHash = await sha256(rawRefreshToken);
  const token = await db.prepare(
    `SELECT token.used_at, family.id, family.grant_id, family.user_id,
            family.credential_hash, family.expires_at, family.revoked_at
     FROM circle_integration_refresh_tokens token
     JOIN circle_integration_refresh_families family ON family.id = token.family_id
     WHERE token.token_hash = ? AND family.integration_id = ?`,
  ).bind(tokenHash, client.id).first<{
    used_at: number | null; id: string; grant_id: string; user_id: string;
    credential_hash: string; expires_at: number; revoked_at: number | null;
  }>();
  const current = now();
  if (!token || token.revoked_at !== null || token.expires_at <= current || token.credential_hash !== client.secret_hash) {
    throw invalidRefresh();
  }
  if (token.used_at !== null) {
    await revokeReplayedFamily(db, client.id, tokenHash, current);
    throw invalidRefresh();
  }
  const candidate = await candidateTokens(token.expires_at, current);
  const results = await db.batch([
    db.prepare(
      `UPDATE circle_integration_refresh_tokens SET used_at = ?
       WHERE token_hash = ? AND used_at IS NULL AND EXISTS (
         SELECT 1 FROM circle_integration_refresh_families family
         WHERE family.id = circle_integration_refresh_tokens.family_id AND family.integration_id = ?
           AND family.revoked_at IS NULL AND family.expires_at > ? AND family.credential_hash = ?
           AND ${liveGrantPredicate("family")}
       )`,
    ).bind(current, tokenHash, client.id, current, client.secret_hash, client.secret_hash),
    db.prepare(
      `INSERT INTO circle_integration_refresh_tokens (token_hash, family_id, created_at)
       SELECT ?, ?, ? WHERE changes() = 1`,
    ).bind(candidate.refreshHash, token.id, current),
    db.prepare(
      `INSERT INTO circle_integration_tokens
        (token_hash, integration_id, grant_id, user_id, created_at, expires_at, refresh_family_id)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(candidate.accessHash, client.id, token.grant_id, token.user_id,
      current, current + candidate.tokens.expiresIn * 1_000, token.id),
  ]);
  if (results.length !== 3 || results.some((result) => result.meta.changes !== 1)) {
    await revokeReplayedFamily(db, client.id, tokenHash, current);
    throw invalidRefresh();
  }
  return candidate.tokens;
}

async function revokeReplayedFamily(db: D1Database, integrationId: string, tokenHash: string, current: number): Promise<void> {
  await db.prepare(
    `UPDATE circle_integration_refresh_families SET revoked_at = ?
     WHERE integration_id = ? AND revoked_at IS NULL AND id IN (
       SELECT family_id FROM circle_integration_refresh_tokens WHERE token_hash = ? AND used_at IS NOT NULL
     )`,
  ).bind(current, integrationId, tokenHash).run();
}

function invalidRefresh(): ApiError {
  return new ApiError(400, "INVALID_REFRESH_TOKEN", "更新用トークンまたは現在の許可を確認して、再認証してください。");
}
