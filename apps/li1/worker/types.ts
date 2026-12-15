import type { SidebarSwitchLink } from "@service-arito/ui";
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

export type Li1Permission = "link.view" | "link.create" | "link.update" | "link.delete";

export type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode: boolean;
};

type AuthorizedCircle<Role extends string> = {
  id: string;
  name: string;
  role: Role;
  permissions: Li1Permission[];
  works: Array<{ id: string; name: string }>;
  workScoped?: boolean;
};

type SessionCircle = Omit<AuthorizedCircle<"owner" | "admin" | "member">, "works"> & {
  iconUrl: string | null;
  works: Array<{ id: string; name: string; iconUrl: string | null }>;
};

export type AccountAuthorization = {
  account: AccountIdentity;
  accountSessionId: string;
  services: ServiceCatalogItem[];
  circles: SessionCircle[];
  workspaceSwitch?: SidebarSwitchLink;
};

export type Li1AuthorizationContext = {
  account: AccountIdentity;
  circles: Array<AuthorizedCircle<"owner" | "admin" | "member" | "integration">>;
};
