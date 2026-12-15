import {
  accountDeletionSchema,
  applyAccountWorkLanguages as applyAccountWorkLanguagesCore,
  createEntry as createEntryCore,
  deleteAccountDeletedData as deleteAccountDeletedDataCore,
  deleteEntry as deleteEntryCore,
  deleteOutput as deleteOutputCore,
  getDashboardBootstrap as getDashboardBootstrapCore,
  getOutput as getOutputCore,
  issueOutputLi1Link as issueOutputLi1LinkCore,
  listOutputs as listOutputsCore,
  saveOutputSettings as saveOutputSettingsCore,
  updateEntry as updateEntryCore,
  validateAccountWorkLanguages as validateAccountWorkLanguagesCore,
  type AccountDeletion,
  type ChangelogEntry,
  type DashboardBootstrap as CoreDashboardBootstrap,
  type EntryInput,
  type EntryRow,
  type ManagedOutput,
  type OutputDetail,
  type OutputRow,
  type OutputSettingsInput,
  type WorkLanguageApplyFrame,
  type WorkLanguageDeadline,
  type WorkLanguageReceipt,
  type WorkLanguageSettingsFrame,
} from "@service-arito/logset-core/worker";
import type { AccountAuthorization, Bindings, LogsetAuthorizationContext } from "../types";
import { createLogsetRuntime } from "./runtime";

export { accountDeletionSchema };
export type { ChangelogEntry, EntryRow, ManagedOutput, OutputDetail, OutputRow };
export type DashboardBootstrap = CoreDashboardBootstrap<AccountAuthorization>;

export function listOutputs(env: Bindings, authorization: LogsetAuthorizationContext): Promise<ManagedOutput[]> {
  return listOutputsCore(createLogsetRuntime(env), authorization);
}

export function getDashboardBootstrap(
  env: Bindings,
  authorization: AccountAuthorization,
  search: string,
): Promise<DashboardBootstrap> {
  return getDashboardBootstrapCore(createLogsetRuntime(env), authorization, search);
}

export function saveOutputSettings(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  input: { workId: string; settings: OutputSettingsInput },
): Promise<ManagedOutput> {
  return saveOutputSettingsCore(createLogsetRuntime(env), authorization, input);
}

export function validateAccountWorkLanguages(
  env: Bindings,
  input: WorkLanguageSettingsFrame,
): Promise<void> {
  return validateAccountWorkLanguagesCore(createLogsetRuntime(env), input);
}

export function applyAccountWorkLanguages(
  env: Bindings,
  input: WorkLanguageApplyFrame,
  deadline: WorkLanguageDeadline,
): Promise<WorkLanguageReceipt> {
  return applyAccountWorkLanguagesCore(createLogsetRuntime(env), input, deadline);
}

export function deleteAccountDeletedData(env: Bindings, input: AccountDeletion): Promise<string[]> {
  return deleteAccountDeletedDataCore(createLogsetRuntime(env), input);
}

export function getOutput(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  outputId: string,
  offset = 0,
): Promise<OutputDetail> {
  return getOutputCore(createLogsetRuntime(env), authorization, outputId, offset);
}

export function issueOutputLi1Link(
  env: Bindings,
  authorization: AccountAuthorization,
  outputId: string,
): Promise<ManagedOutput> {
  return issueOutputLi1LinkCore(createLogsetRuntime(env), authorization, outputId);
}

export function deleteOutput(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  outputId: string,
): Promise<{ deleted: true; id: string; publicId: string; remainingLi1Url: string | null }> {
  return deleteOutputCore(createLogsetRuntime(env), authorization, outputId);
}

export function createEntry(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  input: { outputId: string } & EntryInput,
): Promise<ChangelogEntry> {
  return createEntryCore(createLogsetRuntime(env), authorization, input);
}

export function updateEntry(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  input: { entryId: string } & EntryInput,
): Promise<ChangelogEntry> {
  return updateEntryCore(createLogsetRuntime(env), authorization, input);
}

export function deleteEntry(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  entryId: string,
): Promise<{ deleted: true; id: string }> {
  return deleteEntryCore(createLogsetRuntime(env), authorization, entryId);
}
