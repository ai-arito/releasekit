import { z } from "zod";
import {
  SETTINGS_SCREENS,
  isSettingsScreenId,
  settingsScreenAvailable,
  type SettingsScreen,
  type SettingsScreenId,
  type SettingsScreenTarget,
} from "../../shared/settings-navigation";
import type { Bindings } from "../types";
import { ApiError } from "./http";
import { permissionsForUser } from "./permissions";
import { readBoundedJson } from "./bounded-json";

const CLEF_BINDING_MODEL = "@cf/cloudflare/clef";
export const CLEF_MODEL = "clef";
const CLEF_TIMEOUT_MS = 5_000;

const CONFIDENCE_FLOOR = 0.5;
const MULTIPLE_INTENT_THRESHOLD = 0.5;
const SUGGESTION_MIN_PROBABILITY = 0.1;
const MAX_SUGGESTIONS = 3;

const NONE_OPTION = "none";

export const INTENT_REQUEST_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const INTENT_SELECTION_WINDOW_MS = 10 * 60 * 1000;

export type IntentNavigationConfig = {
  ai: Ai;
  monthlyInputTokenLimit: number;
  dailyInputTokenLimit: number;
};

export function intentNavigationConfig(env: Bindings): IntentNavigationConfig | null {
  if (env.INTENT_NAVIGATION_ENABLED !== "true" || !env.AI) return null;
  const monthlyInputTokenLimit = Number(env.INTENT_NAVIGATION_MONTHLY_INPUT_TOKEN_LIMIT);
  if (!Number.isSafeInteger(monthlyInputTokenLimit) || monthlyInputTokenLimit <= 0) {
    throw new Error("INTENT_NAVIGATION_MONTHLY_INPUT_TOKEN_LIMIT must be a positive integer");
  }
  const dailyInputTokenLimit = Number(env.INTENT_NAVIGATION_DAILY_INPUT_TOKEN_LIMIT);
  if (!Number.isSafeInteger(dailyInputTokenLimit) || dailyInputTokenLimit <= 0) {
    throw new Error("INTENT_NAVIGATION_DAILY_INPUT_TOKEN_LIMIT must be a positive integer");
  }
  return { ai: env.AI, monthlyInputTokenLimit, dailyInputTokenLimit };
}

export async function availableSettingsScreens(
  db: D1Database,
  userId: string,
  target: SettingsScreenTarget,
): Promise<SettingsScreen[]> {
  if (target.workId && !target.circleId) {
    throw new ApiError(422, "INVALID_TARGET", "作業対象を選び直してください。");
  }
  const userRow = await db.prepare(
    "SELECT developer_mode FROM users WHERE id = ? AND status = 'active'",
  ).bind(userId).first<{ developer_mode: number }>();
  const developerMode = Boolean(userRow?.developer_mode);
  let permissions: ReadonlySet<string> | null = null;
  if (target.circleId) {
    const authorization = await permissionsForUser(db, userId, target.circleId);
    permissions = authorization.permissions;
    if (target.workId) {
      if (!permissions.has("work.view")) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
      const work = await db.prepare(
        "SELECT id FROM works WHERE id = ? AND circle_id = ? AND status = 'active'",
      ).bind(target.workId, target.circleId).first<{ id: string }>();
      if (!work) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
    }
  }
  return SETTINGS_SCREENS.filter((screen) => settingsScreenAvailable(screen, target, permissions, developerMode));
}

export async function monthlyInputTokens(db: D1Database, current: number): Promise<number> {
  const date = new Date(current);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const row = await db.prepare(
    "SELECT COALESCE(SUM(input_tokens), 0) AS total FROM intent_navigation_requests WHERE created_at >= ?",
  ).bind(monthStart).first<{ total: number }>();
  return row?.total ?? 0;
}

const choiceAnswerSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
  confidence: z.number().min(0).max(1),
}).strict();

const clefResponseSchema = z.object({
  model: z.string(),
  answers: z.object({
    screen: choiceAnswerSchema,
    multiple: z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }).strict(),
  }).strict(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative().safe(),
    output_tokens: z.number().int().nonnegative().safe(),
  }),
});

export type ClefClassification =
  | {
      outcome: "screen" | "none" | "undetermined";
      screenIds: SettingsScreenId[];
      model: string;
      inputTokens: number;
      outputTokens: number;
    }
  | { outcome: "ai_unavailable" | "ai_rate_limited"; reason: string };

