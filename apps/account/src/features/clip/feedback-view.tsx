import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  CaretDown,
  ChatCircleText,
  Clock,
  GlobeSimple,
  MagnifyingGlass,
  User,
} from "@phosphor-icons/react";
import { EmptyState, Skeleton, StatusDot, Tag, type StatusDotState } from "@service-arito/ui";
import {
  ISSUE_STATUS_LABELS,
  formatReleaseVersion,
  type FeedbackListResponse,
  type FeedbackReportSummary,
  type IssueStatus,
} from "@service-arito/clip-core/browser";
import { Button, PageFetchError } from "./components/ui";
import { fetchFeedbackList, peekFeedbackList } from "./lib/api";
import { formatRelativeTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

const STATUS_TABS: readonly { value: IssueStatus | "all"; label: string }[] = [
  { value: "open", label: "未解決" },
  { value: "resolved", label: "解決済み" },
  { value: "ignored", label: "無視" },
  { value: "all", label: "すべて" },
];

const FEEDBACK_FILTER_KEYS = ["status", "env", "q"] as const;

function feedbackDotState(status: IssueStatus): StatusDotState {
  if (status === "open") return "danger";
  if (status === "resolved") return "ok";
  return "empty";
}

function previewMessage(msg: string): string {
  const single = msg.replace(/\s+/gu, " ").trim();
  return single.length > 140 ? `${single.slice(0, 139)}…` : single;
}

export function FeedbackView({ project }: { project: DomainProject }) {
  const [searchParams, setSearchParams] = useSearchParams();

  const statusParam = (searchParams.get("status") as IssueStatus | "all" | null) ?? "open";
  const status: IssueStatus | "all" = ["open", "resolved", "ignored", "all"].includes(statusParam)
    ? statusParam
    : "open";
  const environment = searchParams.get("env") ?? "";
  const query = searchParams.get("q") ?? "";

  const currentFilters = { status, environment, query, limit: 50, offset: 0 };
  const [draftQuery, setDraftQuery] = useState(query);
  const [data, setData] = useState<FeedbackListResponse | null>(
    () => peekFeedbackList(project.id, currentFilters),
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !peekFeedbackList(project.id, currentFilters));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setDraftQuery(query);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    const filters = { status, environment, query, limit: 50, offset: 0 };
    const cached = attempt === 0 ? peekFeedbackList(project.id, filters) : null;
    if (cached) {
      setData(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    void fetchFeedbackList(project.id, filters, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "フィードバック一覧を取得できませんでした。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, status, environment, query, attempt]);

  function updateParam(patch: Record<string, string>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (!value || (key === "status" && value === "open")) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setSearchParams(next, { replace: true });
  }

  function clearFilters() {
    const next = new URLSearchParams(searchParams);
    for (const key of FEEDBACK_FILTER_KEYS) next.delete(key);
    setSearchParams(next, { replace: true });
  }

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    updateParam({ q: draftQuery.trim() });
  }

  const counts = data?.counts ?? { open: 0, resolved: 0, ignored: 0 };
  const totalAll = counts.open + counts.resolved + counts.ignored;
  const isTrueEmpty = Boolean(data && totalAll === 0 && !query && !environment);
  const environments = data?.environments ?? [];
  const showEnvFilter = environments.length >= 2 || Boolean(environment);

  return (
    <>
      <div className="clip-head">
        <h1>フィードバック</h1>
      </div>

      {!isTrueEmpty && (
        <div className="clip-filters">
          <div className="seg" role="group" aria-label="ステータス">
            {STATUS_TABS.map((tab) => {
              const count = tab.value === "all" ? totalAll : counts[tab.value];
              return (
                <button
                  key={tab.value}
                  type="button"
                  className="seg__opt"
                  aria-pressed={status === tab.value}
                  onClick={() => updateParam({ status: tab.value })}
                >
                  {tab.label}
                  {data && <span className="seg__count">{count}</span>}
                </button>
              );
            })}
          </div>

          <form
            className="filter-bar clip-toolbar"
            role="search"
            aria-label="フィードバックの絞り込み"
            onSubmit={handleSearchSubmit}
          >
            <div className="inline-search clip-toolbar__search">
              <MagnifyingGlass size={16} aria-hidden="true" />
              <input
                type="search"
                aria-label="フィードバックを検索"
                placeholder="メッセージ・送信者・タグを検索"
                value={draftQuery}
                onChange={(e) => setDraftQuery(e.target.value)}
              />
            </div>
            {showEnvFilter && (
              <div className="inline-select clip-toolbar__select">
                <GlobeSimple size={16} className="inline-select__icon" aria-hidden="true" />
                <select
                  aria-label="環境"
                  value={environment}
                  onChange={(e) => updateParam({ env: e.target.value })}
                >
                  <option value="">すべての環境</option>
                  {environments.map((envName) => (
                    <option key={envName} value={envName}>{envName}</option>
                  ))}
                </select>
                <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
              </div>
            )}
          </form>
        </div>
      )}

      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      {loading && !data ? (
        <div className="skel-stack" role="status" aria-busy="true">
          <span className="vh">フィードバック一覧を読み込んでいます</span>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} variant="row" />
          ))}
        </div>
      ) : data && data.items.length === 0 ? (
        isTrueEmpty ? (
          <div className="clip-card clip-empty-panel">
            <EmptyState
              title="まだフィードバックは届いていません。"
              icon={<ChatCircleText size={24} />}
              actions={
                <p className="clip-empty-note">
                  ゲーム内のフォームから Sentry Feedback Envelope を送信するとここに届きます。
                </p>
              }
            />
          </div>
        ) : (
          <div className="clip-empty">
            <p>条件に一致するフィードバックがありません。</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
            >
              絞り込みを解除
            </Button>
          </div>
        )
      ) : data ? (
        <ul className="clip-table clip-issue-table" aria-label="フィードバック一覧">
          {data.items.map((item: FeedbackReportSummary) => {
            const receivedText = formatRelativeTime(item.receivedAt);
            const versionText = formatReleaseVersion(item.gameVersion);
            return (
              <li key={item.id} className="clip-table__row clip-issue-row">
                <span className="clip-issue-status">
                  <StatusDot state={feedbackDotState(item.status)} label={ISSUE_STATUS_LABELS[item.status]} />
                </span>
                <div className="clip-table__main clip-table__main--stack">
                  <Link to={`/app/clip/projects/${project.id}/feedback/${item.id}`}>
                    {previewMessage(item.message)}
                  </Link>
                  <div className="clip-table__meta">
                    {showEnvFilter && item.environment && <Tag tone="outline">{item.environment}</Tag>}
                    {item.associatedEventId && <Tag>エラー関連付け</Tag>}
                    {versionText && <span className="clip-num">{versionText}</span>}
                    {item.contactName && (
                      <span className="clip-table__sender">
                        <User size={12} aria-hidden="true" style={{ display: "inline", verticalAlign: "-1px", marginRight: "4px" }} />
                        {item.contactName}
                      </span>
                    )}
                  </div>
                </div>
                <div className="clip-issue-stats">
                  <span className="stat-chip clip-stat-time" title={`受信 ${receivedText}`}>
                    <span className="stat-chip__icon" aria-hidden="true"><Clock size={13} /></span>
                    <span className="stat-chip__val" aria-hidden="true">{receivedText}</span>
                    <span className="vh">受信 {receivedText}</span>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
