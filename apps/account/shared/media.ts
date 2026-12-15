export const IMAGE_INPUT_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_OUTPUT_MAX_BYTES = 250 * 1024;
export const IMAGE_OUTPUT_MAX_DIMENSION = 512;
export const IMAGE_OUTPUT_CONTENT_TYPE = "image/webp";

export const IMAGE_INPUT_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
] as const;

export const IMAGE_FILE_ACCEPT = [
  ...IMAGE_INPUT_CONTENT_TYPES,
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".heic",
  ".heif",
].join(",");

export function isImageUploadRequest(method: string, pathname: string): boolean {
  if (method !== "PUT") return false;
  return pathname === "/api/v1/account/me/avatar"
    || /^\/api\/v1\/circles\/[^/]+\/icon$/.test(pathname)
    || /^\/api\/v1\/circles\/[^/]+\/works\/[^/]+\/icon$/.test(pathname);
}

export function versionedMediaUrl(pathname: string, updatedAt: number): string {
  return `${pathname}?v=${updatedAt}`;
}
