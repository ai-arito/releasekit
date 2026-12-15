import { z } from "zod";
import {
  CROSS_SERVICE_LIMITS,
  SETTINGS_SCREEN_IDS,
  safeSearchResultUrl,
} from "@service-arito/brand/contracts";

const epoch = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const workTargetSchema = z
  .object({ circleId: z.uuid(), workId: z.uuid() })
  .strict();
export const savedContextSchema = z
  .object({ circleId: z.uuid(), workId: z.uuid().nullable() })
  .strict()
  .nullable();
export const contextSnapshotSchema = z
  .object({
    context: savedContextSchema,
    revision: epoch,
    updatedAt: epoch.nullable(),
  })
  .strict();
export const contextRevisionSchema = z.object({ revision: epoch }).strict();
export const saveContextSchema = z
  .object({ context: savedContextSchema, expectedRevision: epoch })
  .strict();
export const summaryRequestSchema = z
  .object({
    targets: z
      .array(workTargetSchema)
      .min(1)
      .max(CROSS_SERVICE_LIMITS.summaryTargets)
      .refine(
        (targets) =>
          new Set(targets.map((t) => `${t.circleId}:${t.workId}`)).size ===
          targets.length,
      ),
  })
  .strict();
export const searchRequestSchema = z
  .object({
    query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery),
    context: savedContextSchema,
    limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults),
  })
  .strict();
export const themeRequestSchema = z
  .object({ theme: z.enum(["system", "light", "dark"]) })
  .strict();
export const themeResponseSchema = themeRequestSchema
  .extend({ updated: z.literal(true) })
  .strict();
export const logoutRequestSchema = z
  .object({ scope: z.enum(["local", "all"]) })
  .strict();
export const revokeResponseSchema = z
  .object({ revoked: z.literal(true) })
  .strict();
export const intentRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(200),
    circleId: z.uuid().optional(),
    workId: z.uuid().optional(),
  })
  .strict();
export const intentSelectSchema = z
  .object({
    screenId: z.enum(SETTINGS_SCREEN_IDS),
    circleId: z.uuid().optional(),
    workId: z.uuid().optional(),
  })
  .strict();
export const intentStatusSchema = z.union([
  z.object({ enabled: z.literal(true) }).strict(),
  z
    .object({ enabled: z.literal(false), reason: z.literal("not_configured") })
    .strict(),
]);
export const intentResultSchema = z
  .object({
    requestId: z.uuid(),
    outcome: z.enum(["screen", "none", "undetermined"]),
    screenIds: z.array(z.enum(SETTINGS_SCREEN_IDS)).max(12),
  })
  .strict();
export const intentSelectionSchema = z
  .object({
    screenId: z.enum(SETTINGS_SCREEN_IDS),
    path: z
      .string()
      .max(2048)
      .regex(/^\/app(?:\/[A-Za-z0-9_-]+)*\/?$/),
  })
  .strict();
const count = z
  .object({ value: epoch, precision: z.enum(["exact", "at-least"]) })
  .strict();
const release = z
  .object({ version: z.string().min(1), publishedAt: epoch })
  .strict();
const unavailable = [
  z.object({ status: z.literal("forbidden") }).strict(),
  z.object({ status: z.literal("not-used") }).strict(),
  z
    .object({
      status: z.literal("failed"),
      code: z.enum(["SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE"]),
      retryable: z.boolean(),
    })
    .strict(),
] as const;
function state<T extends z.ZodType>(value: T) {
  return z.union([
    z.object({ status: z.literal("ready"), value }).strict(),
    ...unavailable,
  ]);
}
export const workServicesSchema = z
  .object({
    li1: state(z.object({ links: count }).strict()),
    banner: state(z.object({ live: count, scheduled: count }).strict()),
    logset: state(
      z
        .object({ latest: release.nullable(), next: release.nullable() })
        .strict(),
    ),
    clip: state(z.object({ attention: count, unresolved: count }).strict()),
  })
  .strict();
export const summaryResponseSchema = z
  .object({
    asOf: epoch,
    works: z
      .array(workTargetSchema.extend({ services: workServicesSchema }).strict())
      .max(100),
  })
  .strict();
export const searchResultSchema = z
  .object({
    id: z.string().min(1),
    group: z.enum([
      "screens",
      "actions",
      "circles",
      "works",
      "links",
      "banners",
      "entries",
      "clips",
      "members",
    ]),
    service: z.enum(["account", "li1", "banner", "logset", "clip"]),
    title: z.string().min(1),
    subtitle: z.string().optional(),
    href: z.url(),
    circleId: z.uuid().optional(),
    workId: z.uuid().optional(),
  })
  .strict()
  .refine((result) => {
    if (["links", "banners", "entries", "clips"].includes(result.group)) {
      const services: Record<string, string> = {
        links: "li1",
        banners: "banner",
        entries: "logset",
        clips: "clip",
      };
      if (
        result.service === "account" ||
        result.service !== services[result.group] ||
        !result.circleId
      ) return false;
    }
    try {
      safeSearchResultUrl(result.service, result.href, result);
      return true;
    } catch {
      return false;
    }
  });
export const searchResponseSchema = z
  .object({
    results: z.array(searchResultSchema).max(50),
    services: z
      .object({
        li1: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
        banner: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
        logset: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
        clip: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
      })
      .strict(),
    hasMore: z.boolean(),
  })
  .strict();
export const issuedLinkSchema = z
  .object({
    id: z.uuid(),
    code: z.string().min(1).max(200),
    fixedUrl: z.url(),
    destinationUrl: z.url(),
    workId: z.uuid(),
    source: z.enum(["banner", "logset"]),
  })
  .strict();
export const bannerLi1LinkItemSchema = z
  .object({
    id: z.string().min(1),
    code: z.string().min(1).max(200),
    shortUrl: z.url(),
    destinationUrl: z.url(),
    memo: z.string(),
    workId: z.uuid().nullable(),
    status: z.enum(["active", "disabled"]),
  })
  .strict();
export const bannerLi1LinksResponseSchema = z
  .object({
    links: z.array(bannerLi1LinkItemSchema).max(100),
  })
  .strict();
export const readAuthorizationSchema = z
  .object({
    account: z.object({ id: z.uuid() }).strict(),
    circles: z
      .array(
        z
          .object({
            id: z.uuid(),
            permissions: z.array(z.literal("banner.view")).max(1),
            works: z.array(z.object({ id: z.uuid() }).strict()),
            workScoped: z.boolean().optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .refine(
    (a) =>
      new Set(a.circles.map((c) => c.id)).size === a.circles.length &&
      a.circles.every(
        (c) => new Set(c.works.map((w) => w.id)).size === c.works.length,
      ),
  );
export const serviceSummarySchema = summaryRequestSchema
  .extend({ authorization: readAuthorizationSchema, asOf: epoch })
  .strict();
export const serviceSearchSchema = searchRequestSchema
  .extend({ authorization: readAuthorizationSchema })
  .strict();
