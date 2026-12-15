import {
  applyWorkLanguageChange as coreApplyWorkLanguageChange,
  getWorkLanguageSettings as coreGetWorkLanguageSettings,
  queueLegacyWorkLanguagePurges as coreQueueLegacyWorkLanguagePurges,
  reconcileWorkLanguageCacheReceipts as coreReconcileWorkLanguageCacheReceipts,
  validateWorkLanguageChange as coreValidateWorkLanguageChange,
  type ApplyFrame,
  type ApplyReceipt,
  type LanguageBudget,
  type SettingsFrame,
  type WorkLanguagePublicSettings,
} from "@service-arito/banner-core/worker";
import type { Bindings } from "../types";
import { createBannerWorkerRuntime } from "./runtime";

export type { WorkLanguagePublicSettings };

export function getWorkLanguageSettings(env: Bindings, workId: string): Promise<WorkLanguagePublicSettings | null> {
  return coreGetWorkLanguageSettings(env.DB, workId);
}

export function validateWorkLanguageChange(
  env: Bindings,
  input: SettingsFrame,
  budget?: LanguageBudget,
): Promise<void> {
  return coreValidateWorkLanguageChange(createBannerWorkerRuntime(env), input, budget);
}

export function applyWorkLanguageChange(
  env: Bindings,
  input: ApplyFrame,
  budget?: LanguageBudget,
): Promise<ApplyReceipt> {
  return coreApplyWorkLanguageChange(createBannerWorkerRuntime(env), input, budget);
}

export function queueLegacyWorkLanguagePurges(env: Bindings): Promise<void> {
  return coreQueueLegacyWorkLanguagePurges(env.DB);
}

export function reconcileWorkLanguageCacheReceipts(env: Bindings): Promise<void> {
  return coreReconcileWorkLanguageCacheReceipts(env.DB);
}
