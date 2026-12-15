import { CROSS_SERVICE_LIMITS, HUB_SERVICES, SETTINGS_SCREEN_IDS } from "@service-arito/brand/contracts";
import { z } from "zod";
import { LINK_CODE_PATTERN } from "./link-code";

export const savedContextSchema = z.object({ circleId: z.uuid(), workId: z.uuid().nullable() }).strict().nullable();
export const contextSnapshotSchema = z.object({
  context: savedContextSchema, revision: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative().nullable(),
}).strict();
export const contextRevisionSchema = z.object({ revision: z.number().int().nonnegative() }).strict();
export const saveContextSchema = z.object({ context: savedContextSchema, expectedRevision: z.number().int().nonnegative() }).strict();
export const workTargetSchema = z.object({ circleId: z.uuid(), workId: z.uuid() }).strict();
export const summaryRequestSchema = z.object({ targets: z.array(workTargetSchema).min(1).max(CROSS_SERVICE_LIMITS.summaryTargets)
  .refine(targets => new Set(targets.map(t => `${t.circleId}:${t.workId}`)).size === targets.length) }).strict();
const count = z.object({ value: z.number().int().nonnegative(), precision: z.enum(["exact", "at-least"]) }).strict();
const release = z.object({ version: z.string().min(1), publishedAt: z.number().int().nonnegative() }).strict().nullable();
function summaryState<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), value }).strict(),
    z.object({ status: z.literal("forbidden") }).strict(),
    z.object({ status: z.literal("not-used") }).strict(),
    z.object({ status: z.literal("failed"), code: z.enum(["SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE"]), retryable: z.boolean() }).strict(),
  ]);
}
export const summaryResponseSchema = z.object({
  asOf: z.number().int().nonnegative(),
  works: z.array(workTargetSchema.extend({ services: z.object({
    li1: summaryState(z.object({ links: count }).strict()),
    banner: summaryState(z.object({ live: count, scheduled: count }).strict()),
    logset: summaryState(z.object({ latest: release, next: release }).strict()),
    clip: summaryState(z.object({ attention: count, unresolved: count }).strict()),
  }).strict() }).strict()).max(CROSS_SERVICE_LIMITS.summaryTargets),
}).strict();
export const searchRequestSchema = z.object({
  query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery), context: savedContextSchema,
  limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults),
}).strict();
export const searchResponseSchema = z.object({
  results: z.array(z.object({
    id: z.string().min(1), group: z.enum(["screens", "actions", "circles", "works", "links", "banners", "entries", "clips", "members"]),
    service: z.enum(["account", ...HUB_SERVICES]), title: z.string().min(1), subtitle: z.string().optional(), href: z.url(),
    circleId: z.uuid().optional(), workId: z.uuid().optional(),
  }).strict()).max(CROSS_SERVICE_LIMITS.searchResults),
  services: z.object({ li1: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
    banner: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
    logset: z.enum(["ready", "forbidden", "not-used", "failed"]).optional(),
    clip: z.enum(["ready", "forbidden", "not-used", "failed"]).optional() }).strict(),
  hasMore: z.boolean(),
}).strict();
export const themeRequestSchema = z.object({ theme: z.enum(["system", "light", "dark"]) }).strict();
export const themeResponseSchema = themeRequestSchema.extend({ updated: z.literal(true) }).strict();
export const intentStatusSchema = z.discriminatedUnion("enabled", [z.object({ enabled: z.literal(true) }).strict(),
  z.object({ enabled: z.literal(false), reason: z.literal("not_configured") }).strict()]);
export const intentRequestSchema = z.object({ text: z.string().trim().min(1).max(200), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const intentResultSchema = z.object({ requestId: z.uuid(), outcome: z.enum(["screen", "none", "undetermined"]), screenIds: z.array(z.enum(SETTINGS_SCREEN_IDS)).max(12) }).strict()
  .refine(result => new Set(result.screenIds).size === result.screenIds.length && (result.outcome === "screen" ? result.screenIds.length === 1 : result.outcome === "none" ? result.screenIds.length === 0 : result.screenIds.length <= 3));
export const intentSelectionSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), path: z.string().regex(/^\/app\/(?:account\/(?:profile|security|integrations)|circles(?:\/[a-f0-9-]{36}\/(?:members|permissions|works(?:\/[a-f0-9-]{36})?|integrations|settings))?)$/u) }).strict();
export const intentSelectRequestSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();

export const li1ReadAuthorizationSchema = z.object({ account: z.object({ id: z.uuid() }).strict(), circles: z.array(z.object({
  id: z.uuid(), permissions: z.array(z.literal("link.view")), works: z.array(z.object({ id: z.uuid() }).strict()).max(10000),
}).strict()).max(100) }).strict();
export const li1SummaryRequestSchema = summaryRequestSchema.extend({
  authorization: li1ReadAuthorizationSchema, asOf: z.number().int().nonnegative(),
}).strict();
export const li1SearchRequestSchema = searchRequestSchema.extend({ authorization: li1ReadAuthorizationSchema }).strict();
export const li1LinkListRequestSchema = z.object({
  circleId: z.uuid(),
  workId: z.uuid().nullable().optional(),
  query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();
export const serviceLinkIssueSchema = z.object({ source: z.enum(["banner", "logset"]), userId: z.uuid(), circleId: z.uuid(), workId: z.uuid(),
  destinationUrl: z.url().max(2048), issuanceId: z.string().min(1).max(200),
}).strict();
export const backfillSourcesSchema = z.object({ migrationId: z.string().min(1).max(200), dryRun: z.boolean(),
  records: z.array(z.object({ code: z.string().regex(LINK_CODE_PATTERN), circleId: z.uuid(), workId: z.uuid().nullable(),
    source: z.enum(["banner", "logset"]), evidenceId: z.string().min(1).max(200) }).strict()).min(1).max(100),
}).strict();
