import {
  bannerAccountDeletionSchema,
  deleteBannerAccountTarget,
  type BannerAccountDeletion,
} from "@service-arito/banner-core/worker";
import type { Bindings } from "../types";
import { createBannerWorkerRuntime } from "./runtime";

export const accountDeletionSchema = bannerAccountDeletionSchema;
export type AccountDeletion = BannerAccountDeletion;

export function deleteAccountTarget(env: Bindings, input: AccountDeletion): Promise<void> {
  return deleteBannerAccountTarget(createBannerWorkerRuntime(env), input);
}
