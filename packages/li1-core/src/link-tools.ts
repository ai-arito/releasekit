import { z } from "zod";
import { LINK_TOOL_CATALOG, LINK_TOOL_NAMES, LINK_TOOL_USAGE_SCOPE, type LinkToolName } from "./link-tools-meta";
import { createLink, deleteLink, listLinks, SEARCH_QUERY_MAX_LENGTH, updateLink, updateLinkMemo, updateLinkWork } from "./links";
import { Li1ApiError } from "./http";
import type { Li1AuthorizationContext, Li1Runtime } from "./runtime";

const forwardQuery = z.boolean()
  .describe("trueのとき、固定URLに付いたクエリのうちリンク先に無いキーだけをリンク先へ追加します。既存のキーは上書きしません");

export const LINK_TOOL_INPUT_SCHEMAS = {
  list_links: z.object({
    offset: z.number().int().min(0).default(0),
    circleId: z.uuid().optional().describe("指定したサークルのリンクだけを取得します"),
    workId: z.uuid().optional().describe("指定した作品に紐付いたリンクだけを取得します。circleIdも必要です"),
    query: z.string().max(SEARCH_QUERY_MAX_LENGTH).optional()
      .describe("固定URLのコード・リンク先URL・メモ・作品名に含まれる文字列で絞り込みます"),
  }).strict(),
  create_link: z.object({
    circleId: z.uuid().describe("リンクを作成するサークルID"),
    destinationUrl: z.string().trim().min(1).max(2_048)
      .describe("固定URLから移動する現在のリンク先URL。https://は省略できます"),
    forwardQuery: forwardQuery.optional(),
    workId: z.uuid().nullable().optional().describe("紐付ける作品ID。circleIdのサークルの作品に限ります"),
  }).strict(),
  update_link: z.object({
    linkId: z.uuid().describe("リンクID"),
    destinationUrl: z.string().trim().min(1).max(2_048).optional()
      .describe("新しいリンク先URL。https://は省略できます"),
    forwardQuery: forwardQuery.optional(),
  }).strict().refine((input) => input.destinationUrl !== undefined || input.forwardQuery !== undefined, {
    message: "destinationUrlまたはforwardQueryを指定してください",
  }),
  update_link_memo: z.object({
    linkId: z.uuid().describe("リンクID"),
    memo: z.string().max(200).describe("管理用メモ。1行、200文字以内"),
  }).strict(),
  update_link_work: z.object({
    linkId: z.uuid().describe("リンクID"),
    workId: z.uuid().nullable().describe("紐付ける作品ID。リンクのサークルの作品に限ります。nullで紐付けを外します"),
  }).strict(),
  delete_link: z.object({
    linkId: z.uuid().describe("削除するリンクID"),
  }).strict(),
} satisfies Record<LinkToolName, z.ZodType>;

export function li1ToolCatalog() {
  return LINK_TOOL_NAMES.map((name) => ({
    name,
    ...LINK_TOOL_CATALOG[name],
    destructive: name === "delete_link",
    usageScope: LINK_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(LINK_TOOL_INPUT_SCHEMAS[name]) as Record<string, unknown>,
  }));
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new Li1ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: parsed.error.flatten().fieldErrors,
    });
  }
  return parsed.data;
}

export async function executeLinkTool(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  name: LinkToolName,
  rawInput: unknown,
): Promise<unknown> {
  if (!LINK_TOOL_NAMES.includes(name)) {
    throw new Li1ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  }
  if (name === "list_links") {
    const input = parseInput(LINK_TOOL_INPUT_SCHEMAS.list_links, rawInput);
    return (await listLinks(runtime, authorization, input)).links;
  }
  if (name === "create_link") {
    return createLink(runtime, authorization, parseInput(LINK_TOOL_INPUT_SCHEMAS.create_link, rawInput));
  }
  if (name === "update_link") {
    return updateLink(runtime, authorization, parseInput(LINK_TOOL_INPUT_SCHEMAS.update_link, rawInput));
  }
  if (name === "update_link_memo") {
    return updateLinkMemo(runtime, authorization, parseInput(LINK_TOOL_INPUT_SCHEMAS.update_link_memo, rawInput));
  }
  if (name === "update_link_work") {
    return updateLinkWork(runtime, authorization, parseInput(LINK_TOOL_INPUT_SCHEMAS.update_link_work, rawInput));
  }
  return deleteLink(runtime, authorization, parseInput(LINK_TOOL_INPUT_SCHEMAS.delete_link, rawInput));
}
