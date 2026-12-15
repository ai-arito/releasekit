import type { SidebarSwitchLink } from "@service-arito/ui";
import type { ServiceCatalogItem } from "../../../../shared/services";

export type BannerPermission = "banner.view" | "banner.create" | "banner.update" | "banner.delete";
export type LinkPermission = "link.view" | "link.create" | "link.update" | "link.delete";

export type Session = {
  account: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    theme: "system" | "light" | "dark";
    developerMode: boolean;
  };
  services: ServiceCatalogItem[];
  circles: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    role: "owner" | "admin" | "member";
    permissions: BannerPermission[];
    linkPermissions: LinkPermission[];
    works: Array<{
      id: string;
      name: string;
      iconUrl: string | null;
      languageSettings: { primaryLocale: string; locales: string[] } | null;
    }>;
  }>;
  workspaceSwitch?: SidebarSwitchLink;
};

export type MediaGuidance = { mode: "pixels" | "ratio"; width: number; height: number; updatedAt: number };

export type ManagedWork = {
  mediaGuidance: MediaGuidance | null;
  id: string;
  name: string;
  circle: { id: string; name: string };
  permissions: BannerPermission[];
  publicUrls: Array<{ locale: string; url: string; isDefault: boolean; li1Link: IssuedLi1Link | null }>;
};

export type ManagedCircle = {
  id: string;
  name: string;
  permissions: BannerPermission[];
  languages: Array<{ locale: string; isDefault: boolean }>;
};

export type ManagedBannerVariant = {
  locale: string;
  useDefaultContent: boolean;
  mediaType: "image" | "video";
  mediaUrl: string;
  previewUrl: string;
  destinationUrl: string;
  fileName: string;
  byteSize: number;
  updatedAt: number;
};

export type ManagedBanner = {
  id: string;
  scope: "circle" | "work";
  circle: { id: string; name: string };
  work: { id: string; name: string } | null;
  name: string | null;
  paused: boolean;
  excludedWorkIds: string[];
  variants: ManagedBannerVariant[];
  missingLocales: string[];
  priority: number;
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type IssuedLi1Link = import('@service-arito/brand/contracts').IssuedServiceLink;
export type Li1LinkItem = import('@service-arito/brand/contracts').ServiceLinkListItem;
export type Li1LinkListResponse = import('@service-arito/brand/contracts').ServiceLinkListResponse;

export type Note = { body: string; updatedAt: number };
