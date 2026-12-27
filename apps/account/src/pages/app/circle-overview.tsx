import { useQuickCreate } from "../../lib/use-quick-create";
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Avatar, Button, EmptyState, LoadErrorNotice, LoadingScreen, Notice } from '../../components/ui';
import { Tag } from '@service-arito/ui';
import { ArrowRight, Cube, Plus } from "@phosphor-icons/react";
import { useListPage } from "../../components/list-page";
import { useAccount } from "../../context/account-context";
import { useAccountNavigation } from "../../context/navigation-context";
import { useEffect, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { UpcomingSchedulesSection, WorkTileGrid, useOverview } from "../../components/work-summaries";
import { CreateWorkDialog } from "../../components/create-work-dialog";
import { OverviewHero, OverviewStatus } from "./dashboard";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import type { Member } from "../../lib/types";
import { roleLabel, roleTagTone } from "../../lib/format";

export function CircleOverviewPage() {
  const { href } = useAccountNavigation();
  const { circle } = useOutletContext<CircleOutletContext>();
  const { snapshot } = useAccount();
  const counts = snapshot.circles.find(item => item.id === circle.id);
  const location = useLocation();
  const [joinedEntry, setJoinedEntry] = useState<string | null>(null);
  useEffect(() => {
    try {
      if (sessionStorage.getItem("releasekit.joinedCircle") === circle.id) {
        sessionStorage.removeItem("releasekit.joinedCircle");
        setJoinedEntry(location.key);
      }
    } catch {
      // Router state remains available for same-document navigation.
    }
  }, [circle.id, location.key]);
  const joined = joinedEntry === location.key || (location.state as { joinedCircle?: unknown } | null)?.joinedCircle === true;
  const [createOpen, setCreateOpen] = useState(false);
  const canViewMembers = circle.permissions.includes("member.view");
  const canViewWorks = circle.permissions.includes("work.view");
  const canCreateWork = circle.permissions.includes("work.create");
  useQuickCreate(canCreateWork, () => setCreateOpen(true));

  const memberPage = useListPage<Member>(canViewMembers ? `/circles/${circle.id}/members` : null);
  const members = memberPage.items;
  const overview = useOverview(canViewWorks ? circle.id : undefined);
  const { page, summary: workSummaries } = overview;
  const works = page.items;
  const error = memberPage.error ?? page.error;

  const base = `/app/circles/${circle.id}`;
  const memberCount = members ? memberPage.total : counts?.memberCount ?? null;
  const workCount = works ? page.total : counts?.workCount ?? null;
  const header = (
    <OverviewHero
      circle={circle} work={null} circlePage
      counts={{
        memberCount: canViewMembers ? memberCount : null,
        workCount: canViewWorks ? workCount : null,
      }}
      onCreate={() => setCreateOpen(true)}
      inviteVariant={works && page.total === 0 ? "secondary" : "primary"}
    />
  );

  const joinedNotice = joined && <Notice announce tone="success">{circle.name}に参加しました。</Notice>;
  if (error) return <>{header}{joinedNotice}<LoadErrorNotice message={error} onRetry={memberPage.error ? memberPage.reload : page.reload} /></>;
  if (!members || !works) return <>{header}<LoadingScreen label="サークルを読み込んでいます" /></>;

  return (
    <>
      {header}
      {joinedNotice}
      <section className="section" aria-label="制作ツール">
        {!canViewWorks && workSummaries.error && (
          <LoadErrorNotice message={workSummaries.error} onRetry={workSummaries.retry} />
        )}
        <OverviewStatus circle={circle} work={null} totals={overview.totals} summaries={workSummaries.works} error={overview.error ?? workSummaries.error} />
      </section>

      {overview.error && <LoadErrorNotice message={overview.error} onRetry={overview.retry} />}
      <UpcomingSchedulesSection totals={overview.totals} circle={circle} works={works} summaries={workSummaries.works} />

      {canViewWorks && (
        <section className="section" aria-labelledby="circle-works-title">
          <div className="section__head">
            <Heading level={2} id="circle-works-title">作品</Heading>
            <span className="section__count num">{page.total}</span>
            <div className="section__actions">
              <Link className="more-link" to={href(`${base}/works`)} aria-label="すべての作品">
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
                <Button size="sm" onClick={() => setCreateOpen(true)} aria-label="作品を追加">
                  <Plus size={16} aria-hidden="true" />追加
                </Button>
              ) : undefined}
            />
          ) : (
            <WorkTileGrid circle={circle} works={works} summaries={workSummaries.works} error={workSummaries.error} />
          )}
          {page.controls}
        </section>
      )}

      {canViewMembers && (
        <section className="section" aria-labelledby="circle-members-title">
          <div className="section__head">
            <Heading level={2} id="circle-members-title">メンバー</Heading>
            <span className="section__count num">{memberPage.total}</span>
            <div className="section__actions">
              <Link className="more-link" to={href(`${base}/members`)} aria-label="すべてのメンバー">
                すべて<ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
          </div>
          <ul className="panel panel--clip plain-list" aria-label="メンバー（先頭の5人）">
            {members.slice(0, 5).map((member) => (
              <li key={member.id} className="row">
                <Avatar name={member.displayName} src={member.avatarUrl} />
                <span className="row__main"><Text as="span" type="body"><span className="row__title">{member.displayName}</span></Text></span>
                {member.role !== "member" && <Tag tone={roleTagTone(member.role)}>{roleLabel(member.role)}</Tag>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {canViewWorks && <CreateWorkDialog circleId={circle.id} open={createOpen} onClose={() => setCreateOpen(false)} />}
    </>
  );
}