export function buildClefRequest(text: string, candidates: readonly SettingsScreen[]) {
  const criteria: Record<string, string> = {};
  for (const screen of candidates) criteria[screen.id] = screen.criterion;
  criteria[NONE_OPTION] = "None of the other options: the request is not about any of these settings screens, or it asks for something this account site does not manage.";
  return {
    model: CLEF_MODEL,
    state: { request: text },
    questions: {
      screen: {
        type: "choice",
        instructions: "The user wrote `request` (usually in Japanese) to find a settings screen. Which settings screen is where the user can do what `request` asks?",
        criteria,
      },
      multiple: {
        type: "noul",
        instructions: "Does `request` ask for two or more separate tasks?",
      },
    },
  };
}

export function estimateClefInputTokens(text: string, candidates: readonly SettingsScreen[]): number {
  const serialized = JSON.stringify(buildClefRequest(text, candidates));
  return Math.max(256, Math.ceil(serialized.length / 2));
}

export async function classifyIntent(
  config: IntentNavigationConfig,
  text: string,
  candidates: readonly SettingsScreen[],
): Promise<ClefClassification> {
  const signal = AbortSignal.timeout(CLEF_TIMEOUT_MS);
  let response: Response;
  try {
    const rawResponse = await config.ai.run(CLEF_BINDING_MODEL, buildClefRequest(text, candidates), {
      returnRawResponse: true, signal,
    });
    if (!(rawResponse instanceof Response)) return { outcome: "ai_unavailable", reason: "invalid_response" };
    response = rawResponse;
  } catch (error) {
    const timedOut = signal.aborted || (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"));
    return { outcome: "ai_unavailable", reason: timedOut ? "timeout" : "network" };
  }
  if (response.status === 429 || response.status === 529) {
    await response.body?.cancel();
    return { outcome: "ai_rate_limited", reason: `status_${response.status}` };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { outcome: "ai_unavailable", reason: `status_${response.status}` };
  }
  let payload: unknown;
  try {
    payload = await readBoundedJson(response, 64 * 1024, signal);
  } catch {
    return { outcome: "ai_unavailable", reason: signal.aborted ? "timeout" : "invalid_json" };
  }
  const parsed = clefResponseSchema.safeParse(payload);
  if (!parsed.success) return { outcome: "ai_unavailable", reason: "invalid_response" };
  const { model, answers, usage } = parsed.data;
  if (model !== CLEF_MODEL) return { outcome: "ai_unavailable", reason: "model_mismatch" };

  const allowed = new Set<string>([...candidates.map((screen) => screen.id), NONE_OPTION]);
  const returned = Object.keys(answers.screen.probabilities);
  if (!allowed.has(answers.screen.choice) || returned.length !== allowed.size || returned.some((key) => !allowed.has(key))) {
    return { outcome: "ai_unavailable", reason: "unexpected_option" };
  }
  const probabilities = Object.values(answers.screen.probabilities);
  if (Math.abs(probabilities.reduce((sum, probability) => sum + probability, 0) - 1) > 0.001
    || probabilities.some((probability) => probability > answers.screen.probabilities[answers.screen.choice]! + 0.000001)) {
    return { outcome: "ai_unavailable", reason: "inconsistent_probabilities" };
  }

  const ranked = candidates
    .map((screen) => ({ id: screen.id, probability: answers.screen.probabilities[screen.id] ?? 0 }))
    .sort((a, b) => b.probability - a.probability);
  const suggestions = ranked
    .filter((item) => item.probability >= SUGGESTION_MIN_PROBABILITY)
    .slice(0, MAX_SUGGESTIONS)
    .map((item) => item.id);
  const common = { model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };

  if (answers.multiple.noul >= MULTIPLE_INTENT_THRESHOLD || answers.screen.confidence < CONFIDENCE_FLOOR) {
    return { outcome: "undetermined", screenIds: suggestions, ...common };
  }
  if (answers.screen.choice === NONE_OPTION) return { outcome: "none", screenIds: [], ...common };
  const choice = answers.screen.choice;
  if (!isSettingsScreenId(choice)) return { outcome: "ai_unavailable", reason: "unexpected_option" };
  return { outcome: "screen", screenIds: [choice], ...common };
}

export function parseScreenIds(value: string): SettingsScreenId[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((item): item is SettingsScreenId => typeof item === "string" && isSettingsScreenId(item))) {
    throw new Error("stored screen ids are invalid");
  }
  return parsed;
}

export async function purgeExpiredIntentNavigationRequests(db: D1Database, current: number): Promise<number> {
  const result = await db.prepare("DELETE FROM intent_navigation_requests WHERE expires_at <= ?").bind(current).run();
  return result.meta.changes;
}
