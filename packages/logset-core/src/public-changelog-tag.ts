const PUBLIC_CHANGELOG_CACHE_TAG_PREFIX = "logset-public-changelog-";

export function publicChangelogCacheTag(publicId: string): string {
  return `${PUBLIC_CHANGELOG_CACHE_TAG_PREFIX}${publicId}`;
}
