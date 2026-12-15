import { Buffer } from "node:buffer";
import { z } from "zod";
import {
  BANNER_TOOL_CATALOG,
  BANNER_TOOL_NAMES,
  BANNER_TOOL_USAGE_SCOPE,
  type BannerToolName,
} from "./banner-tools-meta";
import {
  BANNER_NAME_MAX_LENGTH,
  circleAndWork,
  createCircleBanner,
  createWorkBanner,
  deleteBanner,
  listBanners,
  listCircleBanners,
  listCircles,
  listWorks,
  normalizeLocale,
  updateBanner,
  type BannerMediaInput,
} from "./banners";
import { BannerApiError } from "./http";
import { getNote, NOTE_BODY_MAX_LENGTH, saveNote } from "./notes";
import type { BannerAuthorizationContext, BannerRuntime } from "./runtime";

const mediaInputSchema = z.object({
  fileName: z.string().trim().min(1).max(255).describe("元のファイル名"),
  contentType: z.enum([
    "image/avif", "image/gif", "image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm",
  ]).describe("画像または動画のContent-Type"),
  dataBase64: z.string().min(1).max(35_000_000).regex(/^[A-Za-z0-9+/]*={0,2}$/u)
    .refine((value) => value.length % 4 !== 1)
    .describe("画像または動画ファイルのBase64データ"),
}).strict();

const linkedVariantSchema = z.object({
  locale: z.string().trim().min(1).max(63).describe("BCP 47形式の言語コード"),
  useDefaultContent: z.literal(true).describe("基準言語の表示内容へ連動します"),
}).strict();

const createVariantSchema = z.discriminatedUnion("useDefaultContent", [
  linkedVariantSchema,
  z.object({
    locale: z.string().trim().min(1).max(63).describe("BCP 47形式の言語コード"),
    useDefaultContent: z.literal(false).describe("この言語固有の表示内容を使用します"),
    destinationUrl: z.string().trim().min(1).max(2_048).describe("この言語での遷移先URL"),
    media: mediaInputSchema,
  }).strict(),
]);

const updateVariantSchema = z.discriminatedUnion("useDefaultContent", [
  linkedVariantSchema,
  z.object({
    locale: z.string().trim().min(1).max(63).describe("BCP 47形式の言語コード"),
    useDefaultContent: z.literal(false).describe("この言語固有の表示内容を使用します"),
    destinationUrl: z.string().trim().min(1).max(2_048).describe("この言語での遷移先URL"),
    media: mediaInputSchema.optional().describe("差し替える画像または動画。既存言語で変更しない場合は省略します"),
  }).strict(),
]);

const expectedUpdatedAtSchema = z.number().int().min(0).describe(
  "操作前に取得したバナーのupdatedAt（UNIXミリ秒）。現在の版と異なる場合はBANNER_CONFLICTで失敗するため、list_bannersまたはlist_circle_bannersで最新の内容を取得し直してから再実行します",
);

const nameDescription = `管理名（${BANNER_NAME_MAX_LENGTH}文字以内・1行）。管理画面と一覧で見分けるための名前で、公開JSONには出ません`;
const pausedDescription = "trueで一時停止します。表示期間に関係なく、公開JSONと公開メディアURLに出なくなります。falseで再開します";

const createDisplayFields = {
  name: z.string().max(BANNER_NAME_MAX_LENGTH).optional().describe(`${nameDescription}。省略すると未設定です`),
  paused: z.boolean().optional().describe(`${pausedDescription}。省略するとfalse（公開）で作成します`),
  priority: z.number().int().min(0).max(9_999).describe("表示順。小さい値から表示します"),
  startsAt: z.iso.datetime({ offset: true }).optional().describe("表示開始日時。省略するとすぐに表示します"),
  endsAt: z.iso.datetime({ offset: true }).optional().describe("表示終了日時。省略すると期限なく表示します"),
};

