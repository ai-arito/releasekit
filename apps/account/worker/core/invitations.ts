import { z } from "zod";
import type { Bindings, CircleRole } from "../types";
import { normalizeEmail, now, randomToken, sha256 } from "./crypto";
import { auditStatements } from "./db";
import { ApiError } from "./http";
import { enqueueInvitationEmails, type InvitationEmailJob } from "./registration-email-queue";
import { consumeInvitationEmailQuota } from "./sending-limits";

export const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

export function isInvitationToken(value: string): boolean {
  return invitationTokenSchema.safeParse(value).success;
}

export async function invitationIdForToken(db: D1Database, token: string): Promise<string> {
  if (!isInvitationToken(token)) {
    throw new ApiError(422, "INVALID_INVITATION_LINK", "招待リンクが正しくありません。");
  }
  const invitation = await db.prepare(
    `SELECT invitation.id
     FROM invitations invitation
     JOIN circles circle ON circle.id = invitation.circle_id AND circle.status = 'active'
     WHERE invitation.token_hash = ?`,
  ).bind(await sha256(token)).first<{ id: string }>();
  if (!invitation) throw new ApiError(404, "INVITATION_NOT_FOUND", "招待が見つかりません。");
  return invitation.id;
}

export type InvitationRole = Exclude<CircleRole, "owner">;

export type CreatedInvitation = {
  id: string;
  targetEmail: string | null;
  invitationUrl: string;
  expiresAt: number | null;
  emailDeliveryStatus: "queued" | null;
};

export type CreateCircleInvitationsInput = {
  circleId: string;
  targetEmails: readonly (string | null)[];
  role: InvitationRole;
  permissionGroupId: string | null;
  expiresInHours: number | null;
  maxUses: number | null;
  createdBy: string;
  inviterName: string;
  auditActorUserId: string;
  auditMetadata?: Record<string, unknown>;
};

type PreparedInvitation = CreatedInvitation & {
  tokenHash: string;
  createdAt: number;
};

function invitationInsertStatements(
  env: Bindings,
  input: CreateCircleInvitationsInput,
  invitations: readonly PreparedInvitation[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < invitations.length; offset += 8) {
    const chunk = invitations.slice(offset, offset + 8);
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)").join(", ");
    const bindings = chunk.flatMap((invitation) => [
      invitation.id,
      input.circleId,
      invitation.tokenHash,
      invitation.targetEmail,
      input.role,
      input.permissionGroupId,
      input.maxUses,
      invitation.expiresAt,
      input.createdBy,
      invitation.createdAt,
      invitation.emailDeliveryStatus,
      invitation.emailDeliveryStatus === null ? null : invitation.createdAt,
    ]);
    statements.push(env.DB.prepare(
      `INSERT INTO invitations
        (id, circle_id, token_hash, target_email, role, permission_group_id, max_uses, use_count,
         expires_at, created_by, created_at, email_delivery_status, email_delivery_updated_at)
       VALUES ${placeholders}`,
    ).bind(...bindings));
  }
  return statements;
}

export type SkippedInvitationRecipient = {
  email: string;
  reason: "already_member" | "already_invited";
};

export type CreateCircleInvitationsResult = {
  invitations: CreatedInvitation[];
  skipped: SkippedInvitationRecipient[];
};

/** D1 は1つの文に100個までしか値を渡せないので、宛先を分けて調べる。 */
const RECIPIENT_LOOKUP_CHUNK = 90;

