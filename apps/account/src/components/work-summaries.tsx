import { useAccount } from "../context/account-context";
import { Heading } from '@astryxdesign/core/Heading';
import { Surface, StatusDot, type StatusDotState } from '@service-arito/ui';
import { ArrowRight } from "@phosphor-icons/react";
import type { CircleOverview } from "../../shared/circle-overview";
import { PAGE_SIZE } from "../../shared/list-page";
import { PageControls } from "@service-arito/ui";
import { useListPage } from "./list-page";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { contextSearch, getService } from "@service-arito/brand";
import {
  HUB_SERVICES,
  type HubServiceId,
  type SummaryCount,
  type SummaryState,
  type SummaryValueMap,
  type WorkSummary,
  type WorkSummaryResponse,
  type WorkTarget,
} from "@service-arito/brand/contracts";
import { Avatar, ServiceGlyph, SummaryCell, formatSummaryCount } from "@service-arito/ui";
import { useAccountNavigation } from "../context/navigation-context";
import { api, errorMessage, jsonBody } from "../lib/api";
import { accessibleServices } from "../lib/service-access";
import type { CircleDetail, CircleSummary, Work } from "../lib/types";
import { LoadErrorNotice } from "./ui";

export function useWorkSummaries(targets: readonly WorkTarget[]) {
  const key = JSON.stringify(targets);
  const [state, setState] = useState<{ key: string; works: readonly WorkSummary[] } | null>(() =>
    targets.length === 0 ? { key, works: [] } : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const input = JSON.parse(key) as WorkTarget[];
    setError(null);
    if (input.length === 0) {
      setState({ key, works: [] });
      return;
    }
    const abort = new AbortController();
    void (async () => {
      try {
        const works: WorkSummary[] = [];
        for (let offset = 0; offset < input.length; offset += 100) {
          const response = await api<WorkSummaryResponse>("/account/work-summary", { method: "POST", signal: abort.signal, ...jsonBody({ targets: input.slice(offset, offset + 100) }) });
          works.push(...response.works);
        }
        if (!abort.signal.aborted) setState({ key, works });
      } catch (error) { if (!abort.signal.aborted) setError(errorMessage(error)); }
    })();
    return () => abort.abort();
  }, [key, attempt]);
  return { works: state?.key === key ? state.works : null, error, retry: () => setAttempt(n => n + 1) };
}

