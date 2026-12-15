import { serveMediaObject } from "../core/media";
import { invitationPermissionGroupIds } from "../core/permissions";
import { Hono } from "hono";
import { versionedMediaUrl } from "../../shared/media";
import type { AppEnv } from "../types";
import { requireAuth, resolveSession } from "../core/auth";
import { audit } from "../core/db";
import { now, sha256 } from "../core/crypto";
import { ApiError, jsonData } from "../core/http";
import { isInvitationToken } from "../core/invitations";
import { invitationGrantGroups } from "../core/invitation-grants";

const invitations = new Hono<AppEnv>();

type InvitationDetails = {
  id: string;
  circle_id: string;
  circle_name: string;
  circle_icon_key: string | null;
  circle_updated_at: number;
  target_email: string | null;
  role: "admin" | "member";
  permission_group_id: string | null;
  permission_group_name: string | null;
  max_uses: number | null;
  use_count: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
  inviter_name: string;
  seat_limit: number | null;
  member_count: number;
};

type InvitationSource =
  | { kind: "token"; token: string }
  | { kind: "pending"; invitationId: string };

async function detailsFor(c: import("hono").Context<AppEnv>, source: InvitationSource): Promise<InvitationDetails> {
  const row = await c.env.DB.prepare(
    `SELECT i.id, i.circle_id, c.name AS circle_name, c.icon_key AS circle_icon_key,
            c.updated_at AS circle_updated_at,
            i.target_email, i.role, i.permission_group_id, g.name AS permission_group_name,
            i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, u.display_name AS inviter_name,
            entitlement.seat_limit,
            (SELECT COUNT(*)
             FROM circle_members member
             JOIN users member_user ON member_user.id = member.user_id
             WHERE member.circle_id = i.circle_id AND member_user.status = 'active') AS member_count
     FROM invitations i
     JOIN circles c ON c.id = i.circle_id
     JOIN circle_entitlements entitlement ON entitlement.circle_id = i.circle_id
     JOIN users u ON u.id = i.created_by
     LEFT JOIN permission_groups g ON g.id = i.permission_group_id
     WHERE ${source.kind === "token" ? "i.token_hash" : "i.id"} = ? AND c.status = 'active'`,
  ).bind(source.kind === "token" ? await sha256(source.token) : source.invitationId).first<InvitationDetails>();
  if (!row && source.kind === "token") {
    const replaced = await c.env.DB.prepare(
      `SELECT 1 AS present
       FROM invitation_replaced_tokens replaced
       JOIN invitations i ON i.id = replaced.invitation_id
       JOIN circles c ON c.id = i.circle_id AND c.status = 'active'
       WHERE replaced.token_hash = ?`,
    ).bind(await sha256(source.token)).first<{ present: number }>();
    if (replaced) {
      throw new ApiError(
        410,
        "INVITATION_REPLACED",
        "この招待URLは、招待メールの送り直しで新しいものに変わりました。いちばん新しい招待メールのリンクを開いてください。",
      );
    }
  }
  if (!row) throw new ApiError(404, "INVITATION_NOT_FOUND", "招待が見つかりません。");
  return row;
}

function tokenSource(token: string, notFoundCode: string, notFoundMessage: string): InvitationSource {
  if (!isInvitationToken(token)) throw new ApiError(404, notFoundCode, notFoundMessage);
  return { kind: "token", token };
}

async function pendingSource(c: import("hono").Context<AppEnv>, notFoundCode: string, notFoundMessage: string): Promise<InvitationSource> {
  const row = await c.env.DB.prepare("SELECT pending_invitation_id FROM sessions WHERE id = ?")
    .bind(c.get("session").id)
    .first<{ pending_invitation_id: string | null }>();
  if (!row?.pending_invitation_id) throw new ApiError(404, notFoundCode, notFoundMessage);
  return { kind: "pending", invitationId: row.pending_invitation_id };
}

function visibleTargetEmail(targetEmail: string | null, viewerEmail: string | null): string | null {
  if (targetEmail === null) return null;
  if (viewerEmail !== null && viewerEmail.toLowerCase() === targetEmail.toLowerCase()) return targetEmail;
  const at = targetEmail.lastIndexOf("@");
  return `${targetEmail.slice(0, Math.min(1, at))}***${targetEmail.slice(at)}`;
}

function unavailableReason(
  invitation: InvitationDetails,
  email: string | null,
  allowedDomains: string[],
  departedAt: number | null,
): string | null {
  if (invitation.revoked_at !== null) return "revoked";
  if (invitation.expires_at !== null && invitation.expires_at <= now()) return "expired";
  if (invitation.max_uses !== null && invitation.use_count >= invitation.max_uses) {
    return invitation.max_uses === 1 ? "used" : "usage_limit_reached";
  }
  if (departedAt !== null && invitation.created_at <= departedAt) return "created_before_departure";
  if (email && invitation.target_email && email.toLowerCase() !== invitation.target_email.toLowerCase()) return "email_mismatch";
  if (email && allowedDomains.length > 0) {
    const domain = email.split("@")[1];
    if (!domain || !allowedDomains.includes(domain.toLowerCase())) return "email_domain_mismatch";
  }
  if (invitation.seat_limit !== null && invitation.member_count >= invitation.seat_limit) {
    return "seat_limit_reached";
  }
  return null;
}

