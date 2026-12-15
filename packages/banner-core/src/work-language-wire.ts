import { z } from "zod";

export const PROTOCOL = 2 as const;
export const MAX_REVISION = Number.MAX_SAFE_INTEGER;
export const MAX_BODY_BYTES = 16 * 1024;
export const OUTER_DEADLINE_MS = 10_000;
export const RPC_DEADLINE_MS = 5_000;
export const PENDING_CODES = [
  "PENDING", "UNAVAILABLE", "TIMEOUT", "INVALID_RESPONSE",
  "CONFLICT", "CACHE_PENDING", "SUPERSEDED",
] as const;

const scopeShape = { circleId: z.uuid(), workId: z.uuid() };
const operationId = z.uuid().refine((v) => v === v.toLowerCase());
const revision = z.number().int().min(1).max(MAX_REVISION);
const payloadHash = z.string().regex(/^[0-9a-f]{64}$/);
const canonicalLocale = z.string().min(1).max(63).refine((v) => {
  try {
    const canonical = Intl.getCanonicalLocales(v);
    return canonical.length === 1 && canonical[0] === v;
  } catch { return false; }
});
const settingsShape = {
  primaryLocale: canonicalLocale,
  locales: z.array(canonicalLocale).min(1).max(20),
};
function checkSettings(
  v: { primaryLocale: string; locales: string[] },
  ctx: z.RefinementCtx,
) {
  if (new Set(v.locales).size !== v.locales.length) {
    ctx.addIssue({ code: "custom", path: ["locales"], message: "Duplicate locale" });
  }
  if (!v.locales.includes(v.primaryLocale)) {
    ctx.addIssue({ code: "custom", path: ["primaryLocale"], message: "Primary locale absent" });
  }
}
export const settingsSchema = z.object(settingsShape).strict().superRefine(checkSettings);
const settingsFrameShape = {
  protocol: z.literal(PROTOCOL), ...scopeShape, ...settingsShape, payloadHash,
};
export const validateRequestSchema = z.object(settingsFrameShape).strict().superRefine(checkSettings);
const unconfigured = z.object({
  protocol: z.literal(PROTOCOL), ...scopeShape, configured: z.literal(false),
}).strict();
const baseline = z.object({
  ...settingsFrameShape, configured: z.literal(true),
  revision: z.literal(0), operationId: z.null(),
}).strict().superRefine(checkSettings);
const positiveCurrent = z.object({
  ...settingsFrameShape, configured: z.literal(true), revision, operationId,
}).strict().superRefine(checkSettings);
export const currentResponseSchema = z.object({
  data: z.union([unconfigured, baseline, positiveCurrent]),
}).strict();
const positiveShape = { ...settingsFrameShape, revision, operationId };
export const applyRequestSchema = z.object(positiveShape).strict().superRefine(checkSettings);
const applied = z.object({
  ...positiveShape, result: z.enum(["applied", "duplicate"]), cachePending: z.boolean(),
}).strict().superRefine(checkSettings);
const superseded = z.object({
  ...positiveShape, result: z.literal("superseded"), cachePending: z.literal(false),
}).strict().superRefine(checkSettings);
export const applyResponseSchema = z.object({ data: z.union([applied, superseded]) }).strict();
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsFrame = z.infer<typeof validateRequestSchema>;
export type ApplyFrame = z.infer<typeof applyRequestSchema>;
export type CurrentFrame = z.infer<typeof currentResponseSchema>["data"];
export type ApplyReceipt = z.infer<typeof applyResponseSchema>["data"];

export class WireError extends Error {
  constructor(public readonly code: typeof PENDING_CODES[number] = "INVALID_RESPONSE") { super(code); }
}
function strict<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new WireError();
  return parsed.data;
}
export function canonicalPayload(v: Settings & { circleId: string; workId: string }): string {
  return JSON.stringify({ circleId: v.circleId, workId: v.workId,
    primaryLocale: v.primaryLocale, locales: v.locales });
}
export async function hashPayload(v: Settings & { circleId: string; workId: string }): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalPayload(v));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function verified<T extends SettingsFrame>(v: T): Promise<T> {
  if (await hashPayload(v) !== v.payloadHash) throw new WireError();
  return v;
}
function sameSettings(a: SettingsFrame, b: SettingsFrame): boolean {
  return a.protocol === b.protocol && a.circleId === b.circleId && a.workId === b.workId
    && a.primaryLocale === b.primaryLocale && JSON.stringify(a.locales) === JSON.stringify(b.locales)
    && a.payloadHash === b.payloadHash;
}
export function sameOperation(a: ApplyFrame, b: ApplyFrame): boolean {
  return sameSettings(a, b) && a.revision === b.revision && a.operationId === b.operationId;
}
export async function parseValidateRequest(v: unknown): Promise<SettingsFrame> {
  return verified(strict(validateRequestSchema, v));
}
export async function parseCurrentResponse(v: unknown, scope: { circleId: string; workId: string }): Promise<CurrentFrame> {
  const parsed = strict(currentResponseSchema, v).data;
  if (parsed.circleId !== scope.circleId || parsed.workId !== scope.workId) throw new WireError();
  if (parsed.configured) await verified(parsed);
  return parsed;
}
export async function parseApplyRequest(v: unknown): Promise<ApplyFrame> {
  return verified(strict(applyRequestSchema, v));
}
