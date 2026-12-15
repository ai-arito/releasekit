import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Bug, Clock, Lightning, Sparkle } from "@phosphor-icons/react";
import { Avatar, buttonClass, EmptyState, Skeleton, StatusDot } from "@service-arito/ui";
import { ACCOUNT_ORIGIN } from "@service-arito/brand";
import { PageFetchError } from "../components/ui";
import { fetchProjectsOverview, peekProjectsOverview, type ProjectOverviewItem } from "./api";
import { formatRelativeTime } from "./format";
import type { DomainProject } from "./session";
import { useWorkContext } from "./work-context";

export function HomeView({ projects }: { projects: DomainProject[] }) {
  const [searchParams] = useSearchParams();
  const work = useWorkContext();
  const showAll = searchParams.get("view") === "all";
  const selectedCircleId = !showAll ? work.value?.circleId : undefined;

  const [overview, setOverview] = useState<Map<string, ProjectOverviewItem> | null>(() => {
    const cached = peekProjectsOverview();
    return cached ? new Map(cached.projects.map((p) => [p.projectId, p])) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void fetchProjectsOverview(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setOverview(new Map(res.projects.map((p) => [p.projectId, p])));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "作品一覧を取得できませんでした。");
      });
    return () => controller.abort();
  }, [attempt]);

  const visible = projects.filter(
    (project) => project.permissions.includes("clip.view") && (!selectedCircleId || project.circleId === selectedCircleId),
  );

  return (
    <>
      <div className="clip-head">
        <h1>作品を選択</h1>
      </div>
      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}
      {visible.length === 0 ? (
        <EmptyState
          title="表示できる作品がありません"
          icon={<Bug size={24} />}
          actions={
            <a className={buttonClass({ variant: "primary", size: "sm" })} href={`${ACCOUNT_ORIGIN}/app`}>
              アカウントで作品を作成
            </a>
          }
        />
      ) : (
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
                    <Link className="clip-work-card__link" to={`/app/projects/${project.id}/issues`}>
                      <b>{project.name}</b>
                    </Link>
                    <small>{project.circleName}</small>
                  </div>
                  <ArrowRight size={18} aria-hidden="true" />
                </div>
                <div className="clip-work-primary">
                  <Link className="clip-work-card__stat" to={`/app/projects/${project.id}/issues`} title="未解決エラー">
                    <span className="clip-work-primary__label"><Bug size={13} aria-hidden="true" />未解決</span>
                    <b className={openIssues > 0 ? "is-warning" : undefined}>
                      {overview ? openIssues.toLocaleString("ja-JP") : <Skeleton variant="text" width="3em" />}
                    </b>
                  </Link>
                  <Link className="clip-work-card__stat" to={`/app/projects/${project.id}/issues?status=all`} title="総発生回数">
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
                      to={`/app/projects/${project.id}/setup`}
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
      )}
    </>
  );
}
