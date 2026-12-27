import type { CircleRole, CircleIntegrationMode, DefaultHomeService } from "../../shared/account-types";
import type { WorkContextSnapshot } from "@service-arito/brand/contracts";
import type { SidebarSwitchLink } from "@service-arito/ui";
export type { CircleRole, CircleIntegrationMode, DefaultHomeService } from "../../shared/account-types";
export type { ApiMcpUsageActorKind, CircleApiMcpUsage } from "../../shared/api-mcp-usage";
import type { Theme } from "../../shared/theme";

export type { Theme };

export type AccountSnapshot = {
  user: {
    id: string;
    email: string;
    displayName: string;
    theme: Theme;
    developerMode: boolean;
    defaultHomeService: DefaultHomeService;
    avatarUrl: string | null;
    createdAt: number;
    loginNotice: boolean;
  };
  identities: Array<{
    id: string;
    provider: "google" | "discord" | "github";
    email: string | null;
    createdAt: number;
    lastUsedAt: number;
  }>;
  passkeyBootstrapRequiresReauth: boolean;
  passkeys: Array<{
    id: string;
    name: string;
    deviceType: "singleDevice" | "multiDevice";
    backedUp: boolean;
    createdAt: number;
    lastUsedAt: number | null;
    createdOn: string | null;
    addedWithEmailCode: boolean;
  }>;
  emailCodePasskeysToReview: string[];
  sessions: Array<{
    id: string;
    deviceName: string;
    userAgent: string;
    browser: string;
    country: string | null;
    createdAt: number;
    lastUsedAt: number;
    expiresAt: number;
    current: boolean;
    authenticationMethod: "passkey" | "google" | "discord" | "github" | "email" | null;
  }>;
  passkeyAddByEmailCodeUntil: number | null;
  circles: CircleSummary[];
  deletionRequestedCircles: DeletionRequestedCircle[];
};

type AccountBootstrapCircle = CircleDetail & {
  works: Work[] | null;
  selectedWork?: Work | null;
};

export type AccountBootstrap = AccountSnapshot & {
  workContext: WorkContextSnapshot;
  workContextStale: boolean;
  selectedCircle: AccountBootstrapCircle | null;
  workspaceSwitch?: SidebarSwitchLink;
};

export type DeletionRequestedCircle = {
  id: string;
  name: string;
  deletionRequestedAt: number;
  deletesAt: number;
};

export type CircleSummary = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: CircleRole;
  joinedAt: number;
  workCount: number | null;
  memberCount: number | null;
  createdAt?: number;
};

export type CircleDetail = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: CircleRole;
  permissions: string[];
  allowedEmailDomains: string[];
  createdAt: number;
  updatedAt: number;
};

export type PermissionGroup = {
  id: string;
  name: string;
  description: string;
  default: boolean;
  system: boolean;
  createdAt: number;
  updatedAt: number;
  permissions: string[];
};

export type Member = {
  id: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  role: CircleRole;
  joinedAt: number;
  permissionGroupIds: string[];
};

export type Work = {
  id: string;
  name: string;
  iconUrl: string | null;
  languageSettings: {
    primaryLocale: string;
    locales: string[];
  } | null;
  createdAt: number;
  updatedAt: number;
};

export type CircleIntegration = {
  id: string;
  name: string;
  description: string;
  mode: CircleIntegrationMode;
  memberOnly: boolean;
  clientId: string;
  credentialHint: string;
  redirectUris: string[];
  privacyPolicyUrl: string | null;
  termsOfServiceUrl: string | null;
  status: "active" | "disabled";
  permissions: string[];
  workIds: string[];
  createdBy: { id: string; displayName: string; isFormerMember: boolean } | null;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
  disabledAt: number | null;
};

export type CircleIntegrationGuide = {
  clientId: string;
  mode: CircleIntegrationMode;
  endpoints: { authorization: string | null; token: string; call: string; tools: string };
  permissions: string[];
  workIds: string[];
  oauth: Record<string, unknown> & { grantType: "authorization_code" | "client_credentials" };
  request: {
    method: "POST";
    contentType: string;
    headers: { Authorization: string };
    body: { name: string; input: { circleId: string } };
  };
  setupMarkdown: string;
  openapi: Record<string, unknown>;
};
