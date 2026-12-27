import { WorkHomeCockpit } from "../../components/work-home-cockpit";
import { servicePath } from "../../lib/landing-routes";
import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink, Avatar, Button, EmptyState, LoadErrorNotice, PageHeader } from '../../components/ui';
import { ArrowRight, Cube, GearSix, LockSimple, Plus, UserPlus, UsersThree } from "@phosphor-icons/react";
import { useAccountNavigation, useCircleNavigation } from "../../context/navigation-context";
import { contextSearch, getService } from "@service-arito/brand";
import { HUB_SERVICES, type HubServiceId, type WorkSummary } from "@service-arito/brand/contracts";
import { StatChip, StatusDot, Surface } from "@service-arito/ui";
import type { CircleOverview } from "../../../shared/circle-overview";
import { useState } from "react";
import { Link } from "react-router-dom";
import { CircleRows } from "../../components/circle-rows";
import { EmailCodePasskeyReviewNotice } from "../../components/email-code-passkey-review";
import { CreateCircleDialog } from "../../components/create-circle-dialog";
import { CreateWorkDialog } from "../../components/create-work-dialog";
import {
  UpcomingSchedulesSection,
  WorkTileGrid,
  aggregateServiceStatus,
  useOverview,
  circleStatus,
} from "../../components/work-summaries";
import { useAccount } from "../../context/account-context";
import { accessibleServices } from "../../lib/service-access";
import type { CircleDetail, Work } from "../../lib/types";

type ServiceTarget = { circle: CircleDetail; work: Work | null };
const targetContext = ({ circle, work }: ServiceTarget) => ({
  circleId: circle.id,
  ...(work ? { workId: work.id } : {}),
});

export function OverviewStatus({
  circle,
  work,
  totals,
  summaries,
  error,
}: {
  circle: CircleDetail;
  work: Work | null;
  totals?: CircleOverview | null;
  summaries: readonly WorkSummary[] | null;
  error?: string | null;
}) {
  const usable = new Set(accessibleServices(circle.permissions).map(({ service }) => service.id));
  const ctx = targetContext({ circle, work });
  const canAggregateWorks = Boolean(work) || circle.permissions.includes("work.view");
  const resolvedSummaries = totals === null ? null : summaries;
  const activeWorkSummary = work
    ? resolvedSummaries?.find((item) => item.circleId === circle.id && item.workId === work.id) ?? null
    : null;
  if (work) return <WorkHomeCockpit key={work.id} circle={circle} work={work} summary={activeWorkSummary} error={error} />;
  const entries = resolvedSummaries?.filter(item => item.circleId === circle.id);
  function tool(id: HubServiceId) {
    const info = getService(id);
    if (!usable.has(id)) return <span key={id}><LockSimple />{info.name} · 閲覧権限なし</span>;
    const status = totals ? circleStatus(id, totals) : entries ? aggregateServiceStatus(id, entries) : null;
    return (
      <Link key={id} className={status?.warn ? "home-alert" : undefined} to={servicePath(id) + contextSearch(ctx, "account")}>
        <strong>{info.name}{id === "clip" && "（全作品）"}</strong>
        {error ? "取得失敗" : !canAggregateWorks ? "開く" : status
          ? <span><StatusDot state={status.dot} size="sm" /> {status.label}</span>
          : <span className="skel skel--pill" />}
        <ArrowRight aria-hidden="true" />
      </Link>
    );
  }
  return <div className="home-stack">
    <div className="panel home-summary">{tool("clip")}</div>
    <div className="panel home-summary">{HUB_SERVICES.filter(id => id !== "clip").map(tool)}</div>
  </div>;
}

export function OverviewHero({ circle, work, counts, circlePage, onCreate, inviteVariant = "secondary" }: ServiceTarget & {
  counts: { memberCount: number | null; workCount: number | null } | null;
  circlePage?: boolean;
  onCreate: () => void;
  inviteVariant?: "primary" | "secondary";
}) {
  const { href } = useAccountNavigation();
  const target = work ?? circle;
  const base = `/app/circles/${circle.id}`;
  const settings = work ? `${base}/works/${work.id}` : `${base}/settings`;
  const label = work ? "作品設定" : "サークル設定";
  return (
    <Surface padding={0} className={circlePage ? "panel overview-hero circle-identity" : "panel overview-hero"}>
      <div className="overview-hero__main">
        <Avatar name={target.name} src={target.iconUrl} size="md" square />
        <div className="overview-hero__text">
          <div className="overview-hero__title-row">
            <Heading level={circlePage ? 1 : 2} className="overview-hero__name">{target.name}</Heading>
          </div>
          {counts && (
            <div className="overview-hero__meta">
              {counts.memberCount !== null && (
                <StatChip
                  icon={<UsersThree size={14} aria-hidden="true" />}
                  value={counts.memberCount}
                  label={`メンバー ${counts.memberCount}人`}
                />
              )}
              {counts.workCount !== null && (
                <StatChip
                  icon={<Cube size={14} aria-hidden="true" />}
                  value={counts.workCount}
                  label={`作品 ${counts.workCount}件`}
                />
              )}
            </div>
          )}
        </div>
      </div>
      <div className="overview-hero__actions">
        <ActionLink variant="secondary" size="sm" to={href(settings)} aria-label={label} title={label}>
          <GearSix size={16} aria-hidden="true" />設定
        </ActionLink>
        {circle.permissions.includes("work.create") && (
          <Button variant="secondary" size="sm" onClick={onCreate} aria-label="作品を追加" title="作品を追加">
            <Plus size={16} aria-hidden="true" />追加
          </Button>
        )}
        {circle.permissions.includes("member.invite") && (
          <ActionLink variant={inviteVariant} size="sm" to={href(`${base}/members`)} state={{ invite: true }} aria-label="メンバーを招待" title="メンバーを招待">
            <UserPlus size={16} aria-hidden="true" />招待
          </ActionLink>
        )}
      </div>
    </Surface>
  );
}