export function useOverview(circleId: string | undefined, activeWork?: Work | null) {
  const { snapshot } = useAccount();
  const page = useListPage<Work>(circleId ? `/circles/${circleId}/works` : null);
  const works = page.items ?? [];
  const targets = page.items && activeWork && !works.some(work => work.id === activeWork.id) ? [...works, activeWork] : works;
  const summary = useWorkSummaries(circleId ? targets.map(work => ({ circleId, workId: work.id })) : []);
  const [overview, setOverview] = useState<{ id: string; data: CircleOverview | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const all = !activeWork && page.total > PAGE_SIZE ? circleId : undefined;
  useEffect(() => {
    if (!all) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<CircleOverview>(`/circles/${all}/overview`, { signal }).then(data => {
      if (!signal.aborted) setOverview({ id: all, data, error: null });
    }).catch(error => {
      if (!signal.aborted) setOverview({ id: all, data: null, error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [all, attempt, snapshot.circles]);
  const current = overview?.id === all ? overview : null;
  return {
    page, summary,
    totals: all ? current?.data ?? null : undefined,
    error: current?.error,
    retry: () => setAttempt(n => n + 1),
  };
}

export function circleStatus(service: HubServiceId, totals: CircleOverview): ServiceVisualStatus {
  if (service !== "logset") return serviceStatusMeta(service, totals[service]);
  if (totals.logset.status !== "ready") return serviceStatusMeta(service, totals.logset);
  const { published, scheduled } = totals.logset.value;
  return logsetStatus(published, scheduled);
}

function logsetStatus(published: number, scheduled: number): ServiceVisualStatus {
  if (published > 0) return { dot: "active", shortText: String(published), label: `公開作品 ${published}件` };
  if (scheduled > 0) return { dot: "scheduled", shortText: String(scheduled), label: `予約作品 ${scheduled}件` };
  return { dot: "empty", shortText: "—", label: "公開なし" };
}

export type ServiceVisualStatus = {
  dot: StatusDotState;
  shortText: string;
  label: string;
  warn?: boolean;
};

function isZeroCount(count: SummaryCount): boolean {
  return count.value === 0 && count.precision === "exact";
}

export function serviceStatusMeta<S extends HubServiceId>(
  service: S,
  summary: SummaryState<SummaryValueMap[S]>,
): ServiceVisualStatus {
  if (summary.status === "not-used") return { dot: "empty", shortText: "—", label: "未利用" };
  if (summary.status === "forbidden") return { dot: "paused", shortText: "—", label: "権限なし" };
  if (summary.status === "failed") return { dot: "danger", shortText: "!", label: "取得失敗" };

  if (service === "li1") {
    const links = (summary.value as SummaryValueMap["li1"]).links;
    const count = formatSummaryCount(links);
    return isZeroCount(links)
      ? { dot: "empty", shortText: "—", label: "0件" }
      : { dot: "active", shortText: count, label: `${count}件` };
  }
  if (service === "banner") {
    const v = summary.value as SummaryValueMap["banner"];
    if (!isZeroCount(v.live)) {
      const live = formatSummaryCount(v.live);
      return { dot: "active", shortText: live, label: `公開中 ${live}` };
    }
    if (!isZeroCount(v.scheduled)) {
      const sched = formatSummaryCount(v.scheduled);
      return { dot: "scheduled", shortText: sched, label: `予約 ${sched}` };
    }
    return { dot: "empty", shortText: "—", label: "公開中なし" };
  }
  if (service === "logset") {
    const v = summary.value as SummaryValueMap["logset"];
    if (v.latest) return { dot: "active", shortText: `v${v.latest.version}`, label: `公開中 v${v.latest.version}` };
    if (v.next) return { dot: "scheduled", shortText: `v${v.next.version}`, label: `公開予約 v${v.next.version}` };
    return { dot: "empty", shortText: "—", label: "公開なし" };
  }
  const v = summary.value as SummaryValueMap["clip"];
  if (v.attention.value > 0) {
    const attn = formatSummaryCount(v.attention);
    return { dot: "warn", shortText: attn, label: `要確認 ${attn}`, warn: true };
  }
  if (v.unresolved.value > 0) {
    const unres = formatSummaryCount(v.unresolved);
    return { dot: "neutral", shortText: unres, label: `未解決 ${unres}` };
  }
  return { dot: "ok", shortText: "0", label: "未解決 0件" };
}

export function aggregateServiceStatus(
  service: HubServiceId,
  workSummaries: readonly WorkSummary[],
): ServiceVisualStatus {
  if (workSummaries.length === 0) return { dot: "empty", shortText: "—", label: "未利用" };
  if (workSummaries.length === 1) return serviceStatusMeta(service, workSummaries[0]!.services[service]);

  const states = workSummaries.map((item) => item.services[service]);
  const ready = states.filter((s): s is Extract<typeof s, { status: "ready" }> => s.status === "ready");
  if (ready.length === 0) {
    if (states.some((s) => s.status === "failed")) return { dot: "danger", shortText: "!", label: "取得失敗" };
    if (states.every((s) => s.status === "forbidden")) return { dot: "paused", shortText: "—", label: "権限なし" };
    return { dot: "empty", shortText: "—", label: "未利用" };
  }

  if (service === "li1") {
    let total = 0;
    let atLeast = false;
    for (const s of ready) {
      const links = (s.value as SummaryValueMap["li1"]).links;
      total += links.value;
      if (links.precision === "at-least") atLeast = true;
    }
    const text = `${total}${atLeast ? "+" : ""}`;
    return total > 0
      ? { dot: "active", shortText: text, label: `${text}件` }
      : { dot: "empty", shortText: "—", label: "0件" };
  }
  if (service === "banner") {
    let live = 0;
    let liveAtLeast = false;
    let scheduled = 0;
    let scheduledAtLeast = false;
    for (const s of ready) {
      const v = s.value as SummaryValueMap["banner"];
      live += v.live.value;
      if (v.live.precision === "at-least") liveAtLeast = true;
      scheduled += v.scheduled.value;
      if (v.scheduled.precision === "at-least") scheduledAtLeast = true;
    }
    if (live > 0 || liveAtLeast) {
      const text = `${live}${liveAtLeast ? "+" : ""}`;
      return { dot: "active", shortText: text, label: `公開中 ${text}` };
    }
    if (scheduled > 0 || scheduledAtLeast) {
      const text = `${scheduled}${scheduledAtLeast ? "+" : ""}`;
      return { dot: "scheduled", shortText: text, label: `予約 ${text}` };
    }
    return { dot: "empty", shortText: "—", label: "公開中なし" };
  }
  if (service === "logset") {
    let published = 0;
    let scheduled = 0;
    for (const s of ready) {
      const v = s.value as SummaryValueMap["logset"];
      if (v.latest) published += 1;
      else if (v.next) scheduled += 1;
    }
    return logsetStatus(published, scheduled);
  }
  let attention = 0;
  let attentionAtLeast = false;
  let unresolved = 0;
  let unresolvedAtLeast = false;
  for (const s of ready) {
    const v = s.value as SummaryValueMap["clip"];
    attention += v.attention.value;
    if (v.attention.precision === "at-least") attentionAtLeast = true;
    unresolved += v.unresolved.value;
    if (v.unresolved.precision === "at-least") unresolvedAtLeast = true;
  }
  if (attention > 0 || attentionAtLeast) {
    const text = `${attention}${attentionAtLeast ? "+" : ""}`;
    return { dot: "warn", shortText: text, label: `要確認 ${text}`, warn: true };
  }
  if (unresolved > 0 || unresolvedAtLeast) {
    const text = `${unresolved}${unresolvedAtLeast ? "+" : ""}`;
    return { dot: "neutral", shortText: text, label: `未解決 ${text}` };
  }
  return { dot: "ok", shortText: "0", label: "未解決 0件" };
}

export type UpcomingScheduleItem = {
  workId: string;
  workName: string;
  service: "banner" | "logset";
  detail: string;
};

export function collectUpcomingSchedules(
  circle: Pick<CircleDetail, "id" | "permissions">,
  works: readonly Work[],
  summaries: readonly WorkSummary[] | null,
  activeWork?: Work | null,
): UpcomingScheduleItem[] {
  if (!summaries || summaries.length === 0) return [];
  const usable = new Set(accessibleServices(circle.permissions).map(({ service }) => service.id));
  const targets = activeWork ? [activeWork] : works;
  const items: UpcomingScheduleItem[] = [];

  const byWork = new Map(summaries.filter(entry => entry.circleId === circle.id).map(entry => [entry.workId, entry]));
  for (const work of targets) {
    const summary = byWork.get(work.id);
    if (!summary) continue;

    if (usable.has("banner") && summary.services.banner.status === "ready") {
      const scheduled = summary.services.banner.value.scheduled;
      if (!isZeroCount(scheduled)) {
        items.push({
          workId: work.id,
          workName: work.name,
          service: "banner",
          detail: `公開予約 ${formatSummaryCount(scheduled)}件`,
        });
      }
    }

    if (usable.has("logset") && summary.services.logset.status === "ready") {
      const next = summary.services.logset.value.next;
      if (next) {
        items.push({
          workId: work.id,
          workName: work.name,
          service: "logset",
          detail: `公開予約 v${next.version}`,
        });
      }
    }
  }

  return items;
}

export function UpcomingSchedulesSection({
  circle,
  works,
  summaries,
  totals,
  activeWork = null,
}: {
  circle: Pick<CircleDetail, "id" | "permissions">;
  works: readonly Work[];
  summaries: readonly WorkSummary[] | null;
  activeWork?: Work | null;
  totals?: CircleOverview | null;
}) {
  const [start, setStart] = useState(0);
  const schedules = useMemo(() => totals?.schedules.flatMap(({ workId, name, banners, version }) => {
    const result: UpcomingScheduleItem[] = [];
    if (banners) result.push({ workId, workName: name, service: "banner", detail: "公開予約 " + banners + "件" });
    if (version) result.push({ workId, workName: name, service: "logset", detail: "公開予約 v" + version });
    return result;
  }), [totals]);
  const items = totals === undefined ? collectUpcomingSchedules(circle, works, summaries, activeWork) : schedules ?? [];
  const offset = start < items.length ? start : 0;
  if (items.length === 0) return null;

  return (
    <section className="section" aria-labelledby="upcoming-schedules-title">
      <div className="section__head">
        <Heading level={2} id="upcoming-schedules-title">直近の予約</Heading>
        <span className="section__count num">{items.length}</span>
      </div>
      <ul className="panel panel--clip plain-list" aria-label="直近の予約一覧">
        {items.slice(offset, offset + PAGE_SIZE).map((item) => (
          <li key={item.workId + ":" + item.service}>
            <Link className="row" to={(item.service === "banner" ? "/app/banners" : "/app/changelogs") + contextSearch({ circleId: circle.id, workId: item.workId }, "account")}>
              <StatusDot state="scheduled" size="sm" />
              <ServiceGlyph icon={getService(item.service).icon} size={18} />
              <span className="row__main">
                <span className="row__title">
                  {activeWork ? getService(item.service).name : `${item.workName} · ${getService(item.service).name}`}
                </span>
              </span>
              <span className="muted num">{item.detail}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      <PageControls pageSize={PAGE_SIZE} offset={offset} total={items.length} onChange={setStart} />
    </section>
  );
}

export function WorkTileGrid({
  circle,
  works,
  summaries,
  error,
}: {
  circle: Pick<CircleSummary, "id" | "name">;
  works: readonly Work[];
  summaries: readonly WorkSummary[] | null;
  error?: string | null;
}) {
  const { href } = useAccountNavigation();
  const byWork = new Map(summaries?.filter(item => item.circleId === circle.id).map(item => [item.workId, item]));
  return (
    <ul className="work-tiles plain-list" aria-label={`${circle.name}の作品一覧`}>
      {works.map((work) => {
        const data = byWork.get(work.id);
        return (
          <li key={work.id}>
            <Link
              className="panel work-tile"
              to={href(`/app/circles/${circle.id}/works/${work.id}`)}
            >
              <Avatar name={work.name} src={work.iconUrl} size="lg" square />
              <span className="work-tile__name">{work.name}</span>
              <span className="work-tile__dots" aria-busy={!error && !data ? true : undefined}>
                {HUB_SERVICES.map((service) => {
                  const info = getService(service);
                  if (!data) {
                    if (error) {
                      const tip = `${info.name}: 取得失敗`;
                      return (
                        <span key={service} className="work-tile__dot" title={tip}>
                          <StatusDot state="danger" size="sm" />
                          <span className="vh">{tip}</span>
                        </span>
                      );
                    }
                    return (
                      <span key={service} className="work-tile__dot">
                        <span className="skel skel--dot" aria-hidden="true" />
                      </span>
                    );
                  }
                  const meta = serviceStatusMeta(service, data.services[service]);
                  const tip = `${info.name}: ${meta.label}`;
                  return (
                    <span key={service} className="work-tile__dot" title={tip}>
                      <StatusDot state={meta.dot} size="sm" />
                      <span className="vh">{tip}</span>
                    </span>
                  );
                })}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function WorkServiceCards({ circle, work }: { circle: CircleDetail; work: Work }) {
  const summary = useWorkSummaries([{ circleId: circle.id, workId: work.id }]);
  const usable = new Set(accessibleServices(circle.permissions).map(({ service }) => service.id));
  const data = summary.works?.find(item => item.workId === work.id);
  if (summary.error) return <LoadErrorNotice message={summary.error} onRetry={summary.retry} />;
  return <div className="service-cards" aria-busy={!data || undefined}>{HUB_SERVICES.map(service => {
    const item = getService(service);
    const content = <>
      <span className="service-cards__name"><ServiceGlyph icon={item.icon} size={20} />{item.name}{usable.has(service) && <ArrowRight size={16} className="service-cards__arrow" aria-hidden="true" />}</span>
      {data ? <SummaryCell service={service} summary={data.services[service]} onRetry={summary.retry} /> : <span className="skel skel--pill" aria-hidden="true" />}
    </>;
    return usable.has(service)
      ? service === "li1"
        ? <Link key={service} className="panel service-cards__item" to={`/app/links${contextSearch({ circleId: circle.id, workId: work.id }, "account")}`}>{content}</Link>
        : service === "banner"
          ? <Link key={service} className="panel service-cards__item" to={`/app/banners${contextSearch({ circleId: circle.id, workId: work.id }, "account")}`}>{content}</Link>
          : service === "logset"
            ? <Link key={service} className="panel service-cards__item" to={`/app/changelogs${contextSearch({ circleId: circle.id, workId: work.id }, "account")}`}>{content}</Link>
            : <Link key={service} className="panel service-cards__item" to={`/app/clip/projects/${work.id}/issues${contextSearch({ circleId: circle.id, workId: work.id }, "account")}`}>{content}</Link>
      : <Surface padding={0} key={service} className="panel service-cards__item">{content}</Surface>;
  })}</div>;
}

export function CircleWorkSummary({
  circle,
  works,
  summaries,
}: {
  circle: CircleDetail;
  works: readonly Work[];
  summaries?: readonly WorkSummary[] | null;
}) {
  const fetched = useWorkSummaries(summaries === undefined ? works.map((work) => ({ circleId: circle.id, workId: work.id })) : []);
  const activeSummaries = summaries !== undefined ? summaries : fetched.works;
  if (summaries === undefined && fetched.error) {
    return <LoadErrorNotice message={fetched.error} onRetry={fetched.retry} />;
  }
  return <WorkTileGrid circle={circle} works={works} summaries={activeSummaries} />;
}
