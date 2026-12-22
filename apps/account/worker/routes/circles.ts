import { circleOverview } from "../core/circle-overview";
import { PAGE_SIZE } from "../../shared/list-page";
import { requestCircleDeletion, setCircleIcon, updateCircle } from "../core/circle-management";
import { readImageUpload, serveMediaObject } from "../core/media";
import { createWork, deleteWork, setWorkIcon, updateWork } from "../core/works";
import type { Context } from "hono";
import type { CircleOperationContext } from "../core/circle-operations";
import { leaveCircle, readCircleMembers, removeCircleMember, revokeCircleInvitation, updateCircleMember } from "../core/circle-members";
import { assertPermissionGroupAssignable, createPermissionGroup, deletePermissionGroup, permissionGroupFieldsSchema, updatePermissionGroup } from "../core/permission-groups";
import { Hono } from "hono";
import { z } from "zod";
import { versionedMediaUrl } from "../../shared/media";
import type { AppEnv, CircleRole } from "../types";
import { requireAuth } from "../core/auth";
import { audit } from "../core/db";
import { now } from "../core/crypto";
import { ApiError, jsonData, parseJson } from "../core/http";
import { createCircle } from "../core/circle-creation";
import { assertCircleOwnersBelowLimit } from "../core/sending-limits";
import { createCircleInvitations, resendCircleInvitationEmail } from "../core/invitations";
import { restorableCirclesStatement, type RestorableCircleRow } from "../core/restoration";
import {
  workLanguageSettingsSchema,
  workLanguagesFromRow,
} from "../core/work-languages";
import { setWorkLanguageSettings } from "../core/work-language-sync";
import {
  assertAssignablePermissions,
  assertAssignableRole,
  invitationPermissionGroupPermissions,
  permissionBatch,
  requirePermission,
  type Permission,
} from "../core/permissions";

const circles = new Hono<AppEnv>();
circles.use("*", requireAuth);

function circleOperationContext(c: Context<AppEnv>, circleId: string) {
  return { circleId, actor: { userId: c.get("user").id, auditMetadata: {}, allowedWorkIds: null } } satisfies CircleOperationContext;
}

const domain = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u);

const createCircleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  allowedEmailDomains: z.array(domain).max(20).default([]),
}).strict();

