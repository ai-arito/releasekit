import type { LinkSource } from "@service-arito/brand/contracts";
import type { SidebarSwitchLink } from "@service-arito/ui";
import type { ServiceCatalogItem } from "../../../../shared/services";

export type Li1Permission = "link.view" | "link.create" | "link.update" | "link.delete";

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
    permissions: Li1Permission[];
    works: Array<{ id: string; name: string; iconUrl: string | null }>;
  }>;
  workspaceSwitch?: SidebarSwitchLink;
};

export type ManagedLink = {
  id: string;
  code: string;
  source: LinkSource;
  fixedUrl: string;
  destinationUrl: string;
  forwardQuery: boolean;
  memo: string;
  circle: { id: string; name: string };
  work: { id: string; name: string | null } | null;
  suspended: boolean;
  paused: boolean;
  schedule: LinkSchedule | null;
  createdAt: number;
  updatedAt: number;
};

export type LinkSchedule = { destinationUrl: string; switchAt: number; revertAt: number | null; switched: boolean; revertUrl: string | null };

export type LinkHistoryEntry = {
  id: string;
  action: string;
  createdAt: number;
  actor: { id: string; you: boolean };
  destinationBefore: string | null;
  destinationAfter: string | null;
  restorable: boolean;
  before: string | null;
  after: string | null;
  schedule: { switchAt: number; revertAt: number | null } | null;
};

export type LinkHistory = { entries: LinkHistoryEntry[]; hasMore: boolean };

export type UpdatedLink = ManagedLink & { previousDestinationUrl: string };

export type CirclePage = { session: Session; circleId: string | null; workId: string | null; withoutWork: boolean; links: ManagedLink[]; hasNext: boolean; total: number; aiSearch: boolean };

export type AssistResult = { outcome: "ranked" | "no_match" | "no_candidates"; links: ManagedLink[]; candidates: number };
