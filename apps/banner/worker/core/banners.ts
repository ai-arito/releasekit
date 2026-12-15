import {
  BANNER_NAME_MAX_LENGTH,
  circleAndWork,
  circleForPermission,
  circleScopeForPermission,
  createCircleBanner as coreCreateCircleBanner,
  createWorkBanner as coreCreateWorkBanner,
  deleteBanner as coreDeleteBanner,
  deletePendingMedia as coreDeletePendingMedia,
  listBanners as coreListBanners,
  listCircleBanners as coreListCircleBanners,
  listCircles as coreListCircles,
  listWorkBanners as coreListWorkBanners,
  listWorks as coreListWorks,
  managedMedia as coreManagedMedia,
  normalizeBannerName,
  normalizeDestinationUrl,
  normalizeDisplay,
  normalizeLocale,
  publicBanners as corePublicBanners,
  publicMedia as corePublicMedia,
  publicWorkLinkTarget as corePublicWorkLinkTarget,
  publicWorkUrl as corePublicWorkUrl,
  recordPublicJsonLi1Link as coreRecordPublicJsonLi1Link,
  recordedPublicJsonLi1Link as coreRecordedPublicJsonLi1Link,
  setWorkMediaGuidance as coreSetWorkMediaGuidance,
  updateBanner as coreUpdateBanner,
  type BannerCacheFlushOptions,
  type BannerCreateInput,
  type BannerDisplayInput,
  type BannerMediaInput,
  type BannerScope,
  type BannerVariantInput,
  type BannerVariantUpdateInput,
  type ManagedBanner,
  type ManagedBannerVariant,
  type ManagedCircle,
  type ManagedMedia,
  type ManagedWork,
  type MediaGuidance,
  type PublicMedia,
  type PublicMediaOwner,
  type RecordedLi1Link,
} from "@service-arito/banner-core/worker";
import type { BannerAuthorizationContext, Bindings } from "../types";
import { createBannerWorkerRuntime } from "./runtime";

export {
  BANNER_NAME_MAX_LENGTH,
  circleAndWork,
  circleForPermission,
  circleScopeForPermission,
  normalizeBannerName,
  normalizeDestinationUrl,
  normalizeDisplay,
  normalizeLocale,
  type BannerCreateInput,
  type BannerDisplayInput,
  type BannerMediaInput,
  type BannerScope,
  type BannerVariantInput,
  type BannerVariantUpdateInput,
  type ManagedBanner,
  type ManagedBannerVariant,
  type ManagedCircle,
  type ManagedMedia,
  type ManagedWork,
  type MediaGuidance,
  type PublicMedia,
  type PublicMediaOwner,
  type RecordedLi1Link,
};

type CacheFlushOptions = {
  waitUntil?: (promise: Promise<unknown>) => void;
  cache?: CacheContext;
};

function toRuntimeFlushOptions(options?: CacheFlushOptions): BannerCacheFlushOptions | undefined {
  if (!options) return undefined;
  return {
    waitUntil: options.waitUntil,
    purgeTags: options.cache ? (tags) => options.cache!.purge({ tags }) : undefined,
  };
}

export function publicWorkUrl(env: Bindings, workId: string, locale: string): string {
  return corePublicWorkUrl({ publicOrigin: env.APP_ORIGIN }, workId, locale);
}

export function listCircles(env: Bindings, authorization: BannerAuthorizationContext): Promise<ManagedCircle[]> {
  return coreListCircles(createBannerWorkerRuntime(env), authorization);
}

export function listWorks(env: Bindings, authorization: BannerAuthorizationContext): Promise<ManagedWork[]> {
  return coreListWorks(createBannerWorkerRuntime(env), authorization);
}

export function setWorkMediaGuidance(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: { workId: string; guidance: Omit<MediaGuidance, "updatedAt"> | null; expectedUpdatedAt: number | null },
): Promise<MediaGuidance | null> {
  return coreSetWorkMediaGuidance(createBannerWorkerRuntime(env), authorization, input);
}

