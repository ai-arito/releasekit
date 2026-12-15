import { Hono } from "hono";
import { z } from "zod";
import { CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { MAX_MEDIA_BYTES } from "../../shared/banner-limits";
import { contextRevisionSchema, contextSnapshotSchema } from "../../shared/unified-contracts";
import { issuePublicJsonLi1Link, listLi1Links } from "../core/account";
import { authorizationForSession, requireAuth } from "../core/auth";
import { contractRequest } from "../core/contract-request";
import {
  normalizeLocale,
  createCircleBanner,
  createWorkBanner,
  deleteBanner,
  listBanners,
  listCircleBanners,
  listCircles,
  listWorks,
  setWorkMediaGuidance,
  managedMedia,
  publicWorkLinkTarget,
  recordedPublicJsonLi1Link,
  recordPublicJsonLi1Link,
  updateBanner,
  type BannerMediaInput,
  type BannerVariantInput,
  type BannerVariantUpdateInput,
} from "../core/banners";
import { ApiError, jsonData, parseJson } from "../core/http";
import { getNote, saveNote } from "../core/notes";
import { limitOperation } from "../core/rate-limit";
import type { AccountAuthorization, AppEnv } from "../types";

const banners = new Hono<AppEnv>();
banners.use("*", requireAuth);

function limitUserOperation(c: import("hono").Context<AppEnv>): Promise<void> {
  return limitOperation(c.env, `user:${c.get("session").user_id}`);
}

function stringField(form: FormData, name: string, required = true): string | undefined {
  const value = form.get(name);
  if (value === null && !required) return undefined;
  if (typeof value !== "string") throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  const trimmed = value.trim();
  if (required && !trimmed) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return trimmed;
}

function mediaField(form: FormData, name: string, required: boolean): File | undefined {
  const value = form.get(name);
  if (value === null && !required) return undefined;
  if (!(value instanceof File)) throw new ApiError(422, "MEDIA_REQUIRED", "画像または動画を選択してください。");
  return value;
}

async function parseMediaField(form: FormData, name: string, required: boolean): Promise<BannerMediaInput | undefined> {
  const file = mediaField(form, name, required);
  if (!file) return undefined;
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    contentType: file.type.toLowerCase(),
    fileName: file.name,
  };
}

const variantsSchema = z.array(z.discriminatedUnion("useDefaultContent", [
  z.object({
    locale: z.string().trim().min(1).max(63),
    useDefaultContent: z.literal(true),
  }).strict(),
  z.object({
    locale: z.string().trim().min(1).max(63),
    useDefaultContent: z.literal(false),
    destinationUrl: z.string().trim().min(1).max(2_048),
  }).strict(),
])).min(1).max(100);

function variantMetadata(form: FormData, required: true): z.infer<typeof variantsSchema>;
function variantMetadata(form: FormData, required: false): z.infer<typeof variantsSchema> | undefined;
function variantMetadata(form: FormData, required: boolean): z.infer<typeof variantsSchema> | undefined {
  const value = stringField(form, "variants", required);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ApiError(422, "INVALID_VARIANTS", "言語別の表示内容を確認してください。");
  }
  const result = variantsSchema.safeParse(parsed);
  if (!result.success) {
    throw new ApiError(422, "INVALID_VARIANTS", "言語別の表示内容を確認してください。", {
      fields: result.error.flatten().fieldErrors,
    });
  }
  const variants = result.data.map((variant) => ({ ...variant, locale: normalizeLocale(variant.locale) }));
  if (new Set(variants.map((variant) => variant.locale)).size !== variants.length) {
    throw new ApiError(422, "DUPLICATE_LOCALE", "同じ言語を重複して指定できません。");
  }
  let totalBytes = 0;
  for (const variant of variants) {
    if (variant.useDefaultContent) continue;
    const files = form.getAll(`media:${variant.locale}`);
    if (files.length > 1) throw new ApiError(422, "DUPLICATE_MEDIA", "同じ言語のファイルは1つだけ指定してください。");
    const file = files[0];
    if (file instanceof File) totalBytes += file.size;
  }
  if (totalBytes > MAX_MEDIA_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", `ファイルの合計サイズは${Math.floor(MAX_MEDIA_BYTES / 1024 / 1024)}MiB以内にしてください。`);
  }
  return variants;
}

export async function createVariants(form: FormData, duplicating: boolean): Promise<BannerVariantInput[]> {
  const variants = variantMetadata(form, true);
  return Promise.all(variants.map(async (variant) => {
    if (variant.useDefaultContent) return variant;
    const media = await parseMediaField(form, `media:${variant.locale}`, !duplicating);
    if (!media && !duplicating) throw new ApiError(422, "MEDIA_REQUIRED", `${variant.locale}の画像または動画を選択してください。`);
    return { ...variant, media };
  }));
}

