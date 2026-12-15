import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  CheckCircle,
  Copy,
  DownloadSimple,
  Eye,
  EyeSlash,
  Paperclip,
  Trash,
  X,
} from "@phosphor-icons/react";
import { Modal, SavingIndicator, Skeleton, StatusDot, Tag, type StatusDotState } from "@service-arito/ui";
import {
  CRASH_CATEGORY_LABELS,
  ENGINE_LABELS,
  ISSUE_STATUS_LABELS,
  SYMBOLICATION_STATUS_LABELS,
  formatReleaseVersion,
  type AttachmentPreviewResult,
  type ErrorEventRecord,
  type EventAttachmentMeta,
  type IssueDetail,
  type IssueStatus,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { CodeBlock } from "./components/code-block";
import { Sparkline } from "./components/sparkline";
import { Button, Notice, PageFetchError } from "./components/ui";
import {
  eventAttachmentDownloadUrl,
  fetchAttachmentPreview,
  fetchIssueDetail,
  patchIssue,
  peekIssueDetail,
  removeIssue,
  resymbolicateIssueApi,
  writeIssueDetailCache,
} from "./lib/api";
import { formatDateTime, formatRelativeTime, formatTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

const CONTEXT_LABELS: Record<string, string> = {
  makerName: "ツクール種別",
  scene: "シーン",
  level: "レベル",
  route: "ルート",
  url: "URL",
  script: "スクリプト",
  node: "ノード",
  object: "オブジェクト",
  mapId: "マップ ID",
  mapName: "マップ名",
  eventId: "イベント ID",
  commonEventId: "コモンイベント ID",
  scenario: "シナリオ",
  label: "ラベル",
  tagName: "タグ",
  tagIndex: "タグ位置",
  line: "行番号",
};

const PRIMARY_LOCATION_KEYS = new Set([
  "mapName",
  "mapId",
  "eventId",
  "commonEventId",
  "scenario",
  "label",
  "line",
  "tagName",
  "scene",
  "level",
  "route",
  "script",
  "node",
  "object",
]);

const TEXT_PREVIEW_EXT_RE = /\.(?:log|txt|json|xml|ini|cfg|yaml|yml|csv|md|runtime-xml)$/iu;

function isPreviewableAttachment(att: EventAttachmentMeta): boolean {
  if (att.sanitized) return true;
  const ct = (att.contentType || "").toLowerCase();
  if (ct.startsWith("text/") || ct === "application/json" || ct === "application/xml") return true;
  return TEXT_PREVIEW_EXT_RE.test(att.filename);
}

function issueDotState(status: IssueStatus): StatusDotState {
  if (status === "open") return "danger";
  if (status === "resolved") return "ok";
  return "empty";
}

export function IssueDetailView({
  project,
  developerMode,
  issueIdProp,
  embedded = false,
  listStatus,
  bulkSaving,
  onStatusChanged,
  onDeleted,
  onClose,
}: {
  project: DomainProject;
  developerMode: boolean;
  issueIdProp?: string;
  embedded?: boolean;
  listStatus?: IssueStatus;
  bulkSaving?: boolean;
  onStatusChanged?: (issueId: string, nextStatus: IssueStatus) => void;
  onDeleted?: (issueId: string) => void;
  onClose?: () => void;
}) {
  const params = useParams();
  const issueId = issueIdProp ?? params.issueId;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canManage = project.permissions.includes("clip.manage");

  const cachedInitial = issueId ? peekIssueDetail(project.id, issueId) : null;
  const [detail, setDetail] = useState<IssueDetail | null>(cachedInitial);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(cachedInitial?.events[0]?.id ?? null);
  const [note, setNote] = useState(cachedInitial?.issue.note ?? "");
  const noteDirtyRef = useRef(false);
  const [loading, setLoading] = useState(!cachedInitial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [showAllThreads, setShowAllThreads] = useState(false);
  const [openPreviews, setOpenPreviews] = useState<Record<string, boolean>>({});
  const [previewData, setPreviewData] = useState<Record<string, AttachmentPreviewResult>>({});
  const [previewLoading, setPreviewLoading] = useState<Record<string, boolean>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    noteDirtyRef.current = false;
  }, [project.id, issueId]);

  useEffect(() => {
    if (!issueId) return;
    const controller = new AbortController();
    const cached = attempt === 0 ? peekIssueDetail(project.id, issueId) : null;
    if (cached) {
      setDetail(cached);
      setSelectedEventId((cur) => (cur && cached.events.some((ev) => ev.id === cur) ? cur : cached.events[0]?.id ?? null));
      if (!noteDirtyRef.current) setNote(cached.issue.note);
      setLoading(false);
    } else {
      setDetail(null);
      setSelectedEventId(null);
      setNote("");
      setLoading(true);
    }
    setError(null);
    void fetchIssueDetail(project.id, issueId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetail(res);
        setSelectedEventId((cur) => (cur && res.events.some((ev) => ev.id === cur) ? cur : res.events[0]?.id ?? null));
        if (!noteDirtyRef.current) setNote(res.issue.note);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "エラー詳細を取得できませんでした。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, issueId, attempt]);

  const savingStatus = busyAction === "resolved" || busyAction === "open" || busyAction === "ignored";

  async function changeStatus(nextStatus: IssueStatus) {
    if (!issueId || !detail || savingStatus) return;
    const previous = detail;
    const optimistic: IssueDetail = {
      ...detail,
      issue: { ...detail.issue, status: nextStatus },
    };
    setBusyAction(nextStatus);
    setDetail(optimistic);
    try {
      const updated = await patchIssue(project.id, issueId, { status: nextStatus });
      const nextDetail: IssueDetail = { ...optimistic, issue: updated };
      setDetail(nextDetail);
      writeIssueDetailCache(project.id, issueId, nextDetail);
      showToast(`「${ISSUE_STATUS_LABELS[nextStatus]}」に変更しました`);
      onStatusChanged?.(issueId, nextStatus);
    } catch (err) {
      setDetail(previous);
      showToast(err instanceof Error ? err.message : "ステータスを変更できませんでした", "danger");
    } finally {
      setBusyAction(null);
    }
  }

  async function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!issueId || !detail) return;
    const previous = detail;
    const optimistic: IssueDetail = {
      ...detail,
      issue: { ...detail.issue, note },
    };
    setBusyAction("note");
    setDetail(optimistic);
    try {
      const updated = await patchIssue(project.id, issueId, { note });
      const nextDetail: IssueDetail = { ...optimistic, issue: updated };
      noteDirtyRef.current = false;
      setDetail(nextDetail);
      writeIssueDetailCache(project.id, issueId, nextDetail);
      showToast("メモを保存しました");
    } catch (err) {
      setDetail(previous);
      showToast(err instanceof Error ? err.message : "メモを保存できませんでした", "danger");
    } finally {
      setBusyAction(null);
    }
  }

  async function confirmDelete() {
    if (!issueId) return;
    setBusyAction("delete");
    try {
      await removeIssue(project.id, issueId);
      setDeleteOpen(false);
      showToast("エラーを削除しました");
      if (embedded && onDeleted) {
        setBusyAction(null);
        onDeleted(issueId);
      } else {
        navigate(`/app/clip/projects/${project.id}/issues`, { replace: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "削除できませんでした", "danger");
      setBusyAction(null);
    }
  }

  async function copyAiMarkdown() {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.aiContext.markdown);
      showToast("AI 相談用の診断データをコピーしました");
    } catch {
      showToast("コピーできませんでした", "danger");
    }
  }

  async function toggleAttachmentPreview(eventId: string, att: EventAttachmentMeta) {
    const key = `${eventId}:${att.filename}`;
    const currentlyOpen = Boolean(openPreviews[key]);
    if (currentlyOpen) {
      setOpenPreviews((prev) => ({ ...prev, [key]: false }));
      return;
    }
    setOpenPreviews((prev) => ({ ...prev, [key]: true }));
    if (previewData[key] || previewLoading[key]) return;
    setPreviewLoading((prev) => ({ ...prev, [key]: true }));
    setPreviewErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const result = await fetchAttachmentPreview(project.id, eventId, att.filename);
      setPreviewData((prev) => ({ ...prev, [key]: result }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "添付ログを読み込めませんでした。";
      setPreviewErrors((prev) => ({ ...prev, [key]: msg }));
    } finally {
      setPreviewLoading((prev) => ({ ...prev, [key]: false }));
    }
  }

  async function runResymbolicate() {
    if (!issueId || busyAction) return;
    setBusyAction("resymbolicate");
    try {
      const result = await resymbolicateIssueApi(project.id, issueId);
      const refreshed = await fetchIssueDetail(project.id, issueId);
      setDetail(refreshed);
      setSelectedEventId((cur) => (cur && refreshed.events.some((ev) => ev.id === cur) ? cur : refreshed.events[0]?.id ?? null));
      writeIssueDetailCache(project.id, issueId, refreshed);
      if (result.symbolicationStatus === "symbolized") {
        showToast("再シンボル化が完了し、関数名と行番号を復元しました");
      } else if (result.symbolicationStatus === "missing_symbols") {
        showToast("一部のデバッグシンボルが未登録のため解決できませんでした", "danger");
      } else {
        showToast("再シンボル化を実行しました");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "再シンボル化に失敗しました", "danger");
    } finally {
      setBusyAction(null);
    }
  }

  const topNav = embedded ? (
    <div className="clip-inspector-top">
      {issueId && (
        <Link className="more-link" to={`/app/clip/projects/${project.id}/issues/${issueId}`}>
          詳細ページを開く
          <ArrowSquareOut size={14} aria-hidden="true" />
        </Link>
      )}
      {onClose && (
        <Button variant="ghost" size="sm" aria-label="詳細ペインを閉じる" onClick={onClose}>
          <X size={15} aria-hidden="true" />
          閉じる
        </Button>
      )}
    </div>
  ) : (
    <div className="clip-backbar">
      <Link className="page-back" to={`/app/clip/projects/${project.id}/issues`}>
        <ArrowLeft size={16} aria-hidden="true" />
        エラー一覧
      </Link>
    </div>
  );

  if (loading && !detail) {
    return (
      <>
        {topNav}
        <div className="skel-stack" role="status" aria-busy="true">
          <span className="vh">エラー詳細を読み込んでいます</span>
          <Skeleton variant="heading" width="55%" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      </>
    );
  }

  if (error || !detail) {
    return (
      <>
        {topNav}
        <PageFetchError message={error ?? "エラーが見つかりません。"} onRetry={() => setAttempt((n) => n + 1)} />
      </>
    );
  }

  const { events, platforms } = detail;
  const issue = listStatus && !savingStatus ? { ...detail.issue, status: listStatus } : detail.issue;
  const versions = detail.facets?.version?.length ? detail.facets.version : detail.versions;
  const osBreakdown = detail.facets?.os?.length
    ? detail.facets.os
    : (detail.osBreakdown?.length ? detail.osBreakdown : platforms);
  const gpuBreakdown = detail.facets?.gpu?.length ? detail.facets.gpu : (detail.gpuBreakdown ?? []);
  const hourlyTrend = detail.hourlyTrend ?? [];
  const totalSampledDropped = detail.totalSampledDropped ?? 0;
  const total24hOccurrences = hourlyTrend.reduce((sum, pt) => sum + pt.occurrences, 0);
  const peak24hOccurrences = hourlyTrend.reduce((max, pt) => Math.max(max, pt.occurrences), 0);
  const activeEvent: ErrorEventRecord | null =
    events.find((entry) => entry.id === selectedEventId) ?? events[0] ?? null;
  const contextEntries = Object.entries(activeEvent?.context ?? issue.sampleContext);
  const highlightEntries = contextEntries.filter(([key, value]) => PRIMARY_LOCATION_KEYS.has(key) && value !== null && value !== "");
  const otherContextEntries = contextEntries.filter(([key]) => !PRIMARY_LOCATION_KEYS.has(key));
  const versionMax = Math.max(1, ...versions.map((v) => v.count));
  const osMax = Math.max(1, ...osBreakdown.map((p) => p.count));
  const gpuMax = Math.max(1, ...gpuBreakdown.map((g) => g.count));
  const fullEvent = activeEvent?.fullEvent ?? null;
  const activeTags = Object.entries(activeEvent?.tags ?? fullEvent?.tags ?? {});
  const customContexts = Object.entries(activeEvent?.customContexts ?? {});
  const rawThreads = fullEvent?.threads ?? [];
  const sortedThreads = [...rawThreads].sort((a, b) => Number(Boolean(b.crashed)) - Number(Boolean(a.crashed)));
  const hasCrashedThread = sortedThreads.some((t) => t.crashed);
  const visibleThreads = hasCrashedThread && sortedThreads.length > 1 && !showAllThreads
    ? sortedThreads.filter((t) => t.crashed)
    : sortedThreads;
  const loadedModules = fullEvent?.modules ?? [];
  const cpuArch = fullEvent?.systemInfo?.cpuArch ?? "";

  return (
    <>
      {topNav}

      <div className="clip-head">
        {embedded ? (
          <h2 className="clip-inspector-title">{issue.plainTitle || issue.title}</h2>
        ) : (
          <h1>{issue.plainTitle || issue.title}</h1>
        )}
        <div className="clip-head__actions">
          {savingStatus && <SavingIndicator />}
          <Button
            variant="secondary"
            size="sm"
            aria-label="診断情報を AI コピー"
            title="AI チャットに貼れる形式で診断情報をコピー"
            onClick={() => void copyAiMarkdown()}
          >
            <Copy size={15} aria-hidden="true" />
            AI コピー
          </Button>
          {canManage && issue.status !== "resolved" && (
            <Button
              variant="primary"
              size="sm"
              disabled={savingStatus || bulkSaving}
              busy={busyAction === "resolved"}
              onClick={() => void changeStatus("resolved")}
            >
              <CheckCircle size={15} aria-hidden="true" />
              解決済みにする
            </Button>
          )}
          {canManage && issue.status !== "open" && (
            <Button
              variant="primary"
              size="sm"
              disabled={savingStatus || bulkSaving}
              busy={busyAction === "open"}
              onClick={() => void changeStatus("open")}
            >
              <ArrowCounterClockwise size={15} aria-hidden="true" />
              未解決に戻す
            </Button>
          )}
          {canManage && issue.status !== "ignored" && (
            <Button
              variant="secondary"
              size="sm"
              disabled={savingStatus || bulkSaving}
              busy={busyAction === "ignored"}
              onClick={() => void changeStatus("ignored")}
            >
              <EyeSlash size={15} aria-hidden="true" />
              無視
            </Button>
          )}
        </div>
        <div className="clip-head__meta">
          <span className="clip-state">
            <StatusDot state={issueDotState(issue.status)} size="sm" />
            {ISSUE_STATUS_LABELS[issue.status]}
          </span>
          {issue.status === "open" && issue.regressedAt !== null && <Tag tone="danger">再発</Tag>}
          <Tag>{ENGINE_LABELS[issue.engine]}</Tag>
          <Tag tone="outline">{CRASH_CATEGORY_LABELS[issue.crashCategory]}</Tag>
          {issue.environment && <Tag tone="outline">{issue.environment}</Tag>}
          {issue.symbolicationStatus !== "not_needed" && (
            <Tag tone="outline">{SYMBOLICATION_STATUS_LABELS[issue.symbolicationStatus]}</Tag>
          )}
          {issue.aiSummarySource === "ai" && <Tag>AI 要約</Tag>}
          {issue.culprit && <code>{issue.culprit}</code>}
          {developerMode && issue.title && issue.title !== issue.plainTitle && (
            <code>{issue.title}</code>
          )}
        </div>
      </div>

      <section className="clip-section clip-plain-summary-section" aria-labelledby={`clip-plain-summary-${issue.id}`}>
        <div className="clip-section__head">
          <h2 id={`clip-plain-summary-${issue.id}`}>プレイヤーへの影響と確認ポイント</h2>
          {issue.aiSummarySource === "ai" && <Tag>AI 要約</Tag>}
        </div>
        <div className="clip-card clip-plain-summary">
          <p>{issue.plainSummary}</p>
        </div>
      </section>

      {issue.symbolicationStatus !== "not_needed" && (
        <div className="clip-sym-banner" data-symbolication-status={issue.symbolicationStatus}>
          <Notice
            tone={
              issue.symbolicationStatus === "symbolized"
                ? "success"
                : issue.symbolicationStatus === "missing_symbols"
                  ? "warning"
                  : issue.symbolicationStatus === "failed"
                    ? "danger"
                    : "info"
            }
          >
            <div className="clip-sym-banner__body">
              <div className="clip-sym-banner__text">
                <strong>{SYMBOLICATION_STATUS_LABELS[issue.symbolicationStatus]}</strong>
                {issue.symbolicationStatus === "symbolized" && (
                  <span>：デバッグシンボルから関数名と行番号を復元しました。</span>
                )}
                {issue.symbolicationStatus === "missing_symbols" && (
                  <span>
                    ：一部のバイナリ用デバッグシンボルが未登録です。
                    <Link to={`/app/clip/projects/${project.id}/setup`}>セットアップ画面</Link>
                    から PDB / dSYM / Breakpad / IL2CPP マップをアップロードして再シンボル化してください。
                  </span>
                )}
                {issue.symbolicationStatus === "pending" && (
                  <span>：ネイティブクラッシュまたはソースマップのシンボル解決が待機中です。</span>
                )}
                {issue.symbolicationStatus === "failed" && (
                  <span>：シンボル解決中にエラーが発生しました。時間をおいて再試行してください。</span>
                )}
                {issue.missingDebugIds.length > 0 && (
                  <div className="clip-sym-missing-ids">
                    <span>未登録の Debug ID:</span>
                    {issue.missingDebugIds.map((id) => (
                      <code key={id}>{id}</code>
                    ))}
                  </div>
                )}
              </div>
              {canManage && (issue.symbolicationStatus !== "symbolized" || developerMode) && (
                <Button
                  variant="secondary"
                  size="sm"
                  busy={busyAction === "resymbolicate"}
                  disabled={busyAction !== null}
                  onClick={() => void runResymbolicate()}
                >
                  <ArrowsClockwise size={15} aria-hidden="true" />
                  再シンボル化
                </Button>
              )}
            </div>
          </Notice>
        </div>
      )}

      <dl className="clip-metrics">
        <div>
          <dt>発生回数</dt>
          <dd>{issue.occurrenceCount.toLocaleString("ja-JP")}</dd>
        </div>
        <div>
          <dt>影響端末</dt>
          <dd>{issue.affectedUsersCount.toLocaleString("ja-JP")}</dd>
        </div>
        <div>
          <dt>最新バージョン</dt>
          <dd>{formatReleaseVersion(issue.latestVersion) || "—"}</dd>
        </div>
        <div>
          <dt>初回発生</dt>
          <dd>{formatRelativeTime(issue.firstSeenAt)}</dd>
        </div>
        <div>
          <dt>最終発生</dt>
          <dd>{formatRelativeTime(issue.lastSeenAt)}</dd>
        </div>
      </dl>

      {hourlyTrend.length > 0 && (
        <section className="clip-section clip-trend-section" aria-labelledby={`clip-trend-${issue.id}`}>
          <div className="clip-section__head">
            <h2 id={`clip-trend-${issue.id}`}>直近 24 時間の発生推移</h2>
            {totalSampledDropped > 0 && (
              <Tag tone="outline">
                スパイク保護: {totalSampledDropped.toLocaleString("ja-JP")} 件をサンプリング集約
              </Tag>
            )}
          </div>
          <div className="clip-card clip-trend-card">
            <Sparkline
              points={hourlyTrend}
              className="clip-sparkline--wide"
              label={`直近24時間の発生推移（合計 ${total24hOccurrences.toLocaleString("ja-JP")} 件、ピーク ${peak24hOccurrences.toLocaleString("ja-JP")} 件/時）`}
            />
            <div className="clip-trend-card__meta">
              <span className="clip-num">24時間合計: {total24hOccurrences.toLocaleString("ja-JP")} 件</span>
              <span className="clip-muted clip-num">ピーク: {peak24hOccurrences.toLocaleString("ja-JP")} 件/時</span>
              {totalSampledDropped > 0 && (
                <span className="clip-muted">
                  スパイク保護: {totalSampledDropped.toLocaleString("ja-JP")} 件をサンプリング集約
                </span>
              )}
            </div>
          </div>
        </section>
      )}

      {events.length > 1 && (
        <section className="clip-section">
          <div className="clip-section__head">
            <h2>発生イベント（最新 {events.length} 件）</h2>
          </div>
          <div className="clip-event-strip" role="group" aria-label="イベント履歴">
            {events.map((ev) => (
              <button
                key={ev.id}
                type="button"
                className="clip-event-chip"
                aria-pressed={activeEvent?.id === ev.id}
                onClick={() => setSelectedEventId(ev.id)}
              >
                <span className="clip-num">{formatDateTime(ev.occurredAt)}</span>
                <span className="clip-muted">
                  {[ev.gameVersion ? formatReleaseVersion(ev.gameVersion) : "", ev.platform, ev.occurrences > 1 ? `${ev.occurrences}回` : ""]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className={embedded ? "clip-split clip-split--embedded" : "clip-split clip-split--original"}>
        <div className="clip-section">
          <h2>発生した場所</h2>
          <div className="clip-card clip-location-card">
            {highlightEntries.length > 0 && (
              <dl className="clip-location-highlights">
                {highlightEntries.map(([key, value]) => (
                  <div key={key} className="clip-location-highlight">
                    <dt>{CONTEXT_LABELS[key] ?? key}</dt>
                    <dd className="clip-num">{String(value)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <dl className="clip-kv">
              {issue.culprit && (
                <div>
                  <dt>発生箇所</dt>
                  <dd><code>{issue.culprit}</code></dd>
                </div>
              )}
              {otherContextEntries.map(([key, value]) => (
                <div key={key}>
                  <dt>{CONTEXT_LABELS[key] ?? key}</dt>
                  <dd className="clip-num">{value === null ? "—" : String(value)}</dd>
                </div>
              ))}
              {activeEvent?.engineVersion && (
                <div>
                  <dt>エンジン版</dt>
                  <dd className="clip-num">{activeEvent.engineVersion}</dd>
                </div>
              )}
              {(activeEvent?.osName || activeEvent?.platform) && (
                <div>
                  <dt>OS</dt>
                  <dd>
                    {activeEvent.osName
                      ? `${activeEvent.osName}${activeEvent.osVersion ? ` ${activeEvent.osVersion}` : ""}`
                      : activeEvent.platform}
                    {cpuArch ? ` (${cpuArch})` : ""}
                  </dd>
                </div>
              )}
              {activeEvent?.gpuName && (
                <div>
                  <dt>GPU</dt>
                  <dd>{activeEvent.gpuName}</dd>
                </div>
              )}
              {activeEvent?.environment && (
                <div>
                  <dt>環境</dt>
                  <dd>{activeEvent.environment}</dd>
                </div>
              )}
              {activeEvent?.gameVersion && (
                <div>
                  <dt>リリース</dt>
                  <dd className="clip-num">{formatReleaseVersion(activeEvent.gameVersion)}</dd>
                </div>
              )}
              {activeEvent && (
                <div>
                  <dt>発生日時</dt>
                  <dd className="clip-num">{formatDateTime(activeEvent.occurredAt)}</dd>
                </div>
              )}
              {highlightEntries.length === 0 && !issue.culprit && otherContextEntries.length === 0 && (
                <div>
                  <dt>状態</dt>
                  <dd className="clip-muted">記録された発生場所の情報はありません</dd>
                </div>
              )}
            </dl>
          </div>

          <h2>直前の操作履歴</h2>
          {activeEvent && activeEvent.breadcrumbs.length > 0 ? (
            <ul className="clip-breadcrumbs">
              {activeEvent.breadcrumbs.map((crumb, idx) => (
                <li key={`${crumb.t}-${idx}`}>
                  <span className="clip-num clip-muted">{formatTime(crumb.t)}</span>
                  <Tag>{crumb.category}</Tag>
                  <span className="clip-breadcrumbs__msg">{crumb.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="clip-card">
              <p className="clip-muted">記録された操作履歴はありません。</p>
            </div>
          )}

          {activeTags.length > 0 && (
            <>
              <h2>タグ</h2>
              <div className="clip-card">
                <ul className="clip-tag-list">
                  {activeTags.map(([tagKey, tagValue]) => (
                    <li key={tagKey} title={`${tagKey}: ${tagValue}`}>
                      <Link
                        className="clip-tag-link"
                        to={`/app/clip/projects/${project.id}/issues?tag=${encodeURIComponent(`${tagKey}:${tagValue}`)}`}
                      >
                        <Tag tone="outline">
                          <span>{tagKey}</span>
                          <span aria-hidden="true">: </span>
                          <code className="clip-num">{tagValue}</code>
                        </Tag>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}

          {customContexts.length > 0 && (
            <>
              <h2>カスタムコンテキスト</h2>
              <div className="clip-card clip-custom-ctx-list">
                {customContexts.map(([ctxName, ctxValue]) => {
                  const isRecord = Boolean(ctxValue && typeof ctxValue === "object" && !Array.isArray(ctxValue));
                  return (
                    <div key={ctxName} className="clip-custom-ctx-group">
                      <h3><code>{ctxName}</code></h3>
                      {isRecord ? (
                        <dl className="clip-kv">
                          {Object.entries(ctxValue as Record<string, unknown>).map(([k, v]) => (
                            <div key={k}>
                              <dt><code>{k}</code></dt>
                              <dd className="clip-num">
                                {v === null || v === undefined
                                  ? "—"
                                  : typeof v === "object"
                                    ? JSON.stringify(v)
                                    : String(v)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="clip-num">
                          {ctxValue === null || ctxValue === undefined
                            ? "—"
                            : typeof ctxValue === "object"
                              ? JSON.stringify(ctxValue)
                              : String(ctxValue)}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <details className="clip-tech-details" open={developerMode || undefined}>
            <summary>技術詳細（スタックトレース・エラーコード）</summary>
            <div className="clip-tech-body">
              <dl className="clip-kv">
                <div>
                  <dt>エラー種別</dt>
                  <dd><code>{issue.errorName}</code></dd>
                </div>
                <div>
                  <dt>技術メッセージ</dt>
                  <dd><code>{issue.message}</code></dd>
                </div>
              </dl>

              <div className="clip-section">
                <h3>スタックトレース</h3>
                {activeEvent?.stack ? (
                  <CodeBlock label="スタックトレース" text={activeEvent.stack} />
                ) : (
                  <p className="clip-muted">スタックトレースはありません。</p>
                )}
              </div>

              {activeEvent && activeEvent.frames.length > 0 && (
                <details>
                  <summary>解析済みフレーム（{activeEvent.frames.length}）</summary>
                  <ul className="clip-frame-list">
                    {activeEvent.frames.map((frame, index) => (
                      <li key={`${frame.file}-${frame.line}-${index}`} className={frame.inApp ? "is-in-app" : undefined}>
                        <code>{frame.fn || "<anonymous>"}</code>
                        <span className="clip-muted">
                          {frame.file}
                          {frame.line !== null ? `:${frame.line}${frame.col !== null ? `:${frame.col}` : ""}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {sortedThreads.length > 0 && (
                <details open={hasCrashedThread || undefined}>
                  <summary>スレッド一覧（{sortedThreads.length}）</summary>
                  {hasCrashedThread && sortedThreads.length > 1 && (
                    <div className="clip-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-pressed={showAllThreads}
                        onClick={() => setShowAllThreads((prev) => !prev)}
                      >
                        すべてのスレッドを表示（全 {sortedThreads.length} 件）
                      </Button>
                    </div>
                  )}
                  <ul className="clip-threads-list">
                    {visibleThreads.map((thread, idx) => {
                      const registerEntries = thread.registers ? Object.entries(thread.registers) : [];
                      return (
                        <li
                          key={`${thread.id ?? idx}`}
                          className={thread.crashed ? "clip-thread-card--crashed" : undefined}
                        >
                          <div className="clip-threads-list__head">
                            <code>{thread.name || `Thread #${thread.id ?? idx + 1}`}</code>
                            {thread.crashed && <Tag tone="danger">クラッシュスレッド</Tag>}
                            {thread.current && !thread.crashed && <Tag tone="outline">Current</Tag>}
                          </div>
                          {thread.frames.length > 0 && (
                            <ul className="clip-frame-list">
                              {thread.frames.slice(0, 12).map((frame, fIdx) => (
                                <li key={`${frame.file}-${frame.line}-${fIdx}`} className={frame.inApp ? "is-in-app" : undefined}>
                                  <code>{frame.fn || "<anonymous>"}</code>
                                  <span className="clip-muted">
                                    {frame.file}
                                    {frame.line !== null ? `:${frame.line}${frame.col !== null ? `:${frame.col}` : ""}` : ""}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {registerEntries.length > 0 && (
                            <details className="clip-registers-details">
                              <summary>CPU レジスタ（{registerEntries.length}）</summary>
                              <dl className="clip-registers">
                                {registerEntries.map(([regName, regVal]) => (
                                  <div key={regName}>
                                    <dt><code>{regName}</code></dt>
                                    <dd><code className="clip-num">{regVal}</code></dd>
                                  </div>
                                ))}
                              </dl>
                            </details>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}

              {loadedModules.length > 0 && (
                <details className="clip-modules-details">
                  <summary>ロード済みモジュール（{loadedModules.length}）</summary>
                  <div className="clip-docs-table-wrap" tabIndex={0} role="region" aria-label="ロード済みモジュール一覧">
                    <table className="clip-docs-table">
                      <thead>
                        <tr>
                          <th scope="col">モジュール</th>
                          <th scope="col">Debug ID</th>
                          <th scope="col">アーキテクチャ</th>
                          <th scope="col">シンボル状態</th>
                        </tr>
                      </thead>
                      <tbody>
                        {loadedModules.map((mod, idx) => {
                          const modLabel = mod.codeFile || mod.debugFile || mod.debugId || `Module #${idx + 1}`;
                          return (
                            <tr key={`${mod.debugId ?? modLabel}-${idx}`}>
                              <td><code>{modLabel}</code></td>
                              <td><code className="clip-num">{mod.debugId || "—"}</code></td>
                              <td className="clip-num">{mod.arch || "—"}</td>
                              <td>
                                {mod.debugStatus === "found" ? (
                                  <Tag>解決済</Tag>
                                ) : mod.debugStatus === "missing" ? (
                                  <Tag tone="warning">未登録</Tag>
                                ) : (
                                  <Tag tone="outline">{mod.debugStatus || "—"}</Tag>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}

              {activeEvent && activeEvent.attachments.length > 0 && (
                <div className="clip-section">
                  <h3>添付ファイル（{activeEvent.attachments.length}）</h3>
                  <ul className="clip-attachments-list">
                    {activeEvent.attachments.map((att) => {
                      const canPreview = isPreviewableAttachment(att);
                      const previewKey = `${activeEvent.id}:${att.filename}`;
                      const isPreviewOpen = Boolean(openPreviews[previewKey]);
                      const preview = previewData[previewKey];
                      const isLoadingPreview = Boolean(previewLoading[previewKey]);
                      const previewErr = previewErrors[previewKey];
                      return (
                        <li key={att.r2Key} className="clip-attachment-item">
                          <div className="clip-attachment-item__row">
                            <span className="clip-attachments-list__name">
                              <Paperclip size={14} aria-hidden="true" />
                              <code>{att.filename}</code>
                            </span>
                            <span className="clip-muted clip-num">
                              {att.sizeBytes >= 1024 ? `${(att.sizeBytes / 1024).toFixed(1)} KiB` : `${att.sizeBytes} B`}
                            </span>
                            <div className="clip-attachment-item__actions">
                              {canPreview && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`${att.filename} をプレビュー`}
                                  aria-expanded={isPreviewOpen}
                                  busy={isLoadingPreview}
                                  onClick={() => void toggleAttachmentPreview(activeEvent.id, att)}
                                >
                                  <Eye size={14} aria-hidden="true" />
                                  プレビュー
                                </Button>
                              )}
                              <a
                                className="clip-attachments-list__dl"
                                href={eventAttachmentDownloadUrl(project.id, activeEvent.id, att.filename)}
                                download={att.filename}
                                aria-label={`${att.filename} をダウンロード`}
                              >
                                <DownloadSimple size={14} aria-hidden="true" />
                                ダウンロード
                              </a>
                            </div>
                          </div>
                          {isPreviewOpen && (
                            <div className="clip-attachment-preview">
                              {isLoadingPreview && <SavingIndicator label="読み込み中" />}
                              {previewErr && <Notice tone="danger" announce>{previewErr}</Notice>}
                              {preview && (
                                <>
                                  {preview.truncated && (
                                    <p className="clip-muted">
                                      先頭 64 KiB のみ表示しています（全 {(preview.size / 1024).toFixed(1)} KiB）。全文はダウンロードして確認してください。
                                    </p>
                                  )}
                                  <pre
                                    className="clip-attachment-preview__code"
                                    tabIndex={0}
                                    role="region"
                                    aria-label={`${att.filename} のテキストプレビュー`}
                                  >
                                    {preview.content || "（空のファイル）"}
                                  </pre>
                                </>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {activeEvent?.userAgent && (
                <dl className="clip-kv">
                  <div>
                    <dt>User-Agent</dt>
                    <dd className="clip-muted">{activeEvent.userAgent}</dd>
                  </div>
                </dl>
              )}
            </div>
          </details>
        </div>

        <div className="clip-section">
          <h2>メモ</h2>
          <form className={`clip-card${busyAction === "note" ? " is-optimistic" : ""}`} onSubmit={(e) => void saveNote(e)}>
            <textarea
              aria-label="調査メモ"
              placeholder="原因や修正方針を記録"
              value={note}
              disabled={!canManage}
              onChange={(e) => {
                noteDirtyRef.current = true;
                setNote(e.target.value);
              }}
            />
            {canManage && (
              <div className="clip-actions">
                <Button variant="secondary" size="sm" type="submit" busy={busyAction === "note"}>
                  メモを保存
                </Button>
                {busyAction === "note" && <SavingIndicator />}
              </div>
            )}
          </form>

          {(versions.length > 0 || osBreakdown.length > 0 || gpuBreakdown.length > 0) && (
            <>
              <h2>発生環境の内訳（OS・GPU・バージョン分布）</h2>
              <div className="clip-card clip-breakdown">
                {osBreakdown.length > 0 && (
                  <div className="clip-breakdown__group">
                    <h3>OS</h3>
                    <ul className="clip-breakdown__rows">
                      {osBreakdown.map((row) => (
                        <li key={row.value} style={{ ["--share" as string]: `${Math.round((row.count / osMax) * 100)}%` }}>
                          <Link
                            className="clip-breakdown__value clip-breakdown__link"
                            to={`/app/clip/projects/${project.id}/issues?os=${encodeURIComponent(row.value)}`}
                          >
                            {row.value}
                          </Link>
                          <span className="clip-breakdown__count clip-num">{row.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {gpuBreakdown.length > 0 && (
                  <div className="clip-breakdown__group">
                    <h3>GPU</h3>
                    <ul className="clip-breakdown__rows">
                      {gpuBreakdown.map((row) => (
                        <li key={row.value} style={{ ["--share" as string]: `${Math.round((row.count / gpuMax) * 100)}%` }}>
                          <Link
                            className="clip-breakdown__value clip-breakdown__link"
                            to={`/app/clip/projects/${project.id}/issues?gpu=${encodeURIComponent(row.value)}`}
                          >
                            {row.value}
                          </Link>
                          <span className="clip-breakdown__count clip-num">{row.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {versions.length > 0 && (
                  <div className="clip-breakdown__group">
                    <h3>バージョン</h3>
                    <ul className="clip-breakdown__rows">
                      {versions.map((row) => (
                        <li key={row.value} style={{ ["--share" as string]: `${Math.round((row.count / versionMax) * 100)}%` }}>
                          <Link
                            className="clip-breakdown__value clip-breakdown__link clip-num"
                            to={`/app/clip/projects/${project.id}/issues?ver=${encodeURIComponent(row.value)}`}
                          >
                            {formatReleaseVersion(row.value) || row.value}
                          </Link>
                          <span className="clip-breakdown__count clip-num">{row.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {canManage && (
        <>
          <div className="clip-rule" />
          <div className="clip-danger">
            <Button variant="danger" size="sm" aria-label="このエラーを削除" title="このエラーを削除" onClick={() => setDeleteOpen(true)}>
              <Trash size={15} aria-hidden="true" />
              削除
            </Button>
          </div>
          <Modal open={deleteOpen} title="エラーを削除" onClose={() => setDeleteOpen(false)}>
            <div className="clip-modal-stack form-stack">
              <Notice tone="danger">このエラーと紐づくイベント履歴を完全に削除します。</Notice>
              <div className="clip-modal-actions form-actions">
                <Button variant="secondary" onClick={() => setDeleteOpen(false)}>キャンセル</Button>
                <Button variant="danger-solid" busy={busyAction === "delete"} onClick={() => void confirmDelete()}>
                  削除する
                </Button>
              </div>
            </div>
          </Modal>
        </>
      )}
    </>
  );
}
