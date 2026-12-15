export const SERVICE_IDS = ["account", "li1", "banner", "logset", "clip", "comic"] as const;
export const SERVICE_ICON_NAMES = ["account", "link", "banner", "history", "clip", "comic"] as const;

export type ServiceId = (typeof SERVICE_IDS)[number];
export type ServiceIconName = (typeof SERVICE_ICON_NAMES)[number];

export type ServiceCatalogItem = {
  id: ServiceId;
  name: string;
  href: string;
  icon: ServiceIconName;
};

export const CLIP_SERVICE: ServiceCatalogItem = {
  id: "clip",
  name: "クリップ",
  href: "https://clip.releasekit.example.com/app",
  icon: "clip",
};