export async function updateVariants(form: FormData): Promise<BannerVariantUpdateInput[] | undefined> {
  const variants = variantMetadata(form, false);
  if (!variants) return undefined;
  return Promise.all(variants.map(async (variant) => (
    variant.useDefaultContent
      ? variant
      : {
          ...variant,
          media: await parseMediaField(form, `media:${variant.locale}`, false),
        }
  )));
}

async function formData(c: import("hono").Context<AppEnv>): Promise<FormData> {
  const contentType = c.req.header("Content-Type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(422, "MULTIPART_REQUIRED", "ファイルを含むフォームを送信してください。");
  }
  try {
    return await c.req.raw.formData();
  } catch {
    throw new ApiError(400, "INVALID_FORM_DATA", "送信内容を読み取れませんでした。");
  }
}

function priorityField(form: FormData, required: boolean): number | undefined {
  const value = stringField(form, "priority", required);
  if (value === undefined) return undefined;
  if (!/^\d{1,4}$/u.test(value)) {
    throw new ApiError(422, "INVALID_PRIORITY", "優先度は0から9999の整数で入力してください。");
  }
  return Number(value);
}

function displayTimeField(form: FormData, name: "startsAt" | "endsAt"): number | null | undefined {
  if (!form.has(name)) return undefined;
  const value = form.get(name);
  if (typeof value !== "string") {
    throw new ApiError(422, "INVALID_DISPLAY_TIME", "表示期間の日時を確認してください。");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) {
    throw new ApiError(422, "INVALID_DISPLAY_TIME", "表示期間の日時を確認してください。");
  }
  return timestamp;
}

function nameField(form: FormData): string | null | undefined {
  if (!form.has("name")) return undefined;
  const value = form.get("name");
  if (typeof value !== "string") throw new ApiError(422, "INVALID_BANNER_NAME", "管理名を確認してください。");
  return value;
}

function pausedField(form: FormData): boolean | undefined {
  if (!form.has("paused")) return undefined;
  const value = form.get("paused");
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ApiError(422, "INVALID_PAUSED", "一時停止は true か false で指定してください。");
}

function excludedWorkIdsField(form: FormData): string[] | undefined {
  const value = stringField(form, "excludedWorkIds", false);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new ApiError(422, "INVALID_EXCLUDED_WORKS", "除外作品を確認してください。"); }
  const result = z.array(z.uuid()).max(1000).safeParse(parsed);
  if (!result.success) throw new ApiError(422, "INVALID_EXCLUDED_WORKS", "除外作品を確認してください。");
  return result.data;
}

function sourceBannerField(form: FormData): string | undefined {
  if (!form.has("sourceBannerId")) return undefined;
  const parsed = z.uuid().safeParse(form.get("sourceBannerId"));
  if (!parsed.success) throw new ApiError(404, "BANNER_NOT_FOUND", "複製元のバナーが見つかりません。");
  return parsed.data;
}

function parseExpectedUpdatedAt(value: string | undefined): number {
  if (value === undefined || !/^\d{1,16}$/u.test(value.trim())) {
    throw new ApiError(422, "EXPECTED_UPDATED_AT_REQUIRED", "更新前のバナーの版を指定してください。");
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed)) {
    throw new ApiError(422, "EXPECTED_UPDATED_AT_REQUIRED", "更新前のバナーの版を指定してください。");
  }
  return parsed;
}

function sessionPayload(authorization: AccountAuthorization) {
  return {
    account: authorization.account,
    services: authorization.services,
    circles: authorization.circles,
    ...(authorization.workspaceSwitch ? { workspaceSwitch: authorization.workspaceSwitch } : {}),
  };
}

banners.get("/session", async (c) => {
  const authorization = await authorizationForSession(c);
  return jsonData(c, sessionPayload(authorization));
});

banners.get("/bootstrap", async (c) => {
  const session = c.get("session");
  const identity = {
    userId: session.user_id,
    accountSessionId: session.account_session_id,
  };
  const [authorization, savedContext] = await Promise.all([
    authorizationForSession(c),
    contractRequest(
      c.env,
      CROSS_SERVICE_PATHS.accountInternal.contextRead,
      identity,
      contextSnapshotSchema,
    )
      .then((value) => ({ value, revision: value.revision, error: null as string | null }))
      .catch((caught) => {
        const denied =
          caught instanceof ApiError && (caught.status === 403 || caught.status === 404)
            ? contextRevisionSchema.safeParse(caught.details)
            : null;
        return {
          value: null,
          revision: denied?.success ? denied.data.revision : null,
          error: caught instanceof Error ? caught.message : "作業対象を読み込めませんでした。",
        };
      }),
  ]);
  const [works, circles, allBanners] = await Promise.all([
    listWorks(c.env, authorization),
    listCircles(c.env, authorization),
    listBanners(c.env, authorization),
  ]);
  return jsonData(c, {
    session: sessionPayload(authorization),
    works,
    circles,
    banners: allBanners,
    savedContext,
  });
});