circles.get("/", async (c) => {
  const user = c.get("user");
  const rows = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.icon_key, c.created_at, c.updated_at, m.role, m.joined_at
     FROM circles c JOIN circle_members m ON m.circle_id = c.id
     WHERE m.user_id = ? AND c.status = 'active'
     ORDER BY c.name COLLATE NOCASE`,
  ).bind(user.id).all<{
    id: string; name: string; icon_key: string | null;
    created_at: number; updated_at: number; role: CircleRole; joined_at: number;
  }>();
  return jsonData(c, rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    iconUrl: row.icon_key ? versionedMediaUrl(`/api/v1/circles/${row.id}/icon`, row.updated_at) : null,
    role: row.role,
    joinedAt: row.joined_at,
    createdAt: row.created_at,
  })));
});

circles.post("/", async (c) => {
  const input = await parseJson(c, createCircleSchema);
  const user = c.get("user");
  const circleId = await createCircle(c.env.DB, user.id, input);
  return jsonData(c, { id: circleId, name: input.name }, 201);
});

circles.get("/:circleId", async (c) => {
  const circleId = c.req.param("circleId");
  const { authorization, results } = await permissionBatch(c.env.DB, c.get("user").id, circleId, [
    c.env.DB.prepare(
      `SELECT id, name, icon_key, created_at, updated_at
       FROM circles WHERE id = ? AND status = 'active'`,
    ).bind(circleId),
    c.env.DB.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ? ORDER BY domain").bind(circleId),
  ]);
  const circle = results[0]!.results[0] as {
    id: string; name: string; icon_key: string | null; created_at: number; updated_at: number;
  } | undefined;
  const domains = results[1]!.results as { domain: string }[];
  if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  return jsonData(c, {
    id: circle.id,
    name: circle.name,
    iconUrl: circle.icon_key ? versionedMediaUrl(`/api/v1/circles/${circle.id}/icon`, circle.updated_at) : null,
    role: authorization.role,
    permissions: [...authorization.permissions],
    allowedEmailDomains: domains.map((row) => row.domain),
    createdAt: circle.created_at,
    updatedAt: circle.updated_at,
  });
});

const updateCircleSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  allowedEmailDomains: z.array(domain).max(20).optional(),
}).refine((value) => Object.keys(value).length > 0);

circles.patch("/:circleId", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "circle.manage");
  const input = await parseJson(c, updateCircleSchema);
  return jsonData(c, await updateCircle(c.env, circleOperationContext(c, circleId), input));
});

const deleteCircleSchema = z.object({ confirmName: z.string().trim() }).strict();

circles.delete("/:circleId", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "circle.delete");
  const input = await parseJson(c, deleteCircleSchema);
  const circle = await c.env.DB.prepare("SELECT name FROM circles WHERE id = ? AND status = 'active'")
    .bind(circleId)
    .first<{ name: string }>();
  if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (input.confirmName !== circle.name) {
    throw new ApiError(422, "DELETE_CONFIRMATION_MISMATCH", "確認用のサークル名が一致しません。");
  }
  const result = await requestCircleDeletion(c.env, circleOperationContext(c, circleId), operation =>
    c.executionCtx.waitUntil(operation),
  );
  return jsonData(c, result);
});

circles.post("/:circleId/restore", async (c) => {
  const circleId = c.req.param("circleId");
  const user = c.get("user");
  const circle = await restorableCirclesStatement(c.env.DB, user.id, circleId).first<RestorableCircleRow>();
  if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "元に戻せるサークルが見つかりません。");
  await assertCircleOwnersBelowLimit(c.env.DB, circleId);
  const result = await c.env.DB.prepare(
    `UPDATE circles SET status = 'active', deletion_requested_at = NULL, updated_at = ?
     WHERE id = ? AND status = 'deletion_requested'`,
  ).bind(now(), circleId).run();
  if (result.meta.changes !== 1) throw new ApiError(404, "CIRCLE_NOT_FOUND", "元に戻せるサークルが見つかりません。");
  await audit(c.env.DB, { actorUserId: user.id, circleId, action: "circle.restored", targetType: "circle", targetId: circleId });
  return jsonData(c, { restored: true, circleId });
});

circles.post("/:circleId/leave", async (c) => {
  const circleId = c.req.param("circleId");
  return jsonData(c, await leaveCircle(c.env, circleOperationContext(c, circleId)));
});

circles.put("/:circleId/icon", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "circle.manage");
  const image = await readImageUpload(c);
  return jsonData(c, await setCircleIcon(c.env, circleOperationContext(c, circleId), () => image, operation => c.executionCtx.waitUntil(operation)));
});

circles.get("/:circleId/icon", async (c) => {
  const circleId = c.req.param("circleId");
  const { results } = await permissionBatch(c.env.DB, c.get("user").id, circleId, [
    c.env.DB.prepare("SELECT icon_key FROM circles WHERE id = ? AND status = 'active'")
      .bind(circleId),
  ]);
  const circle = results[0]!.results[0] as { icon_key: string | null } | undefined;
  if (!circle?.icon_key) throw new ApiError(404, "ICON_NOT_FOUND", "アイコンがありません。");
  return serveMediaObject(c, circle.icon_key, { cacheControl: "private, max-age=300", missingCode: "ICON_NOT_FOUND", missingMessage: "アイコンがありません。" });
});

function pageOffset(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ApiError(400, "INVALID_OFFSET", "ページ番号を確認してください。");
  }
  return Number(value);
}

circles.get("/:circleId/members", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "member.view");
  const offset = pageOffset(c.req.query("offset"));
  const page = await readCircleMembers(c.env, { ...circleOperationContext(c, circleId), authorization }, offset);
  return jsonData(c, offset === undefined ? page.items : page);
});

circles.get("/:circleId/members/:userId/avatar", async (c) => {
  const circleId = c.req.param("circleId");
  const { results } = await permissionBatch(c.env.DB, c.get("user").id, circleId, [
    c.env.DB.prepare(
      `SELECT u.avatar_key FROM circle_members m JOIN users u ON u.id = m.user_id
       WHERE m.circle_id = ? AND m.user_id = ? AND u.status = 'active'`,
    ).bind(circleId, c.req.param("userId")),
  ], "member.view");
  const member = results[0]!.results[0] as { avatar_key: string | null } | undefined;
  if (!member?.avatar_key) throw new ApiError(404, "AVATAR_NOT_FOUND", "プロフィール画像がありません。");
  return serveMediaObject(c, member.avatar_key, { cacheControl: "private, max-age=300", missingCode: "AVATAR_NOT_FOUND", missingMessage: "プロフィール画像がありません。" });
});

const updateMemberSchema = z.object({
  role: z.enum(["owner", "admin", "member"]).optional(),
  permissionGroupIds: z.array(z.uuid()).max(30).optional(),
}).refine((value) => value.role !== undefined || value.permissionGroupIds !== undefined);

circles.patch("/:circleId/members/:userId", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "member.manage");
  const input = await parseJson(c, updateMemberSchema);
  return jsonData(c, await updateCircleMember(c.env, { ...circleOperationContext(c, circleId), authorization }, { userId: c.req.param("userId"), ...input }));
});

circles.delete("/:circleId/members/:userId", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "member.manage");
  const userId = c.req.param("userId");
  if (userId === c.get("user").id) throw new ApiError(409, "USE_LEAVE_ENDPOINT", "自分が退出する場合は退出操作を使用してください。");
  return jsonData(c, await removeCircleMember(c.env, { ...circleOperationContext(c, circleId), authorization }, { userId }));
});

type GroupRow = {
  id: string; name: string; description: string; is_default: number; is_system: number;
  created_at: number; updated_at: number; permission: Permission | null;
};

circles.get("/:circleId/permission-groups", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "member.view");
  const rows = await c.env.DB.prepare(
    `SELECT g.id, g.name, g.description, g.is_default, g.is_system, g.created_at, g.updated_at, p.permission
     FROM permission_groups g LEFT JOIN permission_group_permissions p ON p.group_id = g.id
     WHERE g.circle_id = ? ORDER BY g.is_default DESC, g.name COLLATE NOCASE`,
  ).bind(circleId).all<GroupRow>();
  const groups = new Map<string, {
    id: string; name: string; description: string; default: boolean; system: boolean;
    createdAt: number; updatedAt: number; permissions: Permission[];
  }>();
  for (const row of rows.results) {
    const existing = groups.get(row.id) ?? {
      id: row.id, name: row.name, description: row.description, default: Boolean(row.is_default),
      system: Boolean(row.is_system), createdAt: row.created_at, updatedAt: row.updated_at, permissions: [],
    };
    if (row.permission) existing.permissions.push(row.permission);
    groups.set(row.id, existing);
  }
  return jsonData(c, [...groups.values()]);
});

circles.post("/:circleId/permission-groups", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "permission.manage");
  const input = await parseJson(c, permissionGroupFieldsSchema);
  return jsonData(c, await createPermissionGroup(c.env, { ...circleOperationContext(c, circleId), authorization }, input), 201);
});

circles.put("/:circleId/permission-groups/:groupId", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "permission.manage");
  const input = await parseJson(c, permissionGroupFieldsSchema);
  assertPermissionGroupAssignable(authorization, input);
  return jsonData(c, await updatePermissionGroup(c.env, { ...circleOperationContext(c, circleId), authorization }, { groupId: c.req.param("groupId"), ...input }));
});

circles.delete("/:circleId/permission-groups/:groupId", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "permission.manage");
  return jsonData(c, await deletePermissionGroup(c.env, circleOperationContext(c, circleId), { groupId: c.req.param("groupId") }));
});

const invitationOptionsSchema = z.object({
  role: z.enum(["admin", "member"]).default("member"),
  permissionGroupId: z.uuid().optional(),
  expiresInHours: z.number().int().min(1).max(24 * 30).nullable().default(24 * 7),
  maxUses: z.number().int().min(1).max(100).nullable().default(1),
});

const createInvitationSchema = z.object({
  targetEmail: z.email().max(254).optional(),
  ...invitationOptionsSchema.shape,
}).strict();

const createInvitationsSchema = z.object({
  targetEmails: z.array(z.email().max(254)).min(1).max(100),
  ...invitationOptionsSchema.shape,
}).strict();

circles.get("/:circleId/invitations", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "member.invite");
  const rows = await c.env.DB.prepare(
    `SELECT i.id, i.target_email, i.role, i.permission_group_id, i.max_uses, i.use_count,
            i.expires_at, i.revoked_at, i.created_at, i.email_delivery_status,
            u.display_name AS inviter_name
     FROM invitations i JOIN users u ON u.id = i.created_by
     WHERE i.circle_id = ? ORDER BY i.created_at DESC`,
  ).bind(circleId).all<{
    id: string; target_email: string | null; role: "admin" | "member"; permission_group_id: string | null;
    max_uses: number | null; use_count: number; expires_at: number | null; revoked_at: number | null;
    created_at: number; email_delivery_status: "queued" | "sending" | "retrying" | "sent" | "failed" | null;
    inviter_name: string;
  }>();
  return jsonData(c, rows.results.map((row) => ({
    id: row.id, targetEmail: row.target_email, role: row.role, permissionGroupId: row.permission_group_id,
    maxUses: row.max_uses, useCount: row.use_count, expiresAt: row.expires_at,
    revoked: row.revoked_at !== null, createdAt: row.created_at, inviterName: row.inviter_name,
    emailDeliveryStatus: row.email_delivery_status,
  })));
});

circles.post("/:circleId/invitations", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "member.invite");
  const input = await parseJson(c, createInvitationSchema);
  assertAssignableRole(authorization, input.role);
  assertAssignablePermissions(
    authorization,
    await invitationPermissionGroupPermissions(c.env.DB, circleId, input.permissionGroupId ?? null),
  );
  const { invitations: [invitation] } = await createCircleInvitations(c.env, {
    circleId,
    targetEmails: [input.targetEmail ?? null],
    role: input.role,
    permissionGroupId: input.permissionGroupId ?? null,
    expiresInHours: input.expiresInHours,
    maxUses: input.maxUses,
    createdBy: c.get("user").id,
    inviterName: c.get("user").display_name,
    auditActorUserId: c.get("user").id,
  });
  if (!invitation) throw new ApiError(500, "INVITATION_CREATION_FAILED", "招待を作成できませんでした。");
  return jsonData(c, invitation, 201);
});

circles.post("/:circleId/invitations/bulk", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "member.invite");
  const input = await parseJson(c, createInvitationsSchema);
  assertAssignableRole(authorization, input.role);
  assertAssignablePermissions(
    authorization,
    await invitationPermissionGroupPermissions(c.env.DB, circleId, input.permissionGroupId ?? null),
  );
  const { invitations, skipped } = await createCircleInvitations(c.env, {
    circleId,
    targetEmails: input.targetEmails,
    role: input.role,
    permissionGroupId: input.permissionGroupId ?? null,
    expiresInHours: input.expiresInHours,
    maxUses: input.maxUses,
    createdBy: c.get("user").id,
    inviterName: c.get("user").display_name,
    auditActorUserId: c.get("user").id,
  });
  return jsonData(c, { invitations, count: invitations.length, skipped }, 201);
});

circles.post("/:circleId/invitations/:invitationId/resend", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "member.invite");
  const result = await resendCircleInvitationEmail(c.env, {
    circleId,
    invitationId: c.req.param("invitationId"),
    senderUserId: c.get("user").id,
    senderName: c.get("user").display_name,
  });
  return jsonData(c, result);
});

circles.delete("/:circleId/invitations/:invitationId", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "member.invite");
  return jsonData(c, await revokeCircleInvitation(c.env, circleOperationContext(c, circleId), { invitationId: c.req.param("invitationId") }));
});

const createWorkSchema = z.object({
  name: z.string().trim().min(1).max(100),
  primaryLocale: workLanguageSettingsSchema.shape.primaryLocale.optional(),
  locales: z.array(workLanguageSettingsSchema.shape.primaryLocale).max(20).optional(),
}).strict().superRefine((value, context) => {
  const hasLocales = value.locales !== undefined && value.locales.length > 0;
  if (!hasLocales && value.primaryLocale === undefined) return;
  const locales = hasLocales ? value.locales! : [value.primaryLocale!];
  const primaryLocale = value.primaryLocale ?? locales[0]!;
  const parsed = workLanguageSettingsSchema.safeParse({ primaryLocale, locales });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }
  }
});

const updateWorkSchema = z.object({
  name: z.string().trim().min(1).max(100),
}).strict();

circles.get("/:circleId/overview", async (c) => {
  const circleId = c.req.param("circleId");
  const { permissions } = await requirePermission(c, circleId, "work.view");
  return jsonData(c, await circleOverview(c.env, circleId, permissions));
});

circles.get("/:circleId/work-names", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "work.view");
  const ids = z.array(z.uuid()).min(1).max(100).safeParse(c.req.queries("id"));
  if (!ids.success) throw new ApiError(422, "INVALID_WORK_IDS", "作品を選び直してください。");
  const rows = await c.env.DB.prepare(
    `SELECT id, name FROM works WHERE circle_id = ? AND status = 'active'
     AND id IN (SELECT value FROM json_each(?))`,
  ).bind(circleId, JSON.stringify(ids.data)).all<{ id: string; name: string }>();
  return jsonData(c, rows.results);
});

circles.get("/:circleId/works", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "work.view");
  const offset = pageOffset(c.req.query("offset"));
  const query = c.env.DB.prepare(
    `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at FROM works
     WHERE circle_id = ? AND status = 'active' ORDER BY name COLLATE NOCASE, id
     ${offset === undefined ? "" : "LIMIT ? OFFSET ?"}`,
  ).bind(circleId, ...(offset === undefined ? [] : [PAGE_SIZE, offset]));
  const [rows, count] = await c.env.DB.batch(offset === undefined ? [query] : [
    query,
    c.env.DB.prepare("SELECT COUNT(*) AS total FROM works WHERE circle_id = ? AND status = 'active'").bind(circleId),
  ]);
  const records = rows!.results as {
    id: string; name: string; icon_key: string | null;
    primary_locale: string | null; enabled_locales_json: string | null;
    created_at: number; updated_at: number;
  }[];
  const total = (count?.results[0] as { total: number } | undefined)?.total;
  const items = records.map((row) => ({
    id: row.id, name: row.name,
    iconUrl: row.icon_key ? versionedMediaUrl(`/api/v1/circles/${circleId}/works/${row.id}/icon`, row.updated_at) : null,
    languageSettings: workLanguagesFromRow(row),
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return jsonData(c, offset === undefined ? items : { items, total });
});

circles.get("/:circleId/works/:workId", async (c) => {
  const circleId = c.req.param("circleId");
  const workId = c.req.param("workId");
  await requirePermission(c, circleId, "work.view");
  const work = await c.env.DB.prepare(
    `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at
     FROM works WHERE id = ? AND circle_id = ? AND status = 'active'`,
  ).bind(workId, circleId).first<{
    id: string; name: string; icon_key: string | null;
    primary_locale: string | null; enabled_locales_json: string | null;
    created_at: number; updated_at: number;
  }>();
  if (!work) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  return jsonData(c, {
    id: work.id,
    name: work.name,
    iconUrl: work.icon_key ? versionedMediaUrl(`/api/v1/circles/${circleId}/works/${work.id}/icon`, work.updated_at) : null,
    languageSettings: workLanguagesFromRow(work),
    createdAt: work.created_at,
    updatedAt: work.updated_at,
  });
});

circles.post("/:circleId/works", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "work.create");
  const input = await parseJson(c, createWorkSchema);
  return jsonData(
    c,
    await createWork(c.env, circleOperationContext(c, circleId), input, {
      updateWorkContext: true,
      defer: (operation) => c.executionCtx.waitUntil(operation),
    }),
    201,
  );
});

circles.put("/:circleId/works/:workId", async (c) => {
  const circleId = c.req.param("circleId");
  await requirePermission(c, circleId, "work.update");
  const input = await parseJson(c, updateWorkSchema);
  return jsonData(c, await updateWork(c.env, circleOperationContext(c, circleId), { workId: c.req.param("workId"), ...input }));
});

circles.put("/:circleId/works/:workId/languages", async (c) => {
  const circleId = c.req.param("circleId");
  const workId = c.req.param("workId");
  await requirePermission(c, circleId, "work.update");
  const settings = await parseJson(c, workLanguageSettingsSchema);
  return jsonData(c, await setWorkLanguageSettings(c.env, { circleId, workId, ...settings }, {
    actorUserId: c.get("user").id,
    authorize: () => requirePermission(c, circleId, "work.update"),
  }));
});

const deleteWorkSchema = z.object({ confirmName: z.string().trim() }).strict();

circles.delete("/:circleId/works/:workId", async (c) => {
  const circleId = c.req.param("circleId");
  const workId = c.req.param("workId");
  await requirePermission(c, circleId, "work.delete");
  const input = await parseJson(c, deleteWorkSchema);
  const work = await c.env.DB.prepare("SELECT name FROM works WHERE id = ? AND circle_id = ? AND status = 'active'")
    .bind(workId, circleId).first<{ name: string }>();
  if (!work) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  if (input.confirmName !== work.name) throw new ApiError(422, "DELETE_CONFIRMATION_MISMATCH", "確認用の作品名が一致しません。");
  return jsonData(c, await deleteWork(c.env, circleOperationContext(c, circleId), { workId }, operation => c.executionCtx.waitUntil(operation)));
});

circles.put("/:circleId/works/:workId/icon", async (c) => {
  const circleId = c.req.param("circleId");
  const workId = c.req.param("workId");
  await requirePermission(c, circleId, "work.update");
  const image = await readImageUpload(c);
  return jsonData(c, await setWorkIcon(c.env, circleOperationContext(c, circleId), workId,
    () => image, operation => c.executionCtx.waitUntil(operation)));
});

circles.get("/:circleId/works/:workId/icon", async (c) => {
  const circleId = c.req.param("circleId");
  const workId = c.req.param("workId");
  const { results } = await permissionBatch(c.env.DB, c.get("user").id, circleId, [
    c.env.DB.prepare("SELECT icon_key FROM works WHERE id = ? AND circle_id = ? AND status = 'active'")
      .bind(workId, circleId),
  ], "work.view");
  const work = results[0]!.results[0] as { icon_key: string | null } | undefined;
  if (!work?.icon_key) throw new ApiError(404, "ICON_NOT_FOUND", "アイコンがありません。");
  return serveMediaObject(c, work.icon_key, { cacheControl: "private, max-age=300", missingCode: "ICON_NOT_FOUND", missingMessage: "アイコンがありません。" });
});

export default circles;
