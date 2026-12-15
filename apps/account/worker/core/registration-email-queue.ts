import { z } from "zod";
import type { Bindings } from "../types";
import { now } from "./crypto";
import { adjustDailyBudget, positiveIntegerEnv, reserveDailyBudget } from "./db";
import { sendInvitationEmail, sendRegistrationEmail } from "./email";
import { ApiError } from "./http";
import { invitationGrantGroups, invitationGrantLines } from "./invitation-grants";

export const registrationEmailDeadLetterQueueName = "releasekit-registration-email-dlq";

export const registrationEmailJobSchema = z.object({
  type: z.literal("registration"),
  requestId: z.uuid(),
  email: z.email().max(254),
  displayName: z.string().min(1).max(254),
  verifyUrl: z.url().max(2_048),
}).strict();

export const invitationEmailJobSchema = z.object({
  type: z.literal("invitation"),
  invitationId: z.uuid(),
  email: z.email().max(254),
  circleName: z.string().min(1).max(100),
  inviterName: z.string().min(1).max(254),
  invitationUrl: z.url().max(2_048),
  expiresAt: z.number().int().nullable(),
}).strict();

export const emailQueueJobSchema = z.discriminatedUnion("type", [
  registrationEmailJobSchema,
  invitationEmailJobSchema,
]);

export type RegistrationEmailJob = z.infer<typeof registrationEmailJobSchema>;
export type InvitationEmailJob = z.infer<typeof invitationEmailJobSchema>;
export type EmailQueueJob = z.infer<typeof emailQueueJobSchema>;
type EmailDeliveryStatus = "queued" | "sending" | "retrying" | "sent" | "failed";
export type RegistrationEmailDeliveryStatus = EmailDeliveryStatus | "not_required";

type RegistrationEmailDeliveryRow = {
  email_delivery_status: RegistrationEmailDeliveryStatus;
  email_delivery_updated_at: number | null;
  expires_at: number;
};

type QueueDecision =
  | { action: "ack" }
  | { action: "retry"; delaySeconds: number };

const permanentEmailErrorCodes = new Set([
  "E_VALIDATION_ERROR",
  "E_FIELD_MISSING",
  "E_TOO_MANY_RECIPIENTS",
  "E_TOO_MANY_ATTACHMENTS",
  "E_SENDER_NOT_VERIFIED",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_SUPPRESSED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_CONTENT_TOO_LARGE",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_HEADER_NOT_ALLOWED",
  "E_HEADER_USE_API_FIELD",
  "E_HEADER_VALUE_INVALID",
  "E_HEADER_VALUE_TOO_LONG",
  "E_HEADER_NAME_INVALID",
  "E_HEADERS_TOO_LARGE",
  "E_HEADERS_TOO_MANY",
]);

function emailErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function retryDelay(attempts: number): number {
  return Math.min(30 * (2 ** Math.max(0, attempts - 1)), 5 * 60);
}

async function deliveryRow(env: Bindings, requestId: string): Promise<RegistrationEmailDeliveryRow | null> {
  return env.DB.prepare(
    `SELECT email_delivery_status, email_delivery_updated_at, expires_at
     FROM signup_requests
     WHERE id = ?`,
  ).bind(requestId).first<RegistrationEmailDeliveryRow>();
}

