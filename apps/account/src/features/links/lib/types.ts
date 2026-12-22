import type { SessionCircle } from "../../shared/session";
import type { Li1Permission, LinkHistoryEntry, ManagedLink } from "@service-arito/li1-core/worker";
export type { AssistResult, Li1Permission, LinkHistoryEntry, LinkSchedule, ManagedLink } from "@service-arito/li1-core/worker";

export type Session = { circles: SessionCircle<Li1Permission>[] };

export type LinkHistory = { entries: LinkHistoryEntry[]; hasMore: boolean };

export type UpdatedLink = ManagedLink & { previousDestinationUrl: string };

export type CirclePage = { session: Session; circleId: string | null; workId: string | null; withoutWork: boolean; links: ManagedLink[]; hasNext: boolean; total: number; aiSearch: boolean };