function canViewInvitationIcon(invitation: InvitationDetails, email: string | null): boolean {
  return unavailableReason(invitation, email, [], null) === null;
}

async function departedAtFor(db: D1Database, circleId: string, userId: string): Promise<number | null> {
  const row = await db.prepare("SELECT departed_at FROM circle_member_departures WHERE circle_id = ? AND user_id = ?")
    .bind(circleId, userId).first<{ departed_at: number }>();
  return row?.departed_at ?? null;
}

const REDACTED_UNAVAILABLE_REASONS = new Set(["revoked", "expired", "used", "usage_limit_reached"]);

async function previewResponse(
  c: import("hono").Context<AppEnv>,
  source: InvitationSource,
  active: { user: { id: string; email: string } } | null,
): Promise<Response> {
  const invitation = await detailsFor(c, source);
  const alreadyMember = active
    ? await c.env.DB.prepare("SELECT 1 AS present FROM circle_members WHERE circle_id = ? AND user_id = ?")
      .bind(invitation.circle_id, active.user.id).first<{ present: number }>()
    : null;
  const terminalReason = unavailableReason(invitation, null, [], null);
  if (!alreadyMember && terminalReason !== null && REDACTED_UNAVAILABLE_REASONS.has(terminalReason)) {
    return jsonData(c, {
      circle: null,
      inviterName: null,
      role: null,
      permissionGroup: null,
      grantGroups: [],
      targetEmail: null,
      viewerEmail: active?.user.email ?? null,
      allowedEmailDomains: [],
      expiresAt: null,
      remainingUses: null,
      authenticated: Boolean(active),
      alreadyMember: false,
      canAccept: false,
      unavailableReason: terminalReason,
    });
  }
  const [domains, departedAt, grantGroups] = await Promise.all([
    c.env.DB.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ?")
      .bind(invitation.circle_id).all<{ domain: string }>(),
    active ? departedAtFor(c.env.DB, invitation.circle_id, active.user.id) : Promise.resolve(null),
    invitationGrantGroups(c.env.DB, invitation.circle_id, invitation.permission_group_id),
  ]);
  const reason = unavailableReason(invitation, active?.user.email ?? null, domains.results.map((row) => row.domain), departedAt);
  const iconUrl = invitation.circle_icon_key
    ? versionedMediaUrl(
      alreadyMember
        ? `/api/v1/circles/${invitation.circle_id}/icon`
        : source.kind === "token"
          ? `/api/v1/invitations/${encodeURIComponent(source.token)}/icon`
          : "/api/v1/invitations/pending/icon",
      invitation.circle_updated_at,
    )
    : null;
  return jsonData(c, {
    circle: {
      id: invitation.circle_id,
      name: invitation.circle_name,
      iconUrl: alreadyMember || canViewInvitationIcon(invitation, active?.user.email ?? null) ? iconUrl : null,
    },
    inviterName: invitation.inviter_name,
    role: invitation.role,
    permissionGroup: invitation.permission_group_id
      ? { id: invitation.permission_group_id, name: invitation.permission_group_name }
      : null,
    grantGroups,
    targetEmail: visibleTargetEmail(invitation.target_email, active?.user.email ?? null),
    viewerEmail: active?.user.email ?? null,
    allowedEmailDomains: domains.results.map((row) => row.domain),
    expiresAt: invitation.expires_at,
    remainingUses: invitation.max_uses === null ? null : Math.max(0, invitation.max_uses - invitation.use_count),
    authenticated: Boolean(active),
    alreadyMember: Boolean(alreadyMember),
    canAccept: Boolean(active) && !alreadyMember && reason === null,
    unavailableReason: alreadyMember ? "already_member" : reason,
  });
}

async function iconResponse(
  c: import("hono").Context<AppEnv>,
  source: InvitationSource,
  viewerEmail: string | null,
): Promise<Response> {
  const invitation = await detailsFor(c, source);
  if (!canViewInvitationIcon(invitation, viewerEmail) || !invitation.circle_icon_key) {
    throw new ApiError(404, "ICON_NOT_FOUND", "アイコンがありません。");
  }
  return serveMediaObject(c, invitation.circle_icon_key, { cacheControl: "private, no-store", missingCode: "ICON_NOT_FOUND", missingMessage: "アイコンがありません。" });
}