async function processRegistrationEmail(
  env: Bindings,
  job: RegistrationEmailJob,
  attempts: number,
): Promise<QueueDecision> {
  const current = now();
  const delivery = await deliveryRow(env, job.requestId);
  if (!delivery
    || delivery.email_delivery_status === "sent"
    || delivery.email_delivery_status === "failed"
    || delivery.email_delivery_status === "not_required") {
    return { action: "ack" };
  }
  if (delivery.expires_at <= current) {
    await env.DB.prepare(
      `UPDATE signup_requests
       SET email_delivery_status = 'failed', email_delivery_updated_at = ?
       WHERE id = ? AND email_delivery_status NOT IN ('sent', 'not_required')`,
    ).bind(current, job.requestId).run();
    return { action: "ack" };
  }

  const staleBefore = current - 2 * 60_000;
  const claim = await env.DB.prepare(
    `UPDATE signup_requests
     SET email_delivery_status = 'sending', email_delivery_updated_at = ?,
         email_delivery_attempts = MAX(email_delivery_attempts, ?)
     WHERE id = ?
       AND (
         email_delivery_status IN ('queued', 'retrying')
         OR (email_delivery_status = 'sending' AND email_delivery_updated_at <= ?)
       )`,
  ).bind(current, attempts, job.requestId, staleBefore).run();
  if (claim.meta.changes !== 1) return { action: "retry", delaySeconds: 30 };

  try {
    await sendRegistrationEmail(env, job.email, job.verifyUrl);
    const sentAt = now();
    await env.DB.prepare(
      `UPDATE signup_requests
       SET email_delivery_status = 'sent', email_delivery_updated_at = ?, email_sent_at = ?
       WHERE id = ?`,
    ).bind(sentAt, sentAt, job.requestId).run();
    console.log(JSON.stringify({
      event: "registration_email_sent",
      requestId: job.requestId,
      attempts,
    }));
    return { action: "ack" };
  } catch (error) {
    const code = emailErrorCode(error);
    const isPermanent = code !== null && permanentEmailErrorCodes.has(code);
    const nextStatus: EmailDeliveryStatus = isPermanent ? "failed" : "retrying";
    await env.DB.prepare(
      `UPDATE signup_requests
       SET email_delivery_status = ?, email_delivery_updated_at = ?
       WHERE id = ?`,
    ).bind(nextStatus, now(), job.requestId).run();
    console.error(JSON.stringify({
      event: "registration_email_send_failed",
      requestId: job.requestId,
      attempts,
      code: code ?? "UNKNOWN",
      retryable: !isPermanent,
    }));
    return isPermanent
      ? { action: "ack" }
      : { action: "retry", delaySeconds: retryDelay(attempts) };
  }
}

type InvitationEmailDeliveryRow = {
  circle_id: string;
  role: "admin" | "member";
  permission_group_id: string | null;
  target_email: string | null;
  email_delivery_status: EmailDeliveryStatus | null;
  email_delivery_updated_at: number | null;
  revoked_at: number | null;
};

async function processInvitationEmail(
  env: Bindings,
  job: InvitationEmailJob,
  attempts: number,
): Promise<QueueDecision> {
  const delivery = await env.DB.prepare(
    `SELECT circle_id, role, permission_group_id, target_email, email_delivery_status, email_delivery_updated_at, revoked_at
     FROM invitations
     WHERE id = ?`,
  ).bind(job.invitationId).first<InvitationEmailDeliveryRow>();
  if (!delivery
    || delivery.revoked_at !== null
    || delivery.target_email !== job.email
    || delivery.email_delivery_status === null
    || delivery.email_delivery_status === "sent"
    || delivery.email_delivery_status === "failed") {
    return { action: "ack" };
  }

  const current = now();
  const staleBefore = current - 2 * 60_000;
  const claim = await env.DB.prepare(
    `UPDATE invitations
     SET email_delivery_status = 'sending', email_delivery_updated_at = ?,
         email_delivery_attempts = MAX(email_delivery_attempts, ?)
     WHERE id = ?
       AND revoked_at IS NULL
       AND (
         email_delivery_status IN ('queued', 'retrying')
         OR (email_delivery_status = 'sending' AND email_delivery_updated_at <= ?)
       )`,
  ).bind(current, attempts, job.invitationId, staleBefore).run();
  if (claim.meta.changes !== 1) return { action: "retry", delaySeconds: 30 };

  try {
    const groups = await invitationGrantGroups(env.DB, delivery.circle_id, delivery.permission_group_id);
    await sendInvitationEmail(env, {
      to: job.email,
      circleName: job.circleName,
      inviterName: job.inviterName,
      url: job.invitationUrl,
      expiresAt: job.expiresAt,
      grantLines: invitationGrantLines(delivery.role, groups),
    });
    const sentAt = now();
    await env.DB.prepare(
      `UPDATE invitations
       SET email_delivery_status = 'sent', email_delivery_updated_at = ?, email_sent_at = ?
       WHERE id = ?`,
    ).bind(sentAt, sentAt, job.invitationId).run();
    console.log(JSON.stringify({
      event: "invitation_email_sent",
      invitationId: job.invitationId,
      attempts,
    }));
    return { action: "ack" };
  } catch (error) {
    const code = emailErrorCode(error);
    const isPermanent = code !== null && permanentEmailErrorCodes.has(code);
    const nextStatus: EmailDeliveryStatus = isPermanent ? "failed" : "retrying";
    await env.DB.prepare(
      `UPDATE invitations
       SET email_delivery_status = ?, email_delivery_updated_at = ?
       WHERE id = ?`,
    ).bind(nextStatus, now(), job.invitationId).run();
    console.error(JSON.stringify({
      event: "invitation_email_send_failed",
      invitationId: job.invitationId,
      attempts,
      code: code ?? "UNKNOWN",
      retryable: !isPermanent,
    }));
    return isPermanent
      ? { action: "ack" }
      : { action: "retry", delaySeconds: retryDelay(attempts) };
  }
}

