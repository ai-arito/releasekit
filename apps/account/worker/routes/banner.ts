import { Hono } from "hono";
import { z } from "zod";
import {
  bannerCreateInputFromForm,
  bannerCreateLi1LinkSchema,
  bannerLi1LinksQuerySchema,
  bannerMediaGuidanceSchema,
  bannerNoteWriteSchema,
  createCircleBanner,
  createWorkBanner,
  deleteBanner,
  displayTimeField,
  excludedWorkIdsField,
  getNote,
  listBanners,
  listCircleBanners,
  listCircles,
  listWorks,
  managedMedia,
  nameField,
  parseExpectedUpdatedAt,
  pausedField,
  priorityField,
  publicWorkLinkTarget,
  readBannerFormData,
  recordPublicJsonLi1Link,
  recordedPublicJsonLi1Link,
  saveNote,
  setWorkMediaGuidance,
  stringField,
  updateBanner,
  updateVariantsFromForm,
  type BannerCacheFlushOptions,
} from "@service-arito/banner-core/worker";
import { requireAuth } from "../core/auth";
import { createAccountBannerRuntime } from "../core/banner-runtime";
import { ApiError, jsonData, parseJson } from "../core/http";
import { authorizeBannerSession } from "../core/internal-sso";
import { readContext } from "../core/shared-account";
import { createBannerPublicJsonLink, listBannerLi1Links } from "../internal/banner";
import type { AppEnv } from "../types";

const banner = new Hono<AppEnv>();
banner.use("*", requireAuth);

function sessionIdentity(c: import("hono").Context<AppEnv>) {
  return {
    userId: c.get("user").id,
    accountSessionId: c.get("session").id,
  };
}

function flushOptions(c: import("hono").Context<AppEnv>): BannerCacheFlushOptions {
  try {
    const ctx = c.executionCtx;
    return { waitUntil: ctx.waitUntil.bind(ctx) };
  } catch {
    return {};
  }
}

async function limitUserOperation(c: import("hono").Context<AppEnv>): Promise<void> {
  await createAccountBannerRuntime(c.env).limitOperation(`user:${c.get("user").id}`);
}

banner.get("/session", async (c) => {
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, {
    account: authorization.account,
    services: authorization.services,
    circles: authorization.circles,
    ...(authorization.workspaceSwitch ? { workspaceSwitch: authorization.workspaceSwitch } : {}),
  });
});

banner.get("/bootstrap", async (c) => {
  const identity = sessionIdentity(c);
  const runtime = createAccountBannerRuntime(c.env);
  const [authorization, savedContext] = await Promise.all([
    authorizeBannerSession(c.env, identity),
    readContext(c.env.DB, identity.userId)
      .then((value) => ({ value, revision: value.revision, error: null as string | null }))
      .catch((caught) => {
        const deniedRevision = caught instanceof ApiError
          && (caught.status === 403 || caught.status === 404)
          && typeof caught.details?.revision === "number"
          ? caught.details.revision
          : null;
        return {
          value: null,
          revision: deniedRevision,
          error: caught instanceof Error ? caught.message : "作業対象を読み込めませんでした。",
        };
      }),
  ]);
  const [works, circles, allBanners] = await Promise.all([
    listWorks(runtime, authorization),
    listCircles(runtime, authorization),
    listBanners(runtime, authorization),
  ]);
  return jsonData(c, {
    session: {
      account: authorization.account,
      services: authorization.services,
      circles: authorization.circles,
      ...(authorization.workspaceSwitch ? { workspaceSwitch: authorization.workspaceSwitch } : {}),
    },
    works,
    circles,
    banners: allBanners,
    savedContext,
  });
});

banner.get("/li1-links", async (c) => {
  const parsed = bannerLi1LinksQuerySchema.safeParse(c.req.query());
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  }
  const identity = sessionIdentity(c);
  return jsonData(c, await listBannerLi1Links(c.env, {
    userId: identity.userId,
    accountSessionId: identity.accountSessionId,
    circleId: parsed.data.circleId,
    ...(parsed.data.workId !== undefined ? { workId: parsed.data.workId } : {}),
    ...(parsed.data.q ? { query: parsed.data.q } : {}),
    ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
  }, (op) => {
    try { c.executionCtx.waitUntil(op); } catch { /* ignore in unit contexts */ }
  }));
});

banner.post("/public-json-links", async (c) => {
  await limitUserOperation(c);
  const runtime = createAccountBannerRuntime(c.env);
  const identity = sessionIdentity(c);
  const authorization = await authorizeBannerSession(c.env, identity);
  const input = await parseJson(c, bannerCreateLi1LinkSchema);
  const target = await publicWorkLinkTarget(runtime, authorization, input);
  const circle = authorization.circles.find((item) => item.id === target.circleId);
  if (!circle?.linkPermissions.includes("link.create")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  const recorded = await recordedPublicJsonLi1Link(runtime, target);
  if (recorded) return jsonData(c, recorded, 200);
  await runtime.limitOperation(`circle:${target.circleId}`);
  const issued = await createBannerPublicJsonLink(c.env, {
    userId: identity.userId,
    accountSessionId: identity.accountSessionId,
    circleId: target.circleId,
    workId: target.workId,
    locale: target.locale,
  }) as { id: string; code: string; fixedUrl: string; destinationUrl: string; source: string; workId: string };
  if (
    issued.source !== "banner"
    || issued.workId !== target.workId
    || issued.destinationUrl !== target.destinationUrl
    || issued.fixedUrl !== `https://links.releasekit.example.com/${issued.code}`
  ) {
    throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "li1発行の応答を確認できませんでした。");
  }
  return jsonData(c, await recordPublicJsonLi1Link(runtime, target, {
    id: issued.id,
    code: issued.code,
    fixedUrl: issued.fixedUrl,
    destinationUrl: issued.destinationUrl,
    source: "banner",
    workId: target.workId,
  }, identity.userId), 201);
});