async function acceptInvitation(c: import("hono").Context<AppEnv>, source: InvitationSource): Promise<Response> {
  const user = c.get("user");
  const invitation = await detailsFor(c, source);
  const [domains, departedAt] = await Promise.all([
    c.env.DB.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ?")
      .bind(invitation.circle_id).all<{ domain: string }>(),
    departedAtFor(c.env.DB, invitation.circle_id, user.id),
  ]);
  const reason = unavailableReason(invitation, user.email, domains.results.map((row) => row.domain), departedAt);
  if (reason) {
    const messages: Record<string, string> = {
      revoked: "この招待は無効化されています。",
      expired: "この招待は期限切れです。",
      used: "この招待はすでに使われています。",
      usage_limit_reached: "この招待は利用上限に達しています。",
      created_before_departure: "このサークルから抜けたあとは、以前の招待では参加できません。新しい招待を受け取ってください。",
      email_mismatch: "招待先のメールアドレスと一致しません。",
      email_domain_mismatch: "メールアドレスが参加条件に一致しません。",
      seat_limit_reached: "サークルの席数上限に達しています。",
    };
    throw new ApiError(409, "INVITATION_UNAVAILABLE", messages[reason] ?? "この招待は利用できません。", { reason });
  }
  const alreadyMember = await c.env.DB.prepare("SELECT 1 AS present FROM circle_members WHERE circle_id = ? AND user_id = ?")
    .bind(invitation.circle_id, user.id).first<{ present: number }>();
  if (alreadyMember) throw new ApiError(409, "ALREADY_MEMBER", "すでにこのサークルへ参加しています。");
  const groupIds = await invitationPermissionGroupIds(c.env.DB, invitation.circle_id, invitation.permission_group_id);
  const current = now();
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      "INSERT INTO invitation_redemptions (invitation_id, user_id, redeemed_at) VALUES (?, ?, ?)",
    ).bind(invitation.id, user.id, current),
    c.env.DB.prepare(
      "INSERT INTO circle_members (circle_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
    ).bind(invitation.circle_id, user.id, invitation.role, current),
  ];
  for (const groupId of groupIds) {
    statements.push(c.env.DB.prepare(
      `INSERT INTO member_permission_groups (circle_id, user_id, group_id, assigned_at)
       VALUES (?, ?, ?, ?)`,
    ).bind(invitation.circle_id, user.id, groupId, current));
  }
  if (source.kind === "pending") {
    statements.push(c.env.DB.prepare("UPDATE sessions SET pending_invitation_id = NULL WHERE id = ?")
      .bind(c.get("session").id));
  }
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("INVITATION_CREATED_BEFORE_DEPARTURE")) {
      throw new ApiError(409, "INVITATION_UNAVAILABLE", "このサークルから抜けたあとは、以前の招待では参加できません。新しい招待を受け取ってください。", {
        reason: "created_before_departure",
      });
    }
    if (message.includes("INVITATION_UNAVAILABLE")) {
      throw new ApiError(409, "INVITATION_UNAVAILABLE", "この招待は利用できなくなりました。");
    }
    if (message.includes("SEAT_LIMIT_REACHED")) {
      throw new ApiError(409, "INVITATION_UNAVAILABLE", "サークルの席数上限に達しています。", {
        reason: "seat_limit_reached",
      });
    }
    if (message.includes("UNIQUE")) throw new ApiError(409, "ALREADY_MEMBER", "すでにこのサークルへ参加しています。");
    throw error;
  }
  await audit(c.env.DB, {
    actorUserId: user.id,
    circleId: invitation.circle_id,
    action: "invitation.accepted",
    targetType: "invitation",
    targetId: invitation.id,
  });
  return jsonData(c, { accepted: true, circleId: invitation.circle_id }, 201);
}

const invitationNotFound = ["INVITATION_NOT_FOUND", "招待が見つかりません。"] as const;

invitations.get("/pending", requireAuth, async (c) => {
  const source = await pendingSource(c, ...invitationNotFound);
  return previewResponse(c, source, { user: c.get("user") });
});

invitations.get("/pending/icon", requireAuth, async (c) => {
  const source = await pendingSource(c, "ICON_NOT_FOUND", "アイコンがありません。");
  return iconResponse(c, source, c.get("user").email);
});

invitations.post("/pending/accept", requireAuth, async (c) => {
  return acceptInvitation(c, await pendingSource(c, ...invitationNotFound));
});

invitations.get("/:token", async (c) => {
  const source = tokenSource(c.req.param("token"), ...invitationNotFound);
  return previewResponse(c, source, await resolveSession(c));
});

invitations.get("/:token/icon", async (c) => {
  const source = tokenSource(c.req.param("token"), "ICON_NOT_FOUND", "アイコンがありません。");
  const active = await resolveSession(c);
  return iconResponse(c, source, active?.user.email ?? null);
});

invitations.post("/:token/accept", requireAuth, async (c) => {
  return acceptInvitation(c, tokenSource(c.req.param("token"), ...invitationNotFound));
});

export default invitations;