async function skippedRecipients(
  db: D1Database,
  circleId: string,
  emails: readonly string[],
  current: number,
): Promise<SkippedInvitationRecipient[]> {
  const members = new Set<string>();
  const invited = new Set<string>();
  for (let offset = 0; offset < emails.length; offset += RECIPIENT_LOOKUP_CHUNK) {
    const chunk = emails.slice(offset, offset + RECIPIENT_LOOKUP_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const [memberRows, invitationRows] = await db.batch<{ email: string }>([
      db.prepare(
        `SELECT u.email
         FROM circle_members m JOIN users u ON u.id = m.user_id
         WHERE m.circle_id = ? AND u.email IN (${placeholders})`,
      ).bind(circleId, ...chunk),
      db.prepare(
        `SELECT target_email AS email
         FROM invitations
         WHERE circle_id = ? AND target_email IN (${placeholders}) AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
           AND (max_uses IS NULL OR use_count < max_uses)`,
      ).bind(circleId, ...chunk, current),
    ]);
    for (const row of memberRows?.results ?? []) members.add(normalizeEmail(row.email));
    for (const row of invitationRows?.results ?? []) invited.add(normalizeEmail(row.email));
  }
  return emails.flatMap((email): SkippedInvitationRecipient[] => {
    if (members.has(email)) return [{ email, reason: "already_member" }];
    if (invited.has(email)) return [{ email, reason: "already_invited" }];
    return [];
  });
}

function normalizedRecipients(targetEmails: readonly (string | null)[]): Array<string | null> {
  const normalized = targetEmails.map((email) => email === null ? null : normalizeEmail(email));
  return [...new Set(normalized)];
}

export async function createCircleInvitations(
  env: Bindings,
  input: CreateCircleInvitationsInput,
): Promise<CreateCircleInvitationsResult> {
  const requested = normalizedRecipients(input.targetEmails);
  if (requested.length === 0 || requested.length > 100 || (requested.includes(null) && requested.length > 1)) {
    throw new ApiError(422, "INVALID_INVITATION_RECIPIENTS", "招待先を確認してください。");
  }
  const skipped = await skippedRecipients(
    env.DB,
    input.circleId,
    requested.filter((email): email is string => email !== null),
    now(),
  );
  const [onlySkipped] = skipped;
  if (requested.length === 1 && onlySkipped) {
    if (onlySkipped.reason === "already_member") {
      throw new ApiError(409, "ALREADY_MEMBER", `${onlySkipped.email}はすでにこのサークルのメンバーです。`, { email: onlySkipped.email });
    }
    throw new ApiError(
      409,
      "INVITATION_ALREADY_PENDING",
      `${onlySkipped.email}は招待中です。もう一度メールを送るときは、「招待中」の一覧から送り直してください。`,
      { email: onlySkipped.email },
    );
  }
  const skippedEmails = new Set(skipped.map((recipient) => recipient.email));
  const recipients = requested.filter((email) => email === null || !skippedEmails.has(email));
  if (recipients.length === 0) return { invitations: [], skipped };

  const [circle, domains, group] = await Promise.all([
    env.DB.prepare("SELECT name FROM circles WHERE id = ? AND status = 'active'")
      .bind(input.circleId).first<{ name: string }>(),
    env.DB.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ?")
      .bind(input.circleId).all<{ domain: string }>(),
    input.permissionGroupId
      ? env.DB.prepare("SELECT id FROM permission_groups WHERE id = ? AND circle_id = ?")
        .bind(input.permissionGroupId, input.circleId).first<{ id: string }>()
      : Promise.resolve(null),
  ]);
  if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (input.permissionGroupId && !group) {
    throw new ApiError(422, "INVALID_PERMISSION_GROUP", "権限グループを確認してください。");
  }

  const allowedDomains = new Set(domains.results.map((row) => row.domain));
  if (allowedDomains.size > 0) {
    const rejected = recipients.find((email) => {
      if (email === null) return false;
      const emailDomain = email.split("@")[1];
      return !emailDomain || !allowedDomains.has(emailDomain);
    });
    if (rejected) {
      throw new ApiError(422, "EMAIL_DOMAIN_NOT_ALLOWED", "参加条件に一致しないメールアドレスがあります。", {
        email: rejected,
      });
    }
  }

  await consumeInvitationEmailQuota(env.DB, {
    userId: input.createdBy,
    circleId: input.circleId,
    count: recipients.filter((email) => email !== null).length,
  });

  const current = now();
  const expiresAt = input.expiresInHours === null
    ? null
    : current + input.expiresInHours * 60 * 60_000;
  const prepared = await Promise.all(recipients.map(async (targetEmail): Promise<PreparedInvitation> => {
    const rawToken = randomToken(32);
    return {
      id: crypto.randomUUID(),
      targetEmail,
      invitationUrl: `${env.APP_ORIGIN}/invite/${encodeURIComponent(rawToken)}`,
      expiresAt,
      emailDeliveryStatus: targetEmail === null ? null : "queued",
      tokenHash: await sha256(rawToken),
      createdAt: current,
    };
  }));

  await env.DB.batch([
    ...invitationInsertStatements(env, input, prepared),
    ...auditStatements(env.DB, prepared.map((invitation) => ({
      actorUserId: input.auditActorUserId,
      circleId: input.circleId,
      action: "invitation.created",
      targetType: "invitation",
      targetId: invitation.id,
      metadata: input.auditMetadata,
    }))),
  ]);

  const emailJobs = prepared.flatMap((invitation): InvitationEmailJob[] => invitation.targetEmail === null ? [] : [{
    type: "invitation",
    invitationId: invitation.id,
    email: invitation.targetEmail,
    circleName: circle.name,
    inviterName: input.inviterName,
    invitationUrl: invitation.invitationUrl,
    expiresAt: invitation.expiresAt,
  }]);
  if (emailJobs.length > 0) {
    try {
      await enqueueInvitationEmails(env, emailJobs);
    } catch (error) {
      const failedAt = now();
      const failureStatements: D1PreparedStatement[] = [];
      for (let offset = 0; offset < prepared.length; offset += 98) {
        const ids = prepared.slice(offset, offset + 98).map((invitation) => invitation.id);
        failureStatements.push(env.DB.prepare(
          `UPDATE invitations
           SET email_delivery_status = 'failed', email_delivery_updated_at = ?, revoked_at = ?
           WHERE id IN (${ids.map(() => "?").join(", ")}) AND email_delivery_status = 'queued'`,
        ).bind(failedAt, failedAt, ...ids));
      }
      await env.DB.batch(failureStatements);
      console.error(JSON.stringify({
        event: "invitation_email_enqueue_failed",
        circleId: input.circleId,
        invitationIds: prepared.map((invitation) => invitation.id),
        error: error instanceof Error ? error.message : String(error),
      }));
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "EMAIL_QUEUE_UNAVAILABLE", "招待メールを受け付けられませんでした。しばらくしてから、もう一度お試しください。");
    }
  }

  return {
    invitations: prepared.map(({ tokenHash: _tokenHash, createdAt: _createdAt, ...invitation }) => invitation),
    skipped,
  };
}

