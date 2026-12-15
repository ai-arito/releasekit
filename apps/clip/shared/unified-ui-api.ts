import { z } from "zod";
import { CROSS_SERVICE_LIMITS, HUB_SERVICES, SETTINGS_SCREEN_IDS } from "@service-arito/brand/contracts";

const integer = z.number().int().nonnegative().safe();
export const workTargetSchema = z.object({ circleId: z.uuid(), workId: z.uuid() }).strict();
export const savedContextSchema = workTargetSchema.extend({ workId: z.uuid().nullable() }).strict().nullable();
export const contextSnapshotSchema = z.object({ context: savedContextSchema, revision: integer, updatedAt: integer.nullable() }).strict();
export const contextErrorRevisionSchema = z.object({ revision: integer }).strict();
export const saveContextSchema = z.object({ context: savedContextSchema, expectedRevision: integer.max(Number.MAX_SAFE_INTEGER - 1) }).strict();
export const summaryRequestSchema = z.object({ targets: z.array(workTargetSchema).min(1).max(CROSS_SERVICE_LIMITS.summaryTargets)
  .refine(values => new Set(values.map(v => `${v.circleId}:${v.workId}`)).size === values.length) }).strict();
export const searchRequestSchema = z.object({ query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery), context: savedContextSchema,
  limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults) }).strict();
export const themeRequestSchema = z.object({ theme: z.enum(["system", "light", "dark"]) }).strict();
export const themeResponseSchema = themeRequestSchema.extend({ updated: z.literal(true) }).strict();
export const logoutResponseSchema = z.object({ loggedOut: z.literal(true), scope: z.enum(["local", "all"]) }).strict();
const unavailable = z.union([z.object({ status: z.literal("forbidden") }).strict(), z.object({ status: z.literal("not-used") }).strict(),
  z.object({ status: z.literal("failed"), code: z.enum(["SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE"]), retryable: z.boolean() }).strict()]);
const count = z.object({ value: integer, precision: z.enum(["exact", "at-least"]) }).strict();
const summaryState = <T extends z.ZodType>(value: T) => z.union([z.object({ status: z.literal("ready"), value }).strict(), unavailable]);
const release = z.object({ version: z.string().min(1), publishedAt: integer }).strict().nullable();
export const clipSummarySchema = summaryState(z.object({ attention: count, unresolved: count }).strict());
export const workSummarySchema = workTargetSchema.extend({ services: z.object({
  li1: summaryState(z.object({ links: count }).strict()),
  banner: summaryState(z.object({ live: count, scheduled: count }).strict()),
  logset: summaryState(z.object({ latest: release, next: release }).strict()), clip: clipSummarySchema,
}).strict() }).strict();
export const summaryResponseSchema = z.object({ asOf: integer, works: z.array(workSummarySchema).max(CROSS_SERVICE_LIMITS.summaryTargets) }).strict();
export const searchResultSchema = z.object({ id: z.string().min(1), group: z.enum(["screens", "actions", "circles", "works", "links", "banners", "entries", "clips", "members"]),
  service: z.enum(["account", ...HUB_SERVICES]), title: z.string().min(1), subtitle: z.string().optional(), href: z.url(),
  circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const searchResponseSchema = z.object({ results: z.array(searchResultSchema).max(CROSS_SERVICE_LIMITS.searchResults),
  services: z.partialRecord(z.enum(HUB_SERVICES), z.enum(["ready", "forbidden", "not-used", "failed"])), hasMore: z.boolean() }).strict();
export const intentRequestSchema = z.object({ text: z.string().trim().min(1).max(200), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const intentStatusSchema = z.union([z.object({ enabled: z.literal(true) }).strict(),
  z.object({ enabled: z.literal(false), reason: z.literal("not_configured") }).strict()]);
export const intentResponseSchema = z.object({ requestId: z.uuid(), outcome: z.enum(["screen", "none", "undetermined"]),
  screenIds: z.array(z.enum(SETTINGS_SCREEN_IDS)).max(SETTINGS_SCREEN_IDS.length) }).strict()
  .refine(value => new Set(value.screenIds).size === value.screenIds.length && (value.outcome === "screen" ? value.screenIds.length > 0 : value.screenIds.length === 0));
export const intentSelectSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const intentSelectionSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), path: z.string().regex(/^\/app(?:\/|$)/u).max(2048) }).strict();
export const readAuthorizationSchema = z.object({ account: z.object({ id: z.uuid() }).strict(), circles: z.array(z.object({ id: z.uuid(),
  permissions: z.array(z.enum(["clip.view", "clip.raw.view"])).max(2).refine(values => new Set(values).size === values.length),
  works: z.array(z.object({ id: z.uuid() }).strict()).max(1000).refine(values => new Set(values.map(v => v.id)).size === values.length),
}).strict()).max(1000).refine(values => new Set(values.map(v => v.id)).size === values.length) }).strict();
export const serviceSummaryRequestSchema = summaryRequestSchema.extend({ authorization: readAuthorizationSchema, asOf: integer }).strict();
export const serviceSearchRequestSchema = searchRequestSchema.extend({ authorization: readAuthorizationSchema }).strict();
