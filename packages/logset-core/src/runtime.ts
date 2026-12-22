import type { WorkLanguageCurrent, WorkLanguageDeadline } from "./work-languages";

export type LogsetPermission =
  | "logset.view"
  | "logset.create"
  | "logset.update"
  | "logset.delete";

export type LogsetAccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode?: boolean;
};

export type LogsetAuthorizationCircle = {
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

export type LogsetAuthorizationContext = {
  account: LogsetAccountIdentity;
  circles: LogsetAuthorizationCircle[];
};

export type LogsetSessionAuthorization = LogsetAuthorizationContext & {
  accountSessionId: string;
};

export type IssuedLi1Link = {
  id: string;
  code: string;
  fixedUrl: string;
  destinationUrl: string;
  workId: string;
  source: "logset";
};

export type LogsetRuntime = {
  db: D1Database;
  publicOrigin: string;
  li1ShortOrigin: string;
  limitOperation: (key: string) => Promise<void>;
  flushPublicCachePurges: () => void;
  currentAccountWorkLanguages: (
    scope: { circleId: string; workId: string },
    deadline: WorkLanguageDeadline,
  ) => Promise<WorkLanguageCurrent>;
  issueLi1Link: (input: {
    userId: string;
    accountSessionId: string;
    circleId: string;
    workId: string;
    publicOutputId: string;
    destinationUrl: string;
  }) => Promise<IssuedLi1Link>;
};
