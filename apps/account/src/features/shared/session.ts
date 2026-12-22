import type { CircleRole } from "../../../shared/account-types";

export type SessionWork = { id: string; name: string; iconUrl: string | null };

export type SessionCircle<Permission, Work = SessionWork> = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: CircleRole;
  permissions: Permission[];
  works: Work[];
};
