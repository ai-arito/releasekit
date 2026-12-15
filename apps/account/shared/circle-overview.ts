import type { SummaryState, SummaryValueMap } from "@service-arito/brand/contracts";

export type CircleOverview = {
  li1: SummaryState<SummaryValueMap["li1"]>;
  banner: SummaryState<SummaryValueMap["banner"]>;
  clip: SummaryState<SummaryValueMap["clip"]>;
  logset: SummaryState<{ published: number; scheduled: number }>;
  schedules: { workId: string; name: string; banners: number; version: string | null }[];
};
