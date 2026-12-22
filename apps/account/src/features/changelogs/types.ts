import type { DashboardBootstrap as Bootstrap, LogsetPermission } from "@service-arito/logset-core/worker";
import type { SessionCircle, SessionWork } from "../shared/session";

export type { ChangelogEntry, LogsetPermission, ManagedOutput, OutputDetail } from "@service-arito/logset-core/worker";
export type EntryPublishMode = "draft" | "now" | "scheduled";

type ChangelogWork = SessionWork & {
  languageSettings: { primaryLocale: string; locales: string[] } | null;
};

export type SessionSnapshot = {
  account: { developerMode: boolean };
  circles: SessionCircle<LogsetPermission, ChangelogWork>[];
};

export type DashboardBootstrap = Bootstrap<SessionSnapshot>;