export function recordedPublicJsonLi1Link(
  env: Bindings,
  target: { circleId: string; workId: string; locale: string },
): Promise<RecordedLi1Link | null> {
  return coreRecordedPublicJsonLi1Link({ db: env.DB }, target);
}

export function recordPublicJsonLi1Link(
  env: Bindings,
  target: { circleId: string; workId: string; locale: string },
  link: RecordedLi1Link,
  userId: string,
): Promise<RecordedLi1Link> {
  return coreRecordPublicJsonLi1Link({ db: env.DB }, target, link, userId);
}

export function publicWorkLinkTarget(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: { workId: string; locale: string },
): Promise<{ circleId: string; workId: string; locale: string; destinationUrl: string }> {
  return corePublicWorkLinkTarget({ publicOrigin: env.APP_ORIGIN }, authorization, input);
}

export function listBanners(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  workId?: string,
): Promise<ManagedBanner[]> {
  return coreListBanners(createBannerWorkerRuntime(env), authorization, workId);
}

export function listWorkBanners(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  workId: string,
): Promise<ManagedBanner[]> {
  return coreListWorkBanners(createBannerWorkerRuntime(env), authorization, workId);
}

export function listCircleBanners(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  circleId: string,
): Promise<ManagedBanner[]> {
  return coreListCircleBanners(createBannerWorkerRuntime(env), authorization, circleId);
}

export function createWorkBanner(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: { workId: string } & BannerCreateInput,
  options?: CacheFlushOptions,
): Promise<ManagedBanner> {
  return coreCreateWorkBanner(createBannerWorkerRuntime(env), authorization, input, toRuntimeFlushOptions(options));
}

export function createCircleBanner(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: { circleId: string } & BannerCreateInput,
  options?: CacheFlushOptions,
): Promise<ManagedBanner> {
  return coreCreateCircleBanner(createBannerWorkerRuntime(env), authorization, input, toRuntimeFlushOptions(options));
}

export function updateBanner(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: {
    bannerId: string;
    expectedUpdatedAt: number;
    variants?: BannerVariantUpdateInput[];
    excludedWorkIds?: string[];
    name?: string | null;
    paused?: boolean;
    priority?: number;
    startsAt?: number | null;
    endsAt?: number | null;
  },
  options?: CacheFlushOptions,
): Promise<ManagedBanner> {
  return coreUpdateBanner(createBannerWorkerRuntime(env), authorization, input, toRuntimeFlushOptions(options));
}

export function deleteBanner(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  input: { bannerId: string; expectedUpdatedAt: number },
  options?: CacheFlushOptions,
): Promise<{ deleted: true; id: string; scope: BannerScope; circleId: string; workId: string | null }> {
  return coreDeleteBanner(createBannerWorkerRuntime(env), authorization, input, toRuntimeFlushOptions(options));
}

export function publicBanners(
  env: Bindings,
  workId: string,
  circleId: string,
  locale: string,
  current?: number,
  accountLanguageSettings?: { primaryLocale: string; locales: string[] } | null,
  preloadedSettings?: { circle_id: string; locales_json: string } | null,
) {
  return corePublicBanners(
    { db: env.DB, publicOrigin: env.APP_ORIGIN, publicMediaOrigin: env.PUBLIC_MEDIA_ORIGIN },
    workId,
    circleId,
    locale,
    current,
    accountLanguageSettings,
    preloadedSettings,
  );
}

export function publicMedia(
  env: Bindings,
  bannerId: string,
  locale: string,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
): Promise<PublicMedia> {
  return corePublicMedia(createBannerWorkerRuntime(env), bannerId, locale, rangeHeader, ifRangeHeader);
}

export function deletePendingMedia(env: Bindings): Promise<void> {
  return coreDeletePendingMedia({ db: env.DB, media: env.MEDIA });
}

export function managedMedia(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  bannerId: string,
  locale: string,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
): Promise<ManagedMedia> {
  return coreManagedMedia(createBannerWorkerRuntime(env), authorization, bannerId, locale, rangeHeader, ifRangeHeader);
}
