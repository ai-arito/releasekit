import { now } from "./crypto";
import { BannerApiError } from "./http";
import type { BannerAuthorizationContext, BannerRuntime } from "./runtime";
import {
  type BannerRow,
  type BannerVariantRow,
  type ManagedBanner,
  type ManagedCircle,
  type MediaGuidance,
  type ManagedWork,
  type RecordedLi1Link,
  BANNER_COLUMNS,
  VARIANT_COLUMNS,
  publicWorkUrl,
  publicWorksBase,
  workUrl,
  normalizeLocale,
  circleScopeForPermission,
  circleAndWork,
  type WorkTarget,
  bannerTarget,
  managedBanner,
  workLanguageSettings,
  circleLanguageSettings,
} from "./banner-shared";

type Li1LinkRow = {
  work_id: string;
  locale: string;
  circle_id: string;
  link_id: string;
  code: string;
  fixed_url: string;
  destination_url: string;
  created_by_user_id: string;
  created_at: number;
};

function recordedLi1Link(row: Li1LinkRow): RecordedLi1Link {
  return {
    id: row.link_id,
    code: row.code,
    fixedUrl: row.fixed_url,
    destinationUrl: row.destination_url,
    source: "banner",
    workId: row.work_id,
  };
}

export async function listCircles(
  _runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
): Promise<ManagedCircle[]> {
  return authorization.circles
    .filter((circle) => circle.permissions.includes("banner.view"))
    .map((circle) => {
      const settings = circleLanguageSettings(circle);
      return {
        id: circle.id,
        name: circle.name,
        permissions: circle.permissions,
        languages: settings.locales.map((locale) => ({
          locale,
          isDefault: locale === settings.primaryLocale,
        })),
      };
    });
}

// UUID arrays stay below D1's per-value limit while using one bind parameter.
const ID_BATCH_SIZE = 10_000;

function nestedMap<T>(map: Map<string, Map<string, T>>, key: string) {
  const existing = map.get(key);
  if (existing) return existing;
  const nested = new Map<string, T>();
  map.set(key, nested);
  return nested;
}

export async function listWorks(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
): Promise<ManagedWork[]> {
  type WorkMediaGuidanceRow = {
    work_id: string;
    circle_id: string;
    mode: "pixels" | "ratio";
    width: number;
    height: number;
    updated_at: number;
  };
  const guidanceByCircle = new Map<string, Map<string, WorkMediaGuidanceRow>>();
  const linksByCircle = new Map<string, Map<string, Map<string, Li1LinkRow>>>();
  const viewableCircles = authorization.circles.filter((circle) => circle.permissions.includes("banner.view"));
  const workIds = viewableCircles.flatMap((circle) => circle.works.map((work) => work.id));
  if (!workIds.length) return [];
  const base = publicWorksBase(runtime);
  const canonicalLocales = new Map<string, string>();
  for (let offset = 0; offset < workIds.length; offset += ID_BATCH_SIZE) {
    const page = JSON.stringify(workIds.slice(offset, offset + ID_BATCH_SIZE));
    const [guidanceResult, linkResult] = await runtime.db.batch([
      runtime.db.prepare(`SELECT work_id, circle_id, mode, width, height, updated_at FROM work_media_guidance WHERE work_id IN (SELECT value FROM json_each(?))`).bind(page),
      runtime.db.prepare(`SELECT * FROM public_json_li1_links WHERE work_id IN (SELECT value FROM json_each(?))`).bind(page),
    ]);
    if (!guidanceResult || !linkResult) throw new Error("D1 listWorks batch did not return every statement result.");
    for (const row of guidanceResult.results as WorkMediaGuidanceRow[]) {
      const workGuidance = nestedMap(guidanceByCircle, row.circle_id);
      if (!workGuidance.has(row.work_id)) workGuidance.set(row.work_id, row);
    }
    for (const row of linkResult.results as Li1LinkRow[]) {
      const workLinks = nestedMap(nestedMap(linksByCircle, row.circle_id), row.work_id);
      if (!workLinks.has(row.locale)) workLinks.set(row.locale, row);
    }
  }
  return viewableCircles.flatMap((circle) => circle.works.map((work) => ({
    id: work.id,
    name: work.name,
    circle: { id: circle.id, name: circle.name },
    permissions: circle.permissions,
    mediaGuidance: (() => {
      const row = guidanceByCircle.get(circle.id)?.get(work.id);
      return row ? { mode: row.mode, width: row.width, height: row.height, updatedAt: row.updated_at } : null;
    })(),
    publicUrls: (() => {
      const effective = workLanguageSettings(work);
      return effective.locales.map((locale) => {
        const link = linksByCircle.get(circle.id)?.get(work.id)?.get(locale);
        const canonicalLocale = canonicalLocales.get(locale) ?? normalizeLocale(locale);
        canonicalLocales.set(locale, canonicalLocale);
        return {
          url: workUrl(base, work.id, canonicalLocale),
          locale,
          isDefault: locale === effective.primaryLocale,
          li1Link: link ? recordedLi1Link(link) : null,
        };
      });
    })(),
  })));
}