const li1LinksQuerySchema = z.object({
  circleId: z.uuid(),
  workId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

banners.get("/li1-links", async (c) => {
  const parsed = li1LinksQuerySchema.safeParse(c.req.query());
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  }
  const authorization = await authorizationForSession(c);
  const circle = authorization.circles.find((item) => item.id === parsed.data.circleId);
  if (!circle || !circle.permissions.includes("banner.view") || !circle.linkPermissions.includes("link.view")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  if (parsed.data.workId !== undefined && !circle.works.some((item) => item.id === parsed.data.workId)) {
    throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  }
  const session = c.get("session");
  return jsonData(c, await listLi1Links(c.env, {
    userId: session.user_id,
    accountSessionId: session.account_session_id,
    circleId: parsed.data.circleId,
    ...(parsed.data.workId !== undefined ? { workId: parsed.data.workId } : {}),
    ...(parsed.data.q ? { query: parsed.data.q } : {}),
    ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
  }));
});

const createLi1LinkSchema = z.object({
  workId: z.uuid(),
  locale: z.string().trim().min(1).max(63),
}).strict();

banners.post("/public-json-links", async (c) => {
  await limitUserOperation(c);
  const authorization = await authorizationForSession(c);
  const input = await parseJson(c, createLi1LinkSchema);
  const target = await publicWorkLinkTarget(c.env, authorization, input);
  const circle = authorization.circles.find((item) => item.id === target.circleId);
  if (!circle?.linkPermissions.includes("link.create")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  const recorded = await recordedPublicJsonLi1Link(c.env, target);
  if (recorded) return jsonData(c, recorded, 200);
  await limitOperation(c.env, `circle:${target.circleId}`);
  const session = c.get("session");
  const issued = await issuePublicJsonLi1Link(c.env, {
    userId: session.user_id,
    accountSessionId: session.account_session_id,
    circleId: target.circleId,
    workId: target.workId,
    locale: target.locale,
  });
  if (issued.source !== 'banner' || issued.workId !== target.workId || issued.destinationUrl !== target.destinationUrl
    || issued.fixedUrl !== `https://links.releasekit.example.com/${issued.code}`) {
    throw new ApiError(503, 'INVALID_SERVICE_RESPONSE', 'li1発行の応答を確認できませんでした。');
  }
  return jsonData(c, await recordPublicJsonLi1Link(c.env, target, {
    id: issued.id,
    code: issued.code,
    fixedUrl: issued.fixedUrl,
    destinationUrl: issued.destinationUrl,
    source: 'banner', workId: target.workId,
  }, session.user_id), 201);
});

banners.get("/works", async (c) => {
  const authorization = await authorizationForSession(c);
  return jsonData(c, await listWorks(c.env, authorization));
});

banners.get("/circles", async (c) => {
  const authorization = await authorizationForSession(c);
  return jsonData(c, await listCircles(c.env, authorization));
});

const mediaGuidanceSchema = z.object({
  guidance: z.object({mode:z.enum(["pixels","ratio"]),width:z.number().int().min(1).max(10000),height:z.number().int().min(1).max(10000)}).strict().nullable(),
  expectedUpdatedAt: z.number().int().nonnegative().nullable(),
}).strict();
banners.put("/works/:workId/media-guidance", async c => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, mediaGuidanceSchema);
  const authorization = await authorizationForSession(c);
  return jsonData(c, await setWorkMediaGuidance(c.env, authorization, {workId: workId.data, ...input}));
});

const noteWriteSchema = z.object({
  body: z.string(),
  expectedUpdatedAt: z.number().int().nonnegative().nullable(),
}).strict();

banners.get("/works/:workId/note", async (c) => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  const authorization = await authorizationForSession(c);
  return jsonData(c, await getNote(c.env, authorization, { scope: "work", workId: workId.data }));
});

banners.put("/works/:workId/note", async (c) => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, noteWriteSchema);
  const authorization = await authorizationForSession(c);
  return jsonData(c, await saveNote(c.env, authorization, { scope: "work", workId: workId.data }, input));
});

banners.get("/circles/:circleId/note", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const authorization = await authorizationForSession(c);
  return jsonData(c, await getNote(c.env, authorization, { scope: "circle", circleId: circleId.data }));
});

banners.put("/circles/:circleId/note", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, noteWriteSchema);
  const authorization = await authorizationForSession(c);
  return jsonData(c, await saveNote(c.env, authorization, { scope: "circle", circleId: circleId.data }, input));
});

