import type { ServiceCatalogItem } from "../shared/services";

export type Bindings = Env & {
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

export type LogsetPermission =
  | "logset.view"
  | "logset.create"
  | "logset.update"
  | "logset.delete";

export type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode: boolean;
};

type HubAuthorizedCircle = {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "integration";
  permissions: LogsetPermission[];
  workScoped?: boolean;
  works: Array<{
    id: string;
    name: string;
    languageSettings: {
      primaryLocale: string;
      locales: string[];
    } | null;
  }>;
};

export type SidebarSwitchIcon =
  | "workspace"
  | "issue"
  | "timer"
  | "library"
  | "chart"
  | "tool"
  | "grid"
  | "account";

export type SidebarSwitchLink = {
  label: string;
  href: string;
  icon?: SidebarSwitchIcon;
};

export type AccountAuthorization = {
  account: AccountIdentity;
  accountSessionId: string;
  services: ServiceCatalogItem[];
  circles: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    role: "owner" | "admin" | "member";
    permissions: LogsetPermission[];
    works: Array<{
      id: string;
      name: string;
      iconUrl: string | null;
      languageSettings: {
        primaryLocale: string;
        locales: string[];
      } | null;
    }>;
  }>;
  workspaceSwitch?: SidebarSwitchLink;
};

export type LogsetAuthorizationContext = {
  account: AccountIdentity;
  circles: HubAuthorizedCircle[];
};
