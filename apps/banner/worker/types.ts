import type { SidebarSwitchLink } from "@service-arito/ui";
import type { ServiceCatalogItem } from "../shared/services";

export type Bindings = Env & {
  PUBLIC_MEDIA_ORIGIN?: string;
  REDIRECT_APP_TO_ACCOUNT?: string;
};

export type SessionRow = {
  id: string;
  user_id: string;
  account_session_id: string;
  token_hash: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    requestId: string;
    session: SessionRow;
  };
};

export type BannerPermission = "banner.view" | "banner.create" | "banner.update" | "banner.delete";
export type LinkPermission = "link.view" | "link.create" | "link.update" | "link.delete";

export type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode: boolean;
};

export type AccountWork = {
  id: string;
  name: string;
  languageSettings: {
    primaryLocale: string;
    locales: string[];
  } | null;
};

export type BannerAuthorizedCircle = {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "integration";
  permissions: BannerPermission[];
  works: AccountWork[];
  workScoped?: boolean;
};

export type SessionWork = AccountWork & {
  iconUrl: string | null;
};

export type AccountCircle = Omit<BannerAuthorizedCircle, "works"> & {
  iconUrl: string | null;
  works: SessionWork[];
  linkPermissions: LinkPermission[];
};

export type BannerAuthorizationContext = {
  account: Omit<AccountIdentity, "avatarUrl">;
  circles: BannerAuthorizedCircle[];
};

export type AccountAuthorization = {
  account: AccountIdentity;
  circles: AccountCircle[];
  accountSessionId: string;
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
};

export type IssuedLi1Link = import('@service-arito/brand/contracts').IssuedServiceLink;
