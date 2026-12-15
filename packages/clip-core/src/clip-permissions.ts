export const CLIP_PERMISSIONS = [
  "clip.view",
  "clip.manage",
  "clip.raw.view",
  "clip.connector.manage",
  "clip.delivery.manage",
  "clip.project.settings.manage",
  "clip.circle.settings.manage",
] as const;

export const CLIP_SERVICE_PERMISSIONS = [...CLIP_PERMISSIONS] as const;
export type ClipPermission = (typeof CLIP_SERVICE_PERMISSIONS)[number];
