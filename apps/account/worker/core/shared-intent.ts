import { z } from "zod";
import {
  INTENT_TEXT_MAX_LENGTH,
  SETTINGS_SCREEN_IDS,
  settingsScreenPath,
  type IntentNavigationResult,
  type IntentNavigationSelection,
  type IntentNavigationStatus,
} from "../../shared/settings-navigation";
import { now } from "./crypto";
import { dailyBudgetAdjustment, enforceBindingRateLimit, enforceRateLimit, reserveDailyBudget } from "./db";
import { ApiError } from "./http";
import {
  INTENT_REQUEST_RETENTION_MS,
  INTENT_SELECTION_WINDOW_MS,
  availableSettingsScreens,
  classifyIntent,
  estimateClefInputTokens,
  intentNavigationConfig,
  parseScreenIds,
} from "./intent-navigation";
import type { Bindings } from "../types";

const targetId = z.uuid();
const targetSchema = {
  circleId: targetId.optional(),
  workId: targetId.optional(),
};

export const intentSchema = z.object({
  text: z.string().trim().min(1).max(INTENT_TEXT_MAX_LENGTH),
  ...targetSchema,
}).strict();

export const selectSchema = z.object({
  screenId: z.enum(SETTINGS_SCREEN_IDS),
  ...targetSchema,
}).strict();

export function intentStatus(env: Bindings): IntentNavigationStatus {
  return intentNavigationConfig(env) ? { enabled: true } : { enabled: false, reason: "not_configured" };
}

export async function requestIntent(env: Bindings, userId: string, input: z.infer<typeof intentSchema>, requestLogId: string, developerMode: boolean): Promise<IntentNavigationResult> {
  const config = intentNavigationConfig(env);
  if (!config) {
    throw new ApiError(503, "INTENT_NAVIGATION_NOT_CONFIGURED", "「やりたいこと」からの案内は設定されていないため使えません。メニューから設定画面を開いてください。");
  }
  const user = { id: userId };
  await enforceBindingRateLimit(env.INTENT_NAV_USER_LIMITER, `intent-navigation:minute:${user.id}`);
  await enforceRateLimit(env.DB, `intent-navigation:day:${user.id}`, 100, 24 * 60 * 60);

  const target = { circleId: input.circleId, workId: input.workId };
  const startedAt = now();
  const { screens: candidates, monthlyTokens } = await availableSettingsScreens(env.DB, user.id, target, developerMode, startedAt);
  if (monthlyTokens >= config.monthlyInputTokenLimit) {
    throw new ApiError(503, "INTENT_NAVIGATION_BUDGET_EXCEEDED", "今月の利用上限に達したため、「やりたいこと」からの案内を一時停止しています。メニューから設定画面を開いてください。");
  }
  const estimatedInputTokens = estimateClefInputTokens(input.text, candidates);
  if (!await reserveDailyBudget(env.DB, "clef_input_tokens", estimatedInputTokens, config.dailyInputTokenLimit, startedAt)) {
    throw new ApiError(503, "INTENT_NAVIGATION_BUDGET_EXCEEDED", "本日の利用上限に達したため、「やりたいこと」からの案内を一時停止しています。メニューから設定画面を開いてください。");
  }

  const classification = await classifyIntent(config, input.text, candidates);
  const finishedAt = now();
  const requestId = crypto.randomUUID();
  const succeeded = "screenIds" in classification ? classification : null;
  const adjustment = succeeded && dailyBudgetAdjustment(env.DB, "clef_input_tokens", succeeded.inputTokens - estimatedInputTokens, startedAt);
  const record = env.DB.prepare(
    `INSERT INTO intent_navigation_requests (
       id, user_id, circle_id, work_id, outcome, candidate_screen_ids, suggested_screen_ids,
       model, input_tokens, output_tokens, latency_ms, created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    requestId,
    user.id,
    target.circleId ?? null,
    target.workId ?? null,
    classification.outcome,
    JSON.stringify(candidates.map((screen) => screen.id)),
    JSON.stringify(succeeded ? succeeded.screenIds : []),
    succeeded?.model ?? null,
    succeeded?.inputTokens ?? null,
    succeeded?.outputTokens ?? null,
    finishedAt - startedAt,
    startedAt,
    startedAt + INTENT_REQUEST_RETENTION_MS,
  );
  await env.DB.batch(adjustment ? [adjustment, record] : [record]);

  if (!("screenIds" in classification)) {
    console.error(JSON.stringify({
      message: "intent navigation classification failed",
      outcome: classification.outcome,
      reason: classification.reason,
      requestId: requestLogId,
    }));
    if (classification.outcome === "ai_rate_limited") {
      throw new ApiError(503, "INTENT_NAVIGATION_AI_BUSY", "AIが混み合っているため判定できませんでした。少し待ってからもう一度お試しいただくか、メニューから設定画面を開いてください。");
    }
    throw new ApiError(503, "INTENT_NAVIGATION_AI_UNAVAILABLE", "AIに接続できなかったため判定できませんでした。メニューから設定画面を開いてください。");
  }
  const result: IntentNavigationResult = {
    requestId,
    outcome: classification.outcome,
    screenIds: classification.screenIds,
  };
  return result;
}

export async function selectIntent(env: Bindings, userId: string, requestId: string, input: z.infer<typeof selectSchema>, developerMode: boolean): Promise<IntentNavigationSelection> {
  const user = { id: userId };
  const row = await env.DB.prepare(
    `SELECT circle_id, work_id, suggested_screen_ids, created_at
     FROM intent_navigation_requests WHERE id = ? AND user_id = ?`,
  ).bind(requestId, user.id).first<{
    circle_id: string | null; work_id: string | null; suggested_screen_ids: string; created_at: number;
  }>();
  if (!row) throw new ApiError(404, "INTENT_REQUEST_NOT_FOUND", "候補が見つかりません。もう一度探してください。");
  const current = now();
  if (current - row.created_at > INTENT_SELECTION_WINDOW_MS) {
    throw new ApiError(410, "INTENT_REQUEST_EXPIRED", "候補の有効期限が切れました。もう一度探してください。");
  }
  if (!parseScreenIds(row.suggested_screen_ids).includes(input.screenId)) {
    throw new ApiError(422, "INTENT_SCREEN_NOT_SUGGESTED", "表示した候補以外の画面は開けません。");
  }
  if ((input.circleId ?? null) !== row.circle_id || (input.workId ?? null) !== row.work_id) {
    throw new ApiError(409, "INTENT_TARGET_CHANGED", "作業対象が変わりました。もう一度探してください。");
  }
  const target = { circleId: input.circleId, workId: input.workId };
  const { screens: available } = await availableSettingsScreens(env.DB, user.id, target, developerMode);
  if (!available.some((screen) => screen.id === input.screenId)) {
    throw new ApiError(403, "INTENT_SCREEN_NOT_PERMITTED", "現在の権限ではこの画面を開けません。権限が変わった可能性があります。");
  }
  await env.DB.prepare(
    "UPDATE intent_navigation_requests SET selected_screen_id = ?, selected_at = ? WHERE id = ? AND user_id = ?",
  ).bind(input.screenId, current, requestId, user.id).run();
  const selection: IntentNavigationSelection = {
    screenId: input.screenId,
    path: settingsScreenPath(input.screenId, target),
  };
  return selection;
}
