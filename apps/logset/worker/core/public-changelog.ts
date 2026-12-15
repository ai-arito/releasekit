import {
  loadPublicChangelogFromDb,
  type PublicChangelogData,
  type PublicChangelogFilter,
} from "@service-arito/logset-core/worker";
import type { Bindings } from "../types";

export {
  canonicalPublicChangelogUrl,
  canonicalPublicPageUrl,
  normalizePublicPageFilter,
  parsePublicChangelogFilter,
  parsePublicPageFilter,
  publicChangelogCacheTag,
  resolvePublicPageLocale,
  type PublicChangelogData,
  type PublicChangelogFilter,
  type PublicPageFilter,
} from "@service-arito/logset-core/worker";

export function loadPublicChangelog(
  env: Bindings,
  publicId: string,
  publishedThrough: number,
  filter: PublicChangelogFilter,
): Promise<PublicChangelogData | null> {
  return loadPublicChangelogFromDb(env.DB, publicId, publishedThrough, filter);
}
