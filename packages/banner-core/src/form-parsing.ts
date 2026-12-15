import { z } from "zod";
import { MAX_MEDIA_BYTES } from "./banner-limits";
import {
  normalizeLocale,
  type BannerCreateInput,
  type BannerMediaInput,
  type BannerVariantInput,
  type BannerVariantUpdateInput,
} from "./banners";
import { BannerApiError } from "./http";

export const bannerLi1LinksQuerySchema = z.object({
  circleId: z.uuid(),
  workId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const bannerCreateLi1LinkSchema = z.object({
  workId: z.uuid(),
  locale: z.string().trim().min(1).max(63),
}).strict();

export const bannerMediaGuidanceSchema = z.object({
  guidance: z.object({
    mode: z.enum(["pixels", "ratio"]),
    width: z.number().int().min(1).max(10000),
    height: z.number().int().min(1).max(10000),
  }).strict().nullable(),
  expectedUpdatedAt: z.number().int().nonnegative().nullable(),
}).strict();

export const bannerNoteWriteSchema = z.object({
  body: z.string(),
  expectedUpdatedAt: z.number().int().nonnegative().nullable(),
}).strict();

export function stringField(form: FormData, name: string, required = true): string | undefined {
  const value = form.get(name);
  if (value === null && !required) return undefined;
  if (typeof value !== "string") throw new BannerApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  const trimmed = value.trim();
  if (required && !trimmed) throw new BannerApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return trimmed;
}

function mediaField(form: FormData, name: string, required: boolean): File | undefined {
  const value = form.get(name);
  if (value === null && !required) return undefined;
  if (!(value instanceof File)) throw new BannerApiError(422, "MEDIA_REQUIRED", "画像または動画を選択してください。");
  return value;
}

async function parseMediaField(form: FormData, name: string, required: boolean): Promise<BannerMediaInput | undefined> {
  const file = mediaField(form, name, required);
  if (!file) return undefined;
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    contentType: file.type.toLowerCase(),
    fileName: file.name,
  };
}

const variantsSchema = z.array(z.discriminatedUnion("useDefaultContent", [
  z.object({
    locale: z.string().trim().min(1).max(63),
    useDefaultContent: z.literal(true),
  }).strict(),
  z.object({
    locale: z.string().trim().min(1).max(63),
    useDefaultContent: z.literal(false),
    destinationUrl: z.string().trim().min(1).max(2_048),
  }).strict(),
])).min(1).max(100);

function variantMetadata(form: FormData, required: true): z.infer<typeof variantsSchema>;
function variantMetadata(form: FormData, required: false): z.infer<typeof variantsSchema> | undefined;
function variantMetadata(form: FormData, required: boolean): z.infer<typeof variantsSchema> | undefined {
  const value = stringField(form, "variants", required);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new BannerApiError(422, "INVALID_VARIANTS", "言語別の表示内容を確認してください。");
  }
  const result = variantsSchema.safeParse(parsed);
  if (!result.success) {
    throw new BannerApiError(422, "INVALID_VARIANTS", "言語別の表示内容を確認してください。", {
      fields: result.error.flatten().fieldErrors,
    });
  }
  const variants = result.data.map((variant) => ({ ...variant, locale: normalizeLocale(variant.locale) }));
  if (new Set(variants.map((variant) => variant.locale)).size !== variants.length) {
    throw new BannerApiError(422, "DUPLICATE_LOCALE", "同じ言語を重複して指定できません。");
  }
  let totalBytes = 0;
  for (const variant of variants) {
    if (variant.useDefaultContent) continue;
    const files = form.getAll(`media:${variant.locale}`);
    if (files.length > 1) throw new BannerApiError(422, "DUPLICATE_MEDIA", "同じ言語のファイルは1つだけ指定してください。");
    const file = files[0];
    if (file instanceof File) totalBytes += file.size;
  }
  if (totalBytes > MAX_MEDIA_BYTES) {
    throw new BannerApiError(
      413,
      "PAYLOAD_TOO_LARGE",
      `ファイルの合計サイズは${Math.floor(MAX_MEDIA_BYTES / 1024 / 1024)}MiB以内にしてください。`,
    );
  }
  return variants;
}

export async function createVariantsFromForm(form: FormData, duplicating: boolean): Promise<BannerVariantInput[]> {
  const variants = variantMetadata(form, true);
  return Promise.all(variants.map(async (variant) => {
    if (variant.useDefaultContent) return variant;
    const media = await parseMediaField(form, `media:${variant.locale}`, !duplicating);
    if (!media && !duplicating) {
      throw new BannerApiError(422, "MEDIA_REQUIRED", `${variant.locale}の画像または動画を選択してください。`);
    }
    return { ...variant, media };
  }));
}

