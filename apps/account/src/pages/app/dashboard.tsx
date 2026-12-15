import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink, Avatar, Button, EmptyState, LoadErrorNotice, PageHeader } from '../../components/ui';
import { ArrowRight, Cube, GearSix, LockSimple, Plus, UserPlus, UsersThree } from "@phosphor-icons/react";
import { useAccountNavigation, useCircleNavigation } from "../../context/navigation-context";
import { contextSearch, getService } from "@service-arito/brand";
import { HUB_SERVICES, type HubServiceId, type WorkSummary } from "@service-arito/brand/contracts";
import { ServiceGlyph, StatChip, StatusDot, Surface } from "@service-arito/ui";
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
  serviceStatusMeta,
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

function ServiceMicroVisual({ service }: { service: HubServiceId }) {
  if (service === "li1") {
    return (
      <div className="mini-ui mini-ui--li1" aria-hidden="true">
        <span className="mini-ui__pill mini-ui__pill--strong">
          <span className="vdot vdot--sm vdot--active" />
          <span className="mini-ui__bar mini-ui__bar--short" />
        </span>
        <svg className="mini-ui__arrow" width="18" height="12" viewBox="0 0 18 12" fill="none">
          <path d="M1 6h14M11 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="mini-ui__pill">
          <span className="mini-ui__bar mini-ui__bar--med" />
        </span>
      </div>
    );
  }
  if (service === "banner") {
    return (
      <div className="mini-ui mini-ui--banner" aria-hidden="true">
        <div className="mini-ui__banner-frame">
          <span className="mini-ui__banner-thumb" />
          <span className="mini-ui__banner-lines">
            <span className="mini-ui__bar mini-ui__bar--med" />
            <span className="mini-ui__bar mini-ui__bar--short" />
          </span>
          <span className="vdot vdot--sm vdot--active" />
        </div>
      </div>
    );
  }
  if (service === "logset") {
    return (
      <div className="mini-ui mini-ui--logset" aria-hidden="true">
        <div className="mini-ui__tl-row">
          <span className="vdot vdot--sm vdot--active" />
          <span className="mini-ui__bar mini-ui__bar--short" />
          <span className="mini-ui__bar mini-ui__bar--long" />
        </div>
        <div className="mini-ui__tl-row">
          <span className="vdot vdot--sm vdot--empty" />
          <span className="mini-ui__bar mini-ui__bar--short" />
          <span className="mini-ui__bar mini-ui__bar--med" />
        </div>
      </div>
    );
  }
  return (
    <div className="mini-ui mini-ui--clip" aria-hidden="true">
      <div className="mini-ui__clip-dots">
        <span className="vdot vdot--sm vdot--ok" />
        <span className="vdot vdot--sm vdot--ok" />
        <span className="vdot vdot--sm vdot--warn" />
      </div>
      <div className="mini-ui__clip-bars">
        <span style={{ height: "45%" }} />
        <span style={{ height: "75%" }} />
        <span style={{ height: "35%" }} />
        <span style={{ height: "90%" }} />
        <span style={{ height: "55%" }} />
      </div>
    </div>
  );
}