export const BANNER_TOOL_INPUT_SCHEMAS = {
  list_works: z.object({}).strict(),
  list_circles: z.object({}).strict(),
  list_banners: z.object({
    workId: z.uuid().optional().describe("省略すると閲覧可能なすべてのバナーを返します"),
  }).strict(),
  list_circle_banners: z.object({
    circleId: z.uuid().describe("サークルID"),
  }).strict(),
  create_banner: z.object({
    workId: z.uuid().describe("バナーを登録する作品ID"),
    variants: z.array(createVariantSchema).min(1).max(100).describe("言語別の表示内容"),
    ...createDisplayFields,
  }).strict(),
  create_circle_banner: z.object({
    circleId: z.uuid().describe("共通バナーを登録するサークルID"),
    excludedWorkIds: z.array(z.uuid()).max(1000).optional().describe("配信しない作品ID。同じサークルの作品を指定。省略すると全作品が対象で、新規作品も対象になります"),
    variants: z.array(createVariantSchema).min(1).max(100).describe("言語別の表示内容"),
    ...createDisplayFields,
  }).strict(),
  update_banner: z.object({
    bannerId: z.uuid().describe("バナーID"),
    excludedWorkIds: z.array(z.uuid()).max(1000).optional().describe("サークル共通の除外作品ID。空配列で解除、省略で維持"),
    expectedUpdatedAt: expectedUpdatedAtSchema,
    variants: z.array(updateVariantSchema).min(1).max(100).optional().describe("更新後の言語別表示内容"),
    name: z.string().max(BANNER_NAME_MAX_LENGTH).nullable().optional()
      .describe(`新しい${nameDescription}。nullまたは空文字で未設定に戻します`),
    paused: z.boolean().optional().describe(pausedDescription),
    priority: z.number().int().min(0).max(9_999).optional().describe("新しい表示順"),
    startsAt: z.iso.datetime({ offset: true }).nullable().optional()
      .describe("新しい表示開始日時。nullで指定を解除します"),
    endsAt: z.iso.datetime({ offset: true }).nullable().optional()
      .describe("新しい表示終了日時。nullで指定を解除します"),
  }).strict().refine((value) => (
    value.excludedWorkIds !== undefined || value.variants !== undefined
    || value.name !== undefined
    || value.paused !== undefined
    || value.priority !== undefined
    || value.startsAt !== undefined
    || value.endsAt !== undefined
  ), {
    message: "変更する内容を指定してください。",
  }),
  delete_banner: z.object({
    bannerId: z.uuid().describe("バナーID"),
    expectedUpdatedAt: expectedUpdatedAtSchema,
  }).strict(),
  get_public_url: z.object({
    workId: z.uuid().describe("作品ID"),
    locale: z.string().trim().min(1).max(63).describe("BCP 47形式の言語コード"),
  }).strict(),
  get_note: z.object({
    circleId: z.uuid().describe("サークルID"),
    workId: z.uuid().optional().describe("作品のメモを取得する場合の作品ID。省略するとサークル共通のメモ"),
  }).strict(),
  update_note: z.object({
    circleId: z.uuid().describe("サークルID"),
    workId: z.uuid().optional().describe("作品のメモを保存する場合の作品ID。省略するとサークル共通のメモ"),
    body: z.string().describe(`メモの本文（${NOTE_BODY_MAX_LENGTH}文字以内）。空にするとメモを削除します`),
    expectedUpdatedAt: z.number().int().min(0).nullable().describe(
      "取得したメモのupdatedAt（UNIXミリ秒）。まだメモがない場合はnull。現在の版と異なる場合はNOTE_CONFLICTで失敗します",
    ),
  }).strict(),
} satisfies Record<BannerToolName, z.ZodType>;

const WRITE_TOOL_NAMES: ReadonlySet<BannerToolName> = new Set([
  "create_banner",
  "create_circle_banner",
  "update_banner",
  "delete_banner",
  "update_note",
]);

export function bannerToolCatalog() {
  return BANNER_TOOL_NAMES.map((name) => ({
    name,
    ...BANNER_TOOL_CATALOG[name],
    readOnly: !WRITE_TOOL_NAMES.has(name),
    destructive: name === "delete_banner",
    usageScope: BANNER_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(BANNER_TOOL_INPUT_SCHEMAS[name]) as Record<string, unknown>,
  }));
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new BannerApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: parsed.error.flatten().fieldErrors,
    });
  }
  return parsed.data;
}

function decodeMedia(value: z.infer<typeof mediaInputSchema>): BannerMediaInput {
  return {
    bytes: Buffer.from(value.dataBase64, "base64"),
    contentType: value.contentType,
    fileName: value.fileName,
  };
}

function timestamp(value: string | null | undefined): number | null | undefined {
  return typeof value === "string" ? Date.parse(value) : value;
}

