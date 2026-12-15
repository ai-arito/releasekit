import { safeReturnUrl } from "@service-arito/brand";
import { z } from "zod";
import { CROSS_SERVICE_LIMITS, HUB_SERVICES, SETTINGS_SCREEN_IDS, safeSearchResultUrl } from "@service-arito/brand/contracts";

const uniqueIds = <T extends { id: string }>(items: readonly T[]) => new Set(items.map(item => item.id)).size === items.length;
export const workTargetSchema = z.object({ circleId: z.uuid(), workId: z.uuid() }).strict();
export const savedWorkContextSchema = z.object({ circleId: z.uuid(), workId: z.uuid().nullable() }).strict().nullable();
export const workContextSnapshotSchema = z.object({ context: savedWorkContextSchema, revision: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative().nullable() }).strict();
export const workContextRevisionSchema = z.object({ revision: z.number().int().nonnegative().safe() }).strict();
export const saveWorkContextSchema = z.object({ context: savedWorkContextSchema, expectedRevision: z.number().int().nonnegative() }).strict();
export const workSummaryRequestSchema = z.object({ targets: z.array(workTargetSchema).min(1).max(CROSS_SERVICE_LIMITS.summaryTargets) }).strict().refine(input => new Set(input.targets.map(target => `${target.circleId}:${target.workId}`)).size === input.targets.length);
const unavailable = [
  z.object({ status: z.literal("forbidden") }).strict(),
  z.object({ status: z.literal("not-used") }).strict(),
  z.object({ status: z.literal("failed"), code: z.enum(["SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE"]), retryable: z.boolean() }).strict(),
] as const;
const state = <T extends z.ZodType>(value: T) => z.discriminatedUnion("status", [z.object({ status: z.literal("ready"), value }).strict(), ...unavailable]);
const count = z.object({ value: z.number().int().nonnegative().safe(), precision: z.enum(["exact", "at-least"]) }).strict();
const release = z.object({ version: z.string().min(1).max(100), publishedAt: z.number().int().nonnegative().safe() }).strict();
export const logsetSummarySchema = state(z.object({ latest: release.nullable(), next: release.nullable() }).strict());
export const workSummaryResponseSchema = z.object({
  asOf: z.number().int().nonnegative().safe(),
  works: z.array(workTargetSchema.extend({ services: z.object({
    li1: state(z.object({ links: count }).strict()),
    banner: state(z.object({ live: count, scheduled: count }).strict()),
    logset: logsetSummarySchema,
    clip: state(z.object({ attention: count, unresolved: count }).strict()),
  }).strict() })).max(CROSS_SERVICE_LIMITS.summaryTargets),
}).strict();
export const paletteSearchRequestSchema = z.object({ query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery), context: savedWorkContextSchema, limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults) }).strict();
const searchResult = z.object({
  id: z.string().min(1).max(256), group: z.enum(["screens", "actions", "circles", "works", "links", "banners", "entries", "clips", "members"]),
  service: z.enum(["account", ...HUB_SERVICES]), title: z.string().min(1).max(1000), subtitle: z.string().max(1000).optional(), href: z.url(), circleId: z.uuid().optional(), workId: z.uuid().optional(),
}).strict().refine(value => {
  try {
    if (value.service !== "account" && value.group === "screens" && value.id !== `${value.service}:screen:overview`) return false;
    safeSearchResultUrl(value.service, value.href, value);
    return true;
  } catch { return false; }
});
export const paletteSearchResponseSchema = z.object({ results: z.array(searchResult).max(CROSS_SERVICE_LIMITS.searchResults), services: z.partialRecord(z.enum(HUB_SERVICES), z.enum(["ready", "forbidden", "not-used", "failed"])), hasMore: z.boolean() }).strict().refine(value => uniqueIds(value.results));
export const themeSaveSchema = z.object({ theme: z.enum(["system", "light", "dark"]) }).strict();
export const themeSaveResponseSchema = themeSaveSchema.extend({ updated: z.literal(true) });
export const intentStatusSchema = z.discriminatedUnion("enabled", [z.object({ enabled: z.literal(true) }).strict(), z.object({ enabled: z.literal(false), reason: z.literal("not_configured") }).strict()]);
export const intentRequestSchema = z.object({ text: z.string().trim().min(1).max(CROSS_SERVICE_LIMITS.searchQuery), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const intentSelectionRequestSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), circleId: z.uuid().optional(), workId: z.uuid().optional() }).strict();
export const intentResultSchema = z.object({ requestId: z.uuid(), outcome: z.enum(["screen", "none", "undetermined"]), screenIds: z.array(z.enum(SETTINGS_SCREEN_IDS)).max(12) }).strict().refine(value =>
  new Set(value.screenIds).size === value.screenIds.length && (value.outcome === "screen" ? value.screenIds.length > 0 : value.screenIds.length === 0));
export const intentSelectionSchema = z.object({ screenId: z.enum(SETTINGS_SCREEN_IDS), path: z.string().regex(/^\/app(?:\/|$)/u) }).strict().refine(value => {
  try { return safeReturnUrl(`https://account.releasekit.example.com${value.path}`) !== undefined; } catch { return false; }
});
export const logsetReadAuthorizationSchema = z.object({ account: z.object({ id: z.uuid() }).strict(), circles: z.array(z.object({ id: z.uuid(), permissions: z.array(z.literal("logset.view")).max(1), works: z.array(z.object({ id: z.uuid() }).strict()).refine(uniqueIds) }).strict()).max(100).refine(uniqueIds) }).strict();
export const logsetServiceSummaryRequestSchema = workSummaryRequestSchema.safeExtend({ authorization: logsetReadAuthorizationSchema, asOf: z.number().int().nonnegative().safe() });
export const logsetServiceSearchRequestSchema = paletteSearchRequestSchema.extend({ authorization: logsetReadAuthorizationSchema });

export function summaryMatchesTargets(value: z.infer<typeof workSummaryResponseSchema>, targets: readonly z.infer<typeof workTargetSchema>[]): boolean {
  return value.works.length === targets.length && value.works.every((work, index) => work.circleId === targets[index]?.circleId && work.workId === targets[index]?.workId);
}
