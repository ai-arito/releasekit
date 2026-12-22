import { z } from "zod";
import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";

const integer = z.number().int().nonnegative().safe();
export const workTargetSchema = z.object({ circleId: z.uuid(), workId: z.uuid() }).strict();
export const savedContextSchema = workTargetSchema.extend({ workId: z.uuid().nullable() }).strict().nullable();
export const summaryRequestSchema = z.object({ targets: z.array(workTargetSchema).min(1).max(CROSS_SERVICE_LIMITS.summaryTargets)
  .refine(values => new Set(values.map(v => `${v.circleId}:${v.workId}`)).size === values.length) }).strict();
export const searchRequestSchema = z.object({ query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery), context: savedContextSchema,
  limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults) }).strict();
export const readAuthorizationSchema = z.object({ account: z.object({ id: z.uuid() }).strict(), circles: z.array(z.object({ id: z.uuid(),
  permissions: z.array(z.enum(["clip.view", "clip.raw.view"])).max(2).refine(values => new Set(values).size === values.length),
  works: z.array(z.object({ id: z.uuid() }).strict()).max(1000).refine(values => new Set(values.map(v => v.id)).size === values.length),
}).strict()).max(1000).refine(values => new Set(values.map(v => v.id)).size === values.length) }).strict();
export const serviceSummaryRequestSchema = summaryRequestSchema.extend({ authorization: readAuthorizationSchema, asOf: integer }).strict();
export const serviceSearchRequestSchema = searchRequestSchema.extend({ authorization: readAuthorizationSchema }).strict();