export function OverviewToolCards({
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
  const circleWorkSummaries = !work && canAggregateWorks && resolvedSummaries
    ? resolvedSummaries.filter((item) => item.circleId === circle.id)
    : null;

  return (
    <>
      <div className="overview-tools" aria-busy={canAggregateWorks && !error && resolvedSummaries === null ? true : undefined}>
        {HUB_SERVICES.map((serviceId) => {
          const info = getService(serviceId);
          const canOpen = usable.has(serviceId);
          const status = !canOpen || !canAggregateWorks
            ? null
            : error
              ? { dot: "danger" as const, shortText: "!", label: "取得失敗", warn: false }
              : work
                ? activeWorkSummary ? serviceStatusMeta(serviceId, activeWorkSummary.services[serviceId]) : null
                : totals ? circleStatus(serviceId, totals)
                : circleWorkSummaries ? aggregateServiceStatus(serviceId, circleWorkSummaries) : null;

          const inner = (
            <>
              <div className="overview-tool__head">
                <span className="overview-tool__icon" aria-hidden="true">
                  <ServiceGlyph icon={info.icon} size={22} />
                </span>
                <span className="overview-tool__name">{info.name}</span>
                {(!canOpen || canAggregateWorks) && (
                  <span className="overview-tool__status">
                    {!canOpen ? (
                      <span className="overview-tool__badge" title="権限なし">
                        <LockSimple size={14} aria-hidden="true" />
                        <span className="vh">権限なし</span>
                      </span>
                    ) : status ? (
                      <span className="overview-tool__badge" title={`${info.name}: ${status.label}`}>
                        <StatusDot state={status.dot} size="sm" />
                        <span className={status.warn ? "num is-warn" : "num"} aria-hidden="true">{status.shortText}</span>
                        <span className="vh">{status.label}</span>
                      </span>
                    ) : (
                      <span className="skel skel--pill" aria-hidden="true" />
                    )}
                  </span>
                )}
              </div>
              <ServiceMicroVisual service={serviceId} />
            </>
          );

          return canOpen ? (
            serviceId === "li1" ? (
              <Link
                key={serviceId}
                className="panel overview-tool"
                to={`/app/links${contextSearch(ctx, "account")}`}
                aria-label={status ? `${info.name}（${status.label}）を開く` : `${info.name}を開く`}
              >
                {inner}
              </Link>
            ) : serviceId === "banner" ? (
              <Link
                key={serviceId}
                className="panel overview-tool"
                to={`/app/banners${contextSearch(ctx, "account")}`}
                aria-label={status ? `${info.name}（${status.label}）を開く` : `${info.name}を開く`}
              >
                {inner}
              </Link>
            ) : serviceId === "logset" ? (
              <Link
                key={serviceId}
                className="panel overview-tool"
                to={`/app/changelogs${contextSearch(ctx, "account")}`}
                aria-label={status ? `${info.name}（${status.label}）を開く` : `${info.name}を開く`}
              >
                {inner}
              </Link>
            ) : (
              <Link
                key={serviceId}
                className="panel overview-tool"
                to={work ? `/app/clip/projects/${work.id}/issues${contextSearch(ctx, "account")}` : `/app/clip${contextSearch(ctx, "account")}`}
                aria-label={status ? `${info.name}（${status.label}）を開く` : `${info.name}を開く`}
              >
                {inner}
              </Link>
            )
          ) : (
            <Surface padding={0} key={serviceId} className="panel overview-tool overview-tool--disabled">
              {inner}
            </Surface>
          );
        })}
      </div>
    </>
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
    : snapshot.circles[0] ?? null;
  const canViewWorks = Boolean(activeTarget?.circle.permissions.includes("work.view"));
  const canCreateWork = Boolean(activeTarget?.circle.permissions.includes("work.create"));
  const canInvite = Boolean(activeTarget?.circle.permissions.includes("member.invite"));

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
          <Surface padding={0} className="panel overview-hero">
            <div className="overview-hero__main">
              <Avatar
                name={activeTarget.work ? activeTarget.work.name : activeTarget.circle.name}
                src={activeTarget.work ? activeTarget.work.iconUrl : activeTarget.circle.iconUrl}
                size="md"
                square
              />
              <div className="overview-hero__text">
                <div className="overview-hero__title-row">
                  <Heading level={2} className="overview-hero__name">
                    {activeTarget.work ? activeTarget.work.name : activeTarget.circle.name}
                  </Heading>
                </div>
                <div className="overview-hero__meta">
                  {activeSummary && activeSummary.memberCount !== null && (
                    <StatChip
                      icon={<UsersThree size={14} aria-hidden="true" />}
                      value={activeSummary.memberCount}
                      label={`メンバー ${activeSummary.memberCount}人`}
                    />
                  )}
                  {activeSummary && activeSummary.workCount !== null && (
                    <StatChip
                      icon={<Cube size={14} aria-hidden="true" />}
                      value={activeSummary.workCount}
                      label={`作品 ${activeSummary.workCount}件`}
                    />
                  )}
                </div>
              </div>
            </div>
            <div className="overview-hero__actions">
              <ActionLink
                variant="secondary"
                size="sm"
                to={href(activeTarget.work ? `/app/circles/${activeTarget.circle.id}/works/${activeTarget.work.id}` : `/app/circles/${activeTarget.circle.id}/settings`)}
                aria-label={activeTarget.work ? "作品設定" : "サークル設定"}
                title={activeTarget.work ? "作品設定" : "サークル設定"}
              >
                <GearSix size={16} aria-hidden="true" />設定
              </ActionLink>
              {canCreateWork && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setCreateWorkOpen(true)}
                  aria-label="作品を追加"
                  title="作品を追加"
                >
                  <Plus size={16} aria-hidden="true" />追加
                </Button>
              )}
              {canInvite && (
                <ActionLink
                  variant="secondary"
                  size="sm"
                  to={href(`/app/circles/${activeTarget.circle.id}/members`)}
                  state={{ invite: true }}
                  aria-label="メンバーを招待"
                  title="メンバーを招待"
                >
                  <UserPlus size={16} aria-hidden="true" />招待
                </ActionLink>
              )}
            </div>
          </Surface>
        </section>
      )}

      {activeTarget && (
        <section className="section" aria-label="制作ツール">
          {!canViewWorks && workSummaries.error && (
            <LoadErrorNotice message={workSummaries.error} onRetry={workSummaries.retry} />
          )}
          <OverviewToolCards
            circle={activeTarget.circle}
            work={activeTarget.work}
            totals={overview.totals}
            summaries={page.items ? workSummaries.works : null}
            error={page.error ?? overview.error ?? workSummaries.error}
          />
        </section>
      )}

      {activeTarget && (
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