export function DashboardPage() {
  const { href, context } = useAccountNavigation();
  const { snapshot } = useAccount();
  const { known, work } = useCircleNavigation();
  const [createCircleOpen, setCreateCircleOpen] = useState(false);
  const [createWorkOpen, setCreateWorkOpen] = useState(false);

  const hasCircles = snapshot.circles.length > 0;
  const showCirclesSection = snapshot.circles.length !== 1;
  const activeTarget = known && known.id === context?.circleId ? { circle: known, work } : null;
  const activeSummary = activeTarget
    ? snapshot.circles.find((item) => item.id === activeTarget.circle.id) ?? null
    : null;
  const canViewWorks = Boolean(activeTarget?.circle.permissions.includes("work.view"));
  const canCreateWork = Boolean(activeTarget?.circle.permissions.includes("work.create"));

  const overview = useOverview(canViewWorks ? activeTarget?.circle.id : undefined, activeTarget?.work);
  const { page, summary: workSummaries } = overview;

  return (
    <>
      <PageHeader title="概要" />
      <div className="notice-stack">
        <EmailCodePasskeyReviewNotice linkToSecurity />
      </div>

      {activeTarget && (
        <section aria-label="作業中の対象">
          <OverviewHero
            {...activeTarget}
            counts={{ memberCount: activeSummary?.memberCount ?? null, workCount: activeSummary?.workCount ?? null }}
            onCreate={() => setCreateWorkOpen(true)}
          />
        </section>
      )}

      {activeTarget && (
        <section className="section" aria-label="制作ツール">
          {!canViewWorks && workSummaries.error && (
            <LoadErrorNotice message={workSummaries.error} onRetry={workSummaries.retry} />
          )}
          <OverviewStatus
            circle={activeTarget.circle}
            work={activeTarget.work}
            totals={overview.totals}
            summaries={page.items ? workSummaries.works : null}
            error={page.error ?? overview.error ?? workSummaries.error}
          />
        </section>
      )}

      {activeTarget && !activeTarget.work && (
        <UpcomingSchedulesSection
          circle={activeTarget.circle}
          totals={overview.totals}
          works={page.items ?? []}
          summaries={workSummaries.works}
          activeWork={activeTarget.work}
        />
      )}

      {page.error && <LoadErrorNotice message={page.error} onRetry={page.reload} />}
      {overview.error && <LoadErrorNotice message={overview.error} onRetry={overview.retry} />}
      {activeTarget && canViewWorks && page.items && (
        <section className="section" aria-labelledby="dashboard-works-title">
          <div className="section__head">
            <Heading level={2} id="dashboard-works-title">作品</Heading>
            <span className="section__count num">{page.total}</span>
            <div className="section__actions">
              <Link className="more-link" to={href(`/app/circles/${activeTarget.circle.id}/works`)} aria-label="すべての作品">
                すべて<ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
          </div>
          {workSummaries.error && <LoadErrorNotice message={workSummaries.error} onRetry={workSummaries.retry} />}
          {page.total === 0 ? (
            <EmptyState
              icon={<Cube size={24} />}
              label="作品なし"
              action={canCreateWork ? (
                <Button size="sm" onClick={() => setCreateWorkOpen(true)} aria-label="作品を追加">
                  <Plus size={16} aria-hidden="true" />追加
                </Button>
              ) : undefined}
            />
          ) : (
            <WorkTileGrid
              circle={activeTarget.circle}
              works={page.items}
              summaries={workSummaries.works}
              error={workSummaries.error}
            />
          )}
          {page.controls}
        </section>
      )}

      {showCirclesSection && (
        <section className="section" aria-labelledby="dashboard-circles-title">
          <div className="section__head">
            <Heading level={2} id="dashboard-circles-title">サークル</Heading>
            <span className="section__count num">{snapshot.circles.length}</span>
            {hasCircles && (
              <div className="section__actions">
                <Link className="more-link" to={href("/app/circles")} aria-label="すべてのサークル">
                  すべて<ArrowRight size={15} aria-hidden="true" />
                </Link>
                <Button variant="secondary" size="sm" onClick={() => setCreateCircleOpen(true)} aria-label="サークルを作成" title="サークルを作成">
                  <Plus size={16} aria-hidden="true" />作成
                </Button>
              </div>
            )}
          </div>
          {!hasCircles ? (
            <EmptyState
              icon={<UsersThree size={24} />}
              label="サークルなし"
              action={
                <Button onClick={() => setCreateCircleOpen(true)} aria-label="サークルを作成">
                  <Plus size={16} aria-hidden="true" />作成
                </Button>
              }
            />
          ) : (
            <CircleRows circles={snapshot.circles.slice(0, 5)} currentId={context?.circleId} />
          )}
        </section>
      )}

      <CreateCircleDialog open={createCircleOpen} onClose={() => setCreateCircleOpen(false)} />
      {activeTarget && (
        <CreateWorkDialog
          circleId={activeTarget.circle.id}
          open={createWorkOpen}
          onClose={() => setCreateWorkOpen(false)}
        />
      )}
    </>
  );
}