export async function updateVariantsFromForm(form: FormData): Promise<BannerVariantUpdateInput[] | undefined> {
  const variants = variantMetadata(form, false);
  if (!variants) return undefined;
  return Promise.all(variants.map(async (variant) => (
    variant.useDefaultContent
      ? variant
      : {
          ...variant,
          media: await parseMediaField(form, `media:${variant.locale}`, false),
        }
  )));
}

export async function readBannerFormData(request: Request): Promise<FormData> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new BannerApiError(422, "MULTIPART_REQUIRED", "ファイルを含むフォームを送信してください。");
  }
  try {
    return await request.formData();
  } catch {
    throw new BannerApiError(400, "INVALID_FORM_DATA", "送信内容を読み取れませんでした。");
  }
}

export function priorityField(form: FormData, required: boolean): number | undefined {
  const value = stringField(form, "priority", required);
  if (value === undefined) return undefined;
  if (!/^\d{1,4}$/u.test(value)) {
    throw new BannerApiError(422, "INVALID_PRIORITY", "優先度は0から9999の整数で入力してください。");
  }
  return Number(value);
}

export function displayTimeField(form: FormData, name: "startsAt" | "endsAt"): number | null | undefined {
  if (!form.has(name)) return undefined;
  const value = form.get(name);
  if (typeof value !== "string") {
    throw new BannerApiError(422, "INVALID_DISPLAY_TIME", "表示期間の日時を確認してください。");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) {
    throw new BannerApiError(422, "INVALID_DISPLAY_TIME", "表示期間の日時を確認してください。");
  }
  return timestamp;
}

export function nameField(form: FormData): string | null | undefined {
  if (!form.has("name")) return undefined;
  const value = form.get("name");
  if (typeof value !== "string") throw new BannerApiError(422, "INVALID_BANNER_NAME", "管理名を確認してください。");
  return value;
}

export function pausedField(form: FormData): boolean | undefined {
  if (!form.has("paused")) return undefined;
  const value = form.get("paused");
  if (value === "true") return true;
  if (value === "false") return false;
  throw new BannerApiError(422, "INVALID_PAUSED", "一時停止は true か false で指定してください。");
}

export function excludedWorkIdsField(form: FormData): string[] | undefined {
  const value = stringField(form, "excludedWorkIds", false);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch {
    throw new BannerApiError(422, "INVALID_EXCLUDED_WORKS", "除外作品を確認してください。");
  }
  const result = z.array(z.uuid()).max(1000).safeParse(parsed);
  if (!result.success) throw new BannerApiError(422, "INVALID_EXCLUDED_WORKS", "除外作品を確認してください。");
  return result.data;
}

export function sourceBannerField(form: FormData): string | undefined {
  if (!form.has("sourceBannerId")) return undefined;
  const parsed = z.uuid().safeParse(form.get("sourceBannerId"));
  if (!parsed.success) throw new BannerApiError(404, "BANNER_NOT_FOUND", "複製元のバナーが見つかりません。");
  return parsed.data;
}

export function parseExpectedUpdatedAt(value: string | undefined): number {
  if (value === undefined || !/^\d{1,16}$/u.test(value.trim())) {
    throw new BannerApiError(422, "EXPECTED_UPDATED_AT_REQUIRED", "更新前のバナーの版を指定してください。");
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed)) {
    throw new BannerApiError(422, "EXPECTED_UPDATED_AT_REQUIRED", "更新前のバナーの版を指定してください。");
  }
  return parsed;
}

export async function bannerCreateInputFromForm(form: FormData): Promise<BannerCreateInput> {
  const sourceBannerId = sourceBannerField(form);
  const variants = await createVariantsFromForm(form, sourceBannerId !== undefined);
  const priority = priorityField(form, true);
  const startsAt = displayTimeField(form, "startsAt") ?? null;
  const endsAt = displayTimeField(form, "endsAt") ?? null;
  if (priority === undefined) {
    throw new BannerApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  }
  return {
    variants,
    priority,
    startsAt,
    endsAt,
    name: nameField(form) ?? null,
    excludedWorkIds: excludedWorkIdsField(form),
    paused: pausedField(form) ?? false,
    ...(sourceBannerId === undefined ? {} : { sourceBannerId }),
  };
}