async function processDeadLetter(env: Bindings, job: EmailQueueJob): Promise<QueueDecision> {
  if (job.type === "registration") {
    await env.DB.prepare(
      `UPDATE signup_requests
       SET email_delivery_status = 'failed', email_delivery_updated_at = ?
       WHERE id = ? AND email_delivery_status NOT IN ('sent', 'not_required')`,
    ).bind(now(), job.requestId).run();
  } else {
    await env.DB.prepare(
      `UPDATE invitations
       SET email_delivery_status = 'failed', email_delivery_updated_at = ?
       WHERE id = ? AND email_delivery_status != 'sent'`,
    ).bind(now(), job.invitationId).run();
  }
  console.error(JSON.stringify({
    event: `${job.type}_email_dead_lettered`,
    ...(job.type === "registration" ? { requestId: job.requestId } : { invitationId: job.invitationId }),
  }));
  return { action: "ack" };
}

async function reserveRegistrationEmailQueueBudget(env: Bindings, count: number): Promise<number> {
  if (count <= 0) return now();
  const limit = positiveIntegerEnv(env.DAILY_REGISTRATION_EMAIL_LIMIT, "DAILY_REGISTRATION_EMAIL_LIMIT");
  const current = now();
  if (!await reserveDailyBudget(env.DB, "reg_email_queue", count, limit, current)) {
    throw new ApiError(
      429,
      "EMAIL_DAILY_LIMIT_EXCEEDED",
      "本日のメール送信上限に達しました。しばらくしてから、もう一度お試しください。",
      undefined,
      { "Retry-After": "3600" },
    );
  }
  return current;
}

export async function enqueueRegistrationEmail(env: Bindings, job: RegistrationEmailJob): Promise<void> {
  const reservedAt = await reserveRegistrationEmailQueueBudget(env, 1);
  try {
    await env.REGISTRATION_EMAIL_QUEUE.send(job, { contentType: "json" });
  } catch (error) {
    await adjustDailyBudget(env.DB, "reg_email_queue", -1, reservedAt).catch(() => {});
    throw error;
  }
}

export async function enqueueInvitationEmails(
  env: Bindings,
  jobs: readonly InvitationEmailJob[],
): Promise<void> {
  if (jobs.length === 0) return;
  const reservedAt = await reserveRegistrationEmailQueueBudget(env, jobs.length);
  try {
    await env.REGISTRATION_EMAIL_QUEUE.sendBatch(jobs.map((body) => ({ body, contentType: "json" })));
  } catch (error) {
    await adjustDailyBudget(env.DB, "reg_email_queue", -jobs.length, reservedAt).catch(() => {});
    throw error;
  }
}

export async function handleRegistrationEmailQueue(
  batch: MessageBatch<EmailQueueJob>,
  env: Bindings,
): Promise<void> {
  const isDeadLetterQueue = batch.queue === registrationEmailDeadLetterQueueName;
  await Promise.all(batch.messages.map(async (message) => {
    const parsed = emailQueueJobSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error(JSON.stringify({
        event: "email_queue_job_invalid",
        queue: batch.queue,
        messageId: message.id,
      }));
      message.ack();
      return;
    }

    try {
      const decision = isDeadLetterQueue
        ? await processDeadLetter(env, parsed.data)
        : parsed.data.type === "registration"
          ? await processRegistrationEmail(env, parsed.data, message.attempts)
          : await processInvitationEmail(env, parsed.data, message.attempts);
      if (decision.action === "ack") message.ack();
      else message.retry({ delaySeconds: decision.delaySeconds });
    } catch (error) {
      console.error(JSON.stringify({
        event: "email_queue_consumer_failed",
        queue: batch.queue,
        ...(parsed.data.type === "registration"
          ? { requestId: parsed.data.requestId }
          : { invitationId: parsed.data.invitationId }),
        attempts: message.attempts,
        error: error instanceof Error ? error.message : String(error),
      }));
      message.retry({ delaySeconds: retryDelay(message.attempts) });
    }
  }));
}