export async function resendCircleInvitationEmail(
  env: Bindings,
  input: { circleId: string; invitationId: string; senderUserId: string; senderName: string },
): Promise<{ id: string; emailDeliveryStatus: "queued" }> {
  const current = now();
  const invitation = await env.DB.prepare(
    `SELECT invitation.target_email, invitation.expires_at, invitation.email_delivery_status, circle.name AS circle_name
     FROM invitations invitation
     JOIN circles circle ON circle.id = invitation.circle_id AND circle.status = 'active'
     WHERE invitation.id = ? AND invitation.circle_id = ? AND invitation.revoked_at IS NULL
       AND (invitation.expires_at IS NULL OR invitation.expires_at > ?)
       AND (invitation.max_uses IS NULL OR invitation.use_count < invitation.max_uses)`,
  ).bind(input.invitationId, input.circleId, current).first<{
    target_email: string | null; expires_at: number | null;
    email_delivery_status: "queued" | "sending" | "retrying" | "sent" | "failed" | null; circle_name: string;
  }>();
  if (!invitation) throw new ApiError(404, "INVITATION_NOT_FOUND", "招待が見つかりません。");
  if (invitation.target_email === null) {
    throw new ApiError(409, "INVITATION_HAS_NO_EMAIL", "リンクのみの招待にはメールを送れません。");
  }
  if (invitation.email_delivery_status !== "sent" && invitation.email_delivery_status !== "failed") {
    throw new ApiError(409, "INVITATION_EMAIL_IN_PROGRESS", "招待メールを送信中です。しばらくしてから、もう一度お試しください。");
  }

  await consumeInvitationEmailQuota(env.DB, { userId: input.senderUserId, circleId: input.circleId, count: 1 });

  const rawToken = randomToken(32);
  const invitationUrl = `${env.APP_ORIGIN}/invite/${encodeURIComponent(rawToken)}`;
  const [update] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE invitations
       SET token_hash = ?, email_delivery_status = 'queued', email_delivery_updated_at = ?, email_delivery_attempts = 0
       WHERE id = ? AND circle_id = ? AND revoked_at IS NULL AND email_delivery_status IN ('sent', 'failed')
       RETURNING id`,
    ).bind(await sha256(rawToken), current, input.invitationId, input.circleId),
    ...auditStatements(env.DB, [{
      actorUserId: input.senderUserId,
      circleId: input.circleId,
      action: "invitation.email_resent",
      targetType: "invitation",
      targetId: input.invitationId,
    }]),
  ]);
  // 古いトークンを残すトリガーの書き込みも meta.changes に数えられるので、更新した招待の行そのもので確かめる。
  if (update?.results.length !== 1) {
    throw new ApiError(409, "INVITATION_EMAIL_IN_PROGRESS", "招待メールを送信中です。しばらくしてから、もう一度お試しください。");
  }

  try {
    await enqueueInvitationEmails(env, [{
      type: "invitation",
      invitationId: input.invitationId,
      email: invitation.target_email,
      circleName: invitation.circle_name,
      inviterName: input.senderName,
      invitationUrl,
      expiresAt: invitation.expires_at,
    }]);
  } catch (error) {
    await env.DB.prepare(
      `UPDATE invitations SET email_delivery_status = 'failed', email_delivery_updated_at = ?
       WHERE id = ? AND email_delivery_status = 'queued'`,
    ).bind(now(), input.invitationId).run();
    console.error(JSON.stringify({
      event: "invitation_email_enqueue_failed",
      circleId: input.circleId,
      invitationIds: [input.invitationId],
      error: error instanceof Error ? error.message : String(error),
    }));
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "EMAIL_QUEUE_UNAVAILABLE", "招待メールを受け付けられませんでした。しばらくしてから、もう一度お試しください。");
  }
  return { id: input.invitationId, emailDeliveryStatus: "queued" };
}
