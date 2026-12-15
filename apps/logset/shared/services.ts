export const SERVICE_IDS = ["account", "li1", "banner", "logset", "clip"] as const;
export const SERVICE_ICON_NAMES = ["account", "link", "banner", "history", "clip"] as const;

export type ServiceId = (typeof SERVICE_IDS)[number];
export type ServiceIconName = (typeof SERVICE_ICON_NAMES)[number];

export type ServiceCatalogItem = {
  id: ServiceId;
  name: string;
  href: string;
  icon: ServiceIconName;
};
