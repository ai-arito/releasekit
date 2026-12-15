export const BANNER_NAME_MAX_LENGTH = 50;

export const NOTE_BODY_MAX_LENGTH = 10_000;

export const IMAGE_CONTENT_TYPES = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "image/avif": "AVIF",
} as const;

export const VIDEO_CONTENT_TYPES = {
  "video/mp4": "MP4",
  "video/webm": "WebM",
} as const;

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