banners.get("/banners", async (c) => {
  const authorization = await authorizationForSession(c);
  const parsedWorkId = c.req.query("workId") === undefined
    ? undefined
    : z.uuid().safeParse(c.req.query("workId"));
  if (parsedWorkId !== undefined && !parsedWorkId.success) {
    throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  }
  return jsonData(c, await listBanners(c.env, authorization, parsedWorkId?.data));
});

async function createInput(form: FormData) {
  const sourceBannerId = sourceBannerField(form);
  const variants = await createVariants(form, sourceBannerId !== undefined);
  const priority = priorityField(form, true);
  const startsAt = displayTimeField(form, "startsAt") ?? null;
  const endsAt = displayTimeField(form, "endsAt") ?? null;
  if (priority === undefined) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  }
  return {
    variants,
    priority,
    startsAt,
    endsAt,
    name: nameField(form) ?? null,
    excludedWorkIds: excludedWorkIdsField(form),
    paused: pausedField(form) ?? false,
    ...(sourceBannerId === undefined ? {} : { sourceBannerId }),
  };
}

function cacheFlushOptions(c: import("hono").Context<AppEnv>): {
  waitUntil?: (promise: Promise<unknown>) => void;
  cache?: CacheContext;
} {
  try {
    const ctx = c.executionCtx as { waitUntil: (promise: Promise<unknown>) => void; cache?: CacheContext };
    return {
      waitUntil: ctx.waitUntil.bind(ctx),
      cache: ctx.cache,
    };
  } catch {
    return {};
  }
}

banners.post("/banners", async (c) => {
  await limitUserOperation(c);
  const authorization = await authorizationForSession(c);
  const form = await formData(c);
  const workId = z.uuid().safeParse(stringField(form, "workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  return jsonData(c, await createWorkBanner(c.env, authorization, {
    workId: workId.data,
    ...await createInput(form),
  }, cacheFlushOptions(c)), 201);
});

banners.get("/circles/:circleId/banners", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const authorization = await authorizationForSession(c);
  return jsonData(c, await listCircleBanners(c.env, authorization, circleId.data));
});

banners.post("/circles/:circleId/banners", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  await limitUserOperation(c);
  const authorization = await authorizationForSession(c);
  return jsonData(c, await createCircleBanner(c.env, authorization, {
    circleId: circleId.data,
    ...await createInput(await formData(c)),
  }, cacheFlushOptions(c)), 201);
});

banners.get("/banners/:bannerId/media/:locale", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  const authorization = await authorizationForSession(c);
  const media = await managedMedia(
    c.env,
    authorization,
    bannerId.data,
    c.req.param("locale"),
    c.req.method === "GET" ? c.req.header("Range") ?? null : null,
    c.req.method === "GET" ? c.req.header("If-Range") ?? null : null,
  );
  const headers = new Headers();
  media.object.writeHttpMetadata(headers);
  headers.set("Content-Type", media.contentType);
  headers.set("ETag", media.object.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  const versionParam = c.req.query("v");
  const cacheablePreview = typeof versionParam === "string" && /^\d{1,16}$/u.test(versionParam);
  headers.set("Cache-Control", cacheablePreview ? "private, max-age=300" : "private, no-store");
  headers.set("Vary", "Cookie");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  if (media.status === 416) {
    headers.set("Content-Range", `bytes */${media.object.size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  if (media.status === 206) {
    const end = media.range.offset + media.range.length - 1;
    headers.set("Content-Range", `bytes ${media.range.offset}-${end}/${media.object.size}`);
    headers.set("Content-Length", String(media.range.length));
  } else {
    headers.set("Content-Length", String(media.object.size));
  }
  return new Response(media.object.body, { status: media.status, headers });
});

banners.patch("/banners/:bannerId", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  await limitUserOperation(c);
  const authorization = await authorizationForSession(c);
  const form = await formData(c);
  const expectedUpdatedAt = parseExpectedUpdatedAt(stringField(form, "expectedUpdatedAt", false));
  const variants = await updateVariants(form);
  const priority = priorityField(form, false);
  const startsAt = displayTimeField(form, "startsAt");
  const endsAt = displayTimeField(form, "endsAt");
  return jsonData(c, await updateBanner(c.env, authorization, {
    bannerId: bannerId.data,
    expectedUpdatedAt,
    variants,
    name: nameField(form),
    excludedWorkIds: excludedWorkIdsField(form),
    paused: pausedField(form),
    priority,
    startsAt,
    endsAt,
  }, cacheFlushOptions(c)));
});

banners.delete("/banners/:bannerId", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  const expectedUpdatedAt = parseExpectedUpdatedAt(c.req.query("expectedUpdatedAt"));
  await limitUserOperation(c);
  const authorization = await authorizationForSession(c);
  return jsonData(c, await deleteBanner(c.env, authorization, { bannerId: bannerId.data, expectedUpdatedAt }, cacheFlushOptions(c)));
});

export default banners;