banner.get("/works", async (c) => {
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, await listWorks(createAccountBannerRuntime(c.env), authorization));
});

banner.get("/circles", async (c) => {
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, await listCircles(createAccountBannerRuntime(c.env), authorization));
});

banner.put("/works/:workId/media-guidance", async (c) => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, bannerMediaGuidanceSchema);
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, await setWorkMediaGuidance(createAccountBannerRuntime(c.env), authorization, {
    workId: workId.data,
    ...input,
  }));
});

banner.get("/works/:workId/note", async (c) => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  const target = { scope: "work", workId: workId.data } as const;
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c), target);
  return jsonData(c, await getNote(createAccountBannerRuntime(c.env), authorization, target));
});

banner.put("/works/:workId/note", async (c) => {
  const workId = z.uuid().safeParse(c.req.param("workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, bannerNoteWriteSchema);
  const target = { scope: "work", workId: workId.data } as const;
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c), target);
  return jsonData(c, await saveNote(createAccountBannerRuntime(c.env), authorization, target, input));
});

banner.get("/circles/:circleId/note", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const target = { scope: "circle", circleId: circleId.data } as const;
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c), target);
  return jsonData(c, await getNote(createAccountBannerRuntime(c.env), authorization, target));
});

banner.put("/circles/:circleId/note", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  await limitUserOperation(c);
  const input = await parseJson(c, bannerNoteWriteSchema);
  const target = { scope: "circle", circleId: circleId.data } as const;
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c), target);
  return jsonData(c, await saveNote(createAccountBannerRuntime(c.env), authorization, target, input));
});

banner.get("/banners", async (c) => {
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  const parsedWorkId = c.req.query("workId") === undefined
    ? undefined
    : z.uuid().safeParse(c.req.query("workId"));
  if (parsedWorkId !== undefined && !parsedWorkId.success) {
    throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  }
  return jsonData(c, await listBanners(createAccountBannerRuntime(c.env), authorization, parsedWorkId?.data));
});

banner.post("/banners", async (c) => {
  await limitUserOperation(c);
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  const form = await readBannerFormData(c.req.raw);
  const workId = z.uuid().safeParse(stringField(form, "workId"));
  if (!workId.success) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  return jsonData(c, await createWorkBanner(createAccountBannerRuntime(c.env), authorization, {
    workId: workId.data,
    ...await bannerCreateInputFromForm(form),
  }, flushOptions(c)), 201);
});

banner.get("/circles/:circleId/banners", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, await listCircleBanners(createAccountBannerRuntime(c.env), authorization, circleId.data));
});

banner.post("/circles/:circleId/banners", async (c) => {
  const circleId = z.uuid().safeParse(c.req.param("circleId"));
  if (!circleId.success) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  await limitUserOperation(c);
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  const form = await readBannerFormData(c.req.raw);
  return jsonData(c, await createCircleBanner(createAccountBannerRuntime(c.env), authorization, {
    circleId: circleId.data,
    ...await bannerCreateInputFromForm(form),
  }, flushOptions(c)), 201);
});

banner.get("/banners/:bannerId/media/:locale", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  const media = await managedMedia(
    createAccountBannerRuntime(c.env),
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

banner.patch("/banners/:bannerId", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  await limitUserOperation(c);
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  const form = await readBannerFormData(c.req.raw);
  const expectedUpdatedAt = parseExpectedUpdatedAt(stringField(form, "expectedUpdatedAt", false));
  const variants = await updateVariantsFromForm(form);
  const priority = priorityField(form, false);
  const startsAt = displayTimeField(form, "startsAt");
  const endsAt = displayTimeField(form, "endsAt");
  return jsonData(c, await updateBanner(createAccountBannerRuntime(c.env), authorization, {
    bannerId: bannerId.data,
    expectedUpdatedAt,
    variants,
    name: nameField(form),
    excludedWorkIds: excludedWorkIdsField(form),
    paused: pausedField(form),
    priority,
    startsAt,
    endsAt,
  }, flushOptions(c)));
});

banner.delete("/banners/:bannerId", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  if (!bannerId.success) throw new ApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  const expectedUpdatedAt = parseExpectedUpdatedAt(c.req.query("expectedUpdatedAt"));
  await limitUserOperation(c);
  const authorization = await authorizeBannerSession(c.env, sessionIdentity(c));
  return jsonData(c, await deleteBanner(createAccountBannerRuntime(c.env), authorization, {
    bannerId: bannerId.data,
    expectedUpdatedAt,
  }, flushOptions(c)));
});

export default banner;
