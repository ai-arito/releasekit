import type {
  ChangelogChannel,
  ChangelogEntryStatus,
  ChangelogLocalization,
  ChangelogPlatform,
  ChangelogSettings,
  ChangelogUpdateType,
} from "@service-arito/logset-core/browser";
import type { SidebarSwitchLink } from "@service-arito/ui";
import type { ServiceCatalogItem } from "@service-arito/brand";

export type Theme = "system" | "light" | "dark";
export type LogsetPermission = "logset.view" | "logset.create" | "logset.update" | "logset.delete";
export type EntryPublishMode = "draft" | "now" | "scheduled";

export type SessionSnapshot = {
  account: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    theme: Theme;
    developerMode: boolean;
  };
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
      languageSettings: { primaryLocale: string; locales: string[] } | null;
    }>;
  }>;
  workspaceSwitch?: SidebarSwitchLink;
};

export type ManagedOutput = {
  id: string;
  publicId: string;
  name: string;
  circle: { id: string; name: string };
  work: { id: string; name: string };
  publicUrl: string;
  jsonUrl: string;
  li1Url: string | null;
  settings: ChangelogSettings;
  createdAt: number;
  updatedAt: number;
};

export type ChangelogEntry = {
  id: string;
  version: string;
  localizations: ChangelogLocalization[];
  missingLocales: string[];
  updateType: ChangelogUpdateType | null;
  platforms: ChangelogPlatform[];
  channel: ChangelogChannel | null;
  status: ChangelogEntryStatus;
  publishedAt: number;
  createdAt: number;
  updatedAt: number;
};

export type OutputDetail = {
  output: ManagedOutput;
  entries: ChangelogEntry[];
  hasMore: boolean;
};

export type DashboardBootstrap = {
  snapshot: SessionSnapshot;
  outputs: ManagedOutput[];
  detail: OutputDetail | null;
};
