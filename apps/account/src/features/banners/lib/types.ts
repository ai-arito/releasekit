import type { BannerPermission, LinkPermission } from "@service-arito/banner-core/worker";
import type { SessionCircle } from "../../shared/session";

export type {
  BannerPermission, LinkPermission, ManagedBanner, ManagedBannerVariant,
  ManagedCircle, ManagedWork, MediaGuidance, Note,
} from "@service-arito/banner-core/worker";

export type Session = {
  account: { id: string };
  circles: Array<SessionCircle<BannerPermission, { id: string }> & { linkPermissions: LinkPermission[] }>;
};

export type IssuedLi1Link = import('@service-arito/brand/contracts').IssuedServiceLink;
export type Li1LinkItem = import('@service-arito/brand/contracts').ServiceLinkListItem;
export type Li1LinkListResponse = import('@service-arito/brand/contracts').ServiceLinkListResponse;
