import { z } from "zod";
import {
  CHANGELOG_TOOL_CATALOG,
  CHANGELOG_TOOL_NAMES,
  CHANGELOG_TOOL_USAGE_SCOPE,
  type ChangelogToolName,
} from "./changelog-tools-meta";
import { entryInputSchema, outputSettingsInputSchema } from "./changelog-schema";
import {
  createEntry,
  deleteEntry,
  deleteOutput,
  getOutput,
  listOutputs,
  saveOutputSettings,
  updateEntry,
} from "./changelogs";
import { LogsetApiError } from "./http";
import type { LogsetAuthorizationContext, LogsetRuntime } from "./runtime";

const outputIdInput = z.object({ outputId: z.uuid().describe("更新履歴出力ID") }).strict();
const entryInput = z.object({ ...entryInputSchema.shape }).strict();

export const CHANGELOG_TOOL_INPUT_SCHEMAS = {
  list_changelog_outputs: z.object({}).strict(),
  configure_changelog_output: z.object({
    workId: z.uuid().describe("作品ID"),
    ...outputSettingsInputSchema.shape,
  }).strict(),
  delete_changelog_output: outputIdInput,
  list_changelog_entries: outputIdInput.extend({ offset: z.number().int().min(0).default(0) }),
  create_changelog_entry: outputIdInput.extend(entryInput.shape),
  update_changelog_entry: z.object({
    entryId: z.uuid().describe("更新履歴ID"),
    ...entryInput.shape,
  }).strict(),
  delete_changelog_entry: z.object({ entryId: z.uuid().describe("更新履歴ID") }).strict(),
} satisfies Record<ChangelogToolName, z.ZodType>;

export function logsetToolCatalog() {
  return CHANGELOG_TOOL_NAMES.map((name) => ({
    name,
    ...CHANGELOG_TOOL_CATALOG[name],
    usageScope: CHANGELOG_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(CHANGELOG_TOOL_INPUT_SCHEMAS[name], { io: "input" }) as Record<string, unknown>,
  }));
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new LogsetApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: parsed.error.flatten().fieldErrors,
    });
  }
  return parsed.data;
}

export async function executeChangelogTool(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  name: ChangelogToolName,
  rawInput: unknown,
): Promise<unknown> {
  if (!CHANGELOG_TOOL_NAMES.includes(name)) {
    throw new LogsetApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  }
  if (name === "list_changelog_outputs") {
    parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.list_changelog_outputs, rawInput);
    return listOutputs(runtime, authorization);
  }
  if (name === "configure_changelog_output") {
    const input = parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.configure_changelog_output, rawInput);
    return saveOutputSettings(runtime, authorization, {
      workId: input.workId,
      settings: {
        updateTypes: input.updateTypes,
        ...(input.hiddenPublicUpdateTypes !== undefined ? { hiddenPublicUpdateTypes: input.hiddenPublicUpdateTypes } : {}),
        optionalFields: input.optionalFields,
      },
    });
  }
  if (name === "delete_changelog_output") {
    const input = parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.delete_changelog_output, rawInput);
    return deleteOutput(runtime, authorization, input.outputId);
  }
  if (name === "list_changelog_entries") {
    const input = parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.list_changelog_entries, rawInput);
    return getOutput(runtime, authorization, input.outputId, input.offset);
  }
  if (name === "create_changelog_entry") {
    return createEntry(
      runtime,
      authorization,
      parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.create_changelog_entry, rawInput),
    );
  }
  if (name === "update_changelog_entry") {
    return updateEntry(
      runtime,
      authorization,
      parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.update_changelog_entry, rawInput),
    );
  }
  const input = parseInput(CHANGELOG_TOOL_INPUT_SCHEMAS.delete_changelog_entry, rawInput);
  return deleteEntry(runtime, authorization, input.entryId);
}