export async function executeBannerTool(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  name: BannerToolName,
  rawInput: unknown,
): Promise<unknown> {
  if (WRITE_TOOL_NAMES.has(name)) await runtime.limitOperation(`user:${authorization.account.id}`);
  if (name === "list_works") {
    parseInput(BANNER_TOOL_INPUT_SCHEMAS.list_works, rawInput);
    return listWorks(runtime, authorization);
  }
  if (name === "list_circles") {
    parseInput(BANNER_TOOL_INPUT_SCHEMAS.list_circles, rawInput);
    return listCircles(runtime, authorization);
  }
  if (name === "list_banners") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.list_banners, rawInput);
    return listBanners(runtime, authorization, input.workId);
  }
  if (name === "list_circle_banners") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.list_circle_banners, rawInput);
    return listCircleBanners(runtime, authorization, input.circleId);
  }
  if (name === "create_banner") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.create_banner, rawInput);
    return createWorkBanner(runtime, authorization, {
      workId: input.workId,
      name: input.name ?? null,
      paused: input.paused ?? false,
      variants: input.variants.map((variant) => (
        variant.useDefaultContent
          ? variant
          : {
              locale: variant.locale,
              useDefaultContent: false,
              destinationUrl: variant.destinationUrl,
              media: decodeMedia(variant.media),
            }
      )),
      priority: input.priority,
      startsAt: timestamp(input.startsAt) ?? null,
      endsAt: timestamp(input.endsAt) ?? null,
    });
  }
  if (name === "create_circle_banner") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.create_circle_banner, rawInput);
    return createCircleBanner(runtime, authorization, {
      circleId: input.circleId,
      excludedWorkIds: input.excludedWorkIds,
      name: input.name ?? null,
      paused: input.paused ?? false,
      variants: input.variants.map((variant) => (
        variant.useDefaultContent
          ? variant
          : {
              locale: variant.locale,
              useDefaultContent: false,
              destinationUrl: variant.destinationUrl,
              media: decodeMedia(variant.media),
            }
      )),
      priority: input.priority,
      startsAt: timestamp(input.startsAt) ?? null,
      endsAt: timestamp(input.endsAt) ?? null,
    });
  }
  if (name === "update_banner") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.update_banner, rawInput);
    return updateBanner(runtime, authorization, {
      bannerId: input.bannerId,
      excludedWorkIds: input.excludedWorkIds,
      expectedUpdatedAt: input.expectedUpdatedAt,
      variants: input.variants?.map((variant) => (
        variant.useDefaultContent
          ? variant
          : {
              locale: variant.locale,
              useDefaultContent: false,
              destinationUrl: variant.destinationUrl,
              media: variant.media ? decodeMedia(variant.media) : undefined,
            }
      )),
      name: input.name,
      paused: input.paused,
      priority: input.priority,
      startsAt: timestamp(input.startsAt),
      endsAt: timestamp(input.endsAt),
    });
  }
  if (name === "delete_banner") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.delete_banner, rawInput);
    return deleteBanner(runtime, authorization, { bannerId: input.bannerId, expectedUpdatedAt: input.expectedUpdatedAt });
  }
  if (name === "get_note") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.get_note, rawInput);
    return getNote(runtime, authorization, input.workId === undefined
      ? { scope: "circle", circleId: input.circleId }
      : { scope: "work", circleId: input.circleId, workId: input.workId });
  }
  if (name === "update_note") {
    const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.update_note, rawInput);
    return saveNote(runtime, authorization, input.workId === undefined
      ? { scope: "circle", circleId: input.circleId }
      : { scope: "work", circleId: input.circleId, workId: input.workId }, {
      body: input.body,
      expectedUpdatedAt: input.expectedUpdatedAt,
    });
  }
  const input = parseInput(BANNER_TOOL_INPUT_SCHEMAS.get_public_url, rawInput);
  circleAndWork(authorization, input.workId, "banner.view");
  const work = (await listWorks(runtime, authorization)).find((item) => item.id === input.workId);
  if (!work) throw new BannerApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  const locale = normalizeLocale(input.locale);
  const entry = work.publicUrls.find((item) => item.locale === locale);
  if (!entry) {
    throw new BannerApiError(422, "LOCALE_NOT_CONFIGURED", "作品に設定されていない言語です。", {
      locale,
    });
  }
  return { workId: work.id, locale, publicUrl: entry.url, li1FixedUrl: entry.li1Link?.fixedUrl ?? null };
}
