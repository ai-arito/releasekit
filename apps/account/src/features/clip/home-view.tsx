import { useWorkPage } from "../work-page";
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { ArrowRight, Bug, Clock, Lightning, Sparkle } from "@phosphor-icons/react";
import { Avatar, buttonClass, EmptyState, PermissionNotice, Skeleton, StatusDot } from "@service-arito/ui";
import { useAccount } from "../../context/account-context";
import { useAccountNavigation } from "../../context/navigation-context";
import { PageFetchError } from "./components/ui";
import { fetchProjectsOverview, peekProjectsOverview, type ProjectOverviewItem } from "./lib/api";
import { formatRelativeTime } from "./lib/format";
import type { DomainProject, SessionCircle } from "./lib/session";

export function HomeView({
  projects,
  circles,
}: {
  projects: DomainProject[];
  circles?: readonly SessionCircle[];
}) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigation = useAccountNavigation();
  const { bootstrap } = useAccount();

  const showAll = searchParams.get("view") === "all";
  const activeContext = navigation.context;
  const savedContext = bootstrap.workContext?.context ?? null;
  const contextCircleId = activeContext?.circleId ?? (!activeContext ? savedContext?.circleId ?? undefined : undefined);
  const contextWorkId = activeContext?.workId ?? (!activeContext ? savedContext?.workId ?? undefined : undefined);

  const matchedWork =
    !showAll && contextWorkId
      ? projects.find(
          (project) =>
            project.id === contextWorkId &&
            (!contextCircleId || project.circleId === contextCircleId) &&
            project.permissions.includes("clip.view"),
        )
      : undefined;

  const selectedCircleId = !showAll ? contextCircleId : undefined;

  if (matchedWork) {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("view");
    const nextSearch = nextParams.toString();
    return (
      <Navigate
        to={{
          pathname: `/app/clip/projects/${matchedWork.id}/issues`,
          search: nextSearch ? `?${nextSearch}` : "",
        }}
        state={location.state}
        replace
      />
    );
  }

  const visible = projects.filter(
    (project) =>
      project.permissions.includes("clip.view") && (!selectedCircleId || project.circleId === selectedCircleId),
  );

  const page = useWorkPage(visible, selectedCircleId);
  const projectIds = page.items.map((project) => project.id).join(",");
  const selectedCircle = selectedCircleId ? circles?.find((c) => c.id === selectedCircleId) : undefined;
  const selectedCircleForbidden = Boolean(selectedCircle && !selectedCircle.permissions.includes("clip.view"));
  const allCirclesForbidden = Boolean(
    !selectedCircleForbidden &&
      circles &&
      circles.length > 0 &&
      !circles.some((c) => c.permissions.includes("clip.view")),
  );
  const onlyCircle = circles?.length === 1 ? circles[0] : undefined;

  return (
    <>
      <div className="clip-head">
        <h1>作品を選択</h1>
      </div>
      {selectedCircleForbidden && selectedCircle && (
        <PermissionNotice
          missingAction="エラー監視の閲覧"
          circleName={selectedCircle.name}
          manageHref={`/app/circles/${selectedCircle.id}`}
        />
      )}
      {allCirclesForbidden && (
        <PermissionNotice
          missingAction="エラー監視の閲覧"
          circleName={onlyCircle?.name}
          manageHref={onlyCircle ? `/app/circles/${onlyCircle.id}` : "/app/circles"}
        />
      )}
      {visible.length === 0 ? (
        !selectedCircleForbidden && !allCirclesForbidden ? (
          <EmptyState
            title="表示できる作品がありません"
            icon={<Bug size={24} />}
            actions={
              <Link
                className={buttonClass({ variant: "primary", size: "sm" })}
                to={selectedCircleId ? `/app/circles/${selectedCircleId}/works` : "/app/circles"}
              >
                作品を作成
              </Link>
            }
          />
        ) : null
      ) : (
        <>
          {page.controls}
          <ProjectGrid key={projectIds} projectIds={projectIds} visible={page.items} />
        </>
      )}
    </>
  );
}

function ProjectGrid({ projectIds, visible }: { projectIds: string; visible: DomainProject[] }) {
  const [overview, setOverview] = useState<Map<string, ProjectOverviewItem> | null>(() => {
    const cached = peekProjectsOverview(projectIds);
    return cached ? new Map(cached.projects.map((p) => [p.projectId, p])) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void fetchProjectsOverview(projectIds, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setOverview(new Map(res.projects.map((p) => [p.projectId, p])));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "作品一覧を取得できませんでした。");
      });
    return () => controller.abort();
  }, [attempt, projectIds]);

  return (
    <>
      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}
      <ul className="clip-work-grid">
        {visible.map((project) => {
          const stats = overview?.get(project.id);
          const openIssues = stats?.openIssues ?? 0;
          const totalOccurrences = stats?.totalOccurrences ?? 0;
          const enabled = stats?.enabled ?? true;
          return (
            <li key={project.id} className="clip-work-card clip-work-card--linked">
              <div className="clip-work-card__header">
                <Avatar name={project.name} src={project.iconUrl} square size="md" />
                <div className="clip-work-card__names">
                  <Link className="clip-work-card__link" to={`/app/clip/projects/${project.id}/issues`}>
                    <b>{project.name}</b>
                  </Link>
                  <small>{project.circleName}</small>
                </div>
                <ArrowRight size={18} aria-hidden="true" />
              </div>
              <div className="clip-work-primary">
                <Link className="clip-work-card__stat" to={`/app/clip/projects/${project.id}/issues`} title="未解決エラー">
                  <span className="clip-work-primary__label"><Bug size={13} aria-hidden="true" />未解決</span>
                  <b className={openIssues > 0 ? "is-warning" : undefined}>
                    {overview ? openIssues.toLocaleString("ja-JP") : <Skeleton variant="text" width="3em" />}
                  </b>
                </Link>
                <Link className="clip-work-card__stat" to={`/app/clip/projects/${project.id}/issues?status=all`} title="総発生回数">
                  <span className="clip-work-primary__label"><Lightning size={13} aria-hidden="true" />総発生</span>
                  <b>{overview ? totalOccurrences.toLocaleString("ja-JP") : <Skeleton variant="text" width="3em" />}</b>
                </Link>
              </div>
              <div className="clip-work-card__stats">
                <div className="clip-work-card__open">
                  <span className="clip-state" title={enabled ? "エラー受付中" : "エラー受付停止中"}>
                    <StatusDot state={enabled ? "ok" : "paused"} size="sm" />
                    {enabled ? "受付中" : "停止中"}
                  </span>
                  <span className="stat-chip clip-stat-time" title={`最終発生 ${formatRelativeTime(stats?.lastSeenAt)}`}>
                    <span className="stat-chip__icon" aria-hidden="true"><Clock size={12} /></span>
                    <span className="stat-chip__val" aria-hidden="true">{formatRelativeTime(stats?.lastSeenAt)}</span>
                    <span className="vh">最終発生 {formatRelativeTime(stats?.lastSeenAt)}</span>
                  </span>
                  <Link
                    className="clip-work-card__stat clip-work-card__setup-link"
                    to={`/app/clip/projects/${project.id}/setup`}
                    aria-label={`${project.name} の AI 導入`}
                    title="AI ワンクリック導入"
                  >
                    <Sparkle size={14} aria-hidden="true" />
                    AI 導入
                  </Link>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