export async function setWorkMediaGuidance(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: {
    workId: string;
    guidance: Omit<MediaGuidance, "updatedAt"> | null;
    expectedUpdatedAt: number | null;
  },
): Promise<MediaGuidance | null> {
  const { circle } = circleAndWork(authorization, input.workId, "banner.update");
  await runtime.limitOperation(`circle:${circle.id}`);
  const updatedAt = Math.max(now(), (input.expectedUpdatedAt ?? 0) + 1);
  const guidance = input.guidance;
  let result: D1Result;
  if (guidance === null) {
    if (input.expectedUpdatedAt === null) {
      throw new BannerApiError(422, "GUIDANCE_VERSION_REQUIRED", "解除する推奨設定の版を指定してください。");
    }
    result = await runtime.db.prepare(
      "DELETE FROM work_media_guidance WHERE work_id = ? AND circle_id = ? AND updated_at = ?",
    ).bind(input.workId, circle.id, input.expectedUpdatedAt).run();
  } else if (input.expectedUpdatedAt === null) {
    result = await runtime.db.prepare(
      "INSERT OR IGNORE INTO work_media_guidance (work_id, circle_id, mode, width, height, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(input.workId, circle.id, guidance.mode, guidance.width, guidance.height, updatedAt).run();
  } else {
    result = await runtime.db.prepare(
      "UPDATE work_media_guidance SET mode = ?, width = ?, height = ?, updated_at = ? WHERE work_id = ? AND circle_id = ? AND updated_at = ?",
    ).bind(guidance.mode, guidance.width, guidance.height, updatedAt, input.workId, circle.id, input.expectedUpdatedAt).run();
  }
  if (result.meta.changes !== 1) {
    throw new BannerApiError(409, "GUIDANCE_CONFLICT", "推奨設定が別の操作で変更されています。最新の設定を読み込んでください。");
  }
  return guidance ? { ...guidance, updatedAt } : null;
}

export async function recordedPublicJsonLi1Link(
  runtime: Pick<BannerRuntime, "db">,
  target: { circleId: string; workId: string; locale: string },
): Promise<RecordedLi1Link | null> {
  const row = await runtime.db.prepare(
    "SELECT * FROM public_json_li1_links WHERE work_id = ? AND locale = ? AND circle_id = ?",
  ).bind(target.workId, target.locale, target.circleId).first<Li1LinkRow>();
  return row ? recordedLi1Link(row) : null;
}

export async function recordPublicJsonLi1Link(
  runtime: Pick<BannerRuntime, "db">,
  target: { circleId: string; workId: string; locale: string },
  link: RecordedLi1Link,
  userId: string,
): Promise<RecordedLi1Link> {
  await runtime.db.prepare(
    `INSERT INTO public_json_li1_links
      (work_id, locale, circle_id, link_id, code, fixed_url, destination_url, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(work_id, locale) DO UPDATE SET
       circle_id = excluded.circle_id, link_id = excluded.link_id, code = excluded.code,
       fixed_url = excluded.fixed_url, destination_url = excluded.destination_url,
       created_by_user_id = excluded.created_by_user_id, created_at = excluded.created_at
     WHERE public_json_li1_links.circle_id <> excluded.circle_id`,
  ).bind(target.workId, target.locale, target.circleId, link.id, link.code, link.fixedUrl, link.destinationUrl, userId, now()).run();
  const recorded = await recordedPublicJsonLi1Link(runtime, target);
  if (!recorded) throw new Error("Recorded li1 link was not found.");
  return recorded;
}

export async function publicWorkLinkTarget(
  runtime: Pick<BannerRuntime, "publicOrigin">,
  authorization: BannerAuthorizationContext,
  input: { workId: string; locale: string },
): Promise<{ circleId: string; workId: string; locale: string; destinationUrl: string }> {
  const { circle, work } = circleAndWork(authorization, input.workId, "banner.view");
  const locale = normalizeLocale(input.locale);
  if (!workLanguageSettings(work).locales.includes(locale)) {
    throw new BannerApiError(422, "PUBLIC_URL_NOT_FOUND", "この言語の公開JSON URLはありません。");
  }
  return {
    circleId: circle.id,
    workId: input.workId,
    locale,
    destinationUrl: publicWorkUrl(runtime, input.workId, locale),
  };
}

async function managedBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  condition: string,
  ...keys: string[]
): Promise<ManagedBanner[]> {
  const [banners, details] = await runtime.db.batch<BannerRow | BannerVariantRow>([
    runtime.db.prepare(
      `SELECT ${BANNER_COLUMNS} FROM banners WHERE ${condition} ORDER BY priority, created_at DESC, id DESC`,
    ).bind(...keys),
    runtime.db.prepare(
      `SELECT ${VARIANT_COLUMNS} FROM banner_variants WHERE banner_id IN (SELECT id FROM banners WHERE ${condition})`,
    ).bind(...keys),
  ]);
  if (!banners || !details) throw new Error("Missing banner list batch results.");
  const rows = banners.results.filter((row): row is BannerRow => "id" in row);
  if (rows.length === 0) return [];
  const works = new Map<string, WorkTarget>();
  if (rows.some((row) => row.scope === "work")) {
    for (const circle of authorization.circles) {
      for (const work of circle.works) {
        if (!works.has(work.id)) works.set(work.id, { circle, work });
      }
    }
  }
  const targets = rows.map((row) => bannerTarget(authorization, row, "banner.view", works));
  const variants = new Map<string, BannerVariantRow[]>();
  for (const variant of details.results) {
    if (!("banner_id" in variant)) continue;
    const group = variants.get(variant.banner_id);
    if (group) group.push(variant);
    else variants.set(variant.banner_id, [variant]);
  }
  return rows.map((row, index) => managedBanner(runtime, row, variants.get(row.id) ?? [], targets[index]!));
}

export async function listBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  workId?: string,
): Promise<ManagedBanner[]> {
  if (workId) return listWorkBanners(runtime, authorization, workId);
  const viewableCircles = authorization.circles.filter((circle) => circle.permissions.includes("banner.view"));
  if (!viewableCircles.length) return [];
  const circleIds = viewableCircles
    .filter(circle => !circle.workScoped)
    .map(circle => circle.id);
  const workKeys = viewableCircles.flatMap(circle =>
    circle.works.map(work => [circle.id, work.id]),
  );

  return managedBanners(
    runtime,
    authorization,
    `(scope = 'circle' AND circle_id IN (SELECT value FROM json_each(?)))
      OR (scope = 'work' AND (circle_id, work_id) IN (
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
      ))`,
    JSON.stringify(circleIds),
    JSON.stringify(workKeys),
  );
}

export async function listWorkBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  workId: string,
): Promise<ManagedBanner[]> {
  circleAndWork(authorization, workId, "banner.view");
  return managedBanners(runtime, authorization, "scope = 'work' AND work_id = ?", workId);
}

export async function listCircleBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  circleId: string,
): Promise<ManagedBanner[]> {
  circleScopeForPermission(authorization, circleId, "banner.view");
  return managedBanners(runtime, authorization, "scope = 'circle' AND circle_id = ?", circleId);
}
