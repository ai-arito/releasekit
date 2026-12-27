import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Checkbox } from '@service-arito/ui';
import { ActionLink } from '../../components/ui';
import { Tag, Surface, Input, Textarea } from '@service-arito/ui';
import { ArrowsClockwise, ArrowUUpLeft, BookOpen, CaretRight, Copy, DownloadSimple, Key, PencilSimple, PlugsConnected, Plus, Prohibit, Sparkle, Trash, UserCircle } from "@phosphor-icons/react";
import { Avatar, PermissionNotice, Segments } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { Button, ConfirmModal, EmptyState, Field, FormModal, LoadErrorNotice, Modal, Notice, PageHeader, SkeletonCards } from "../../components/ui";
import { useListPage } from "../../components/list-page";
import { useAccount } from "../../context/account-context";
import { useAccountNavigation } from "../../context/navigation-context";
import { useToast } from "../../context/toast-context";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { useDialogAction } from "./use-dialog-action";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import { formatDate, relativeTime, roleLabel } from "../../lib/format";
import { integrationDocsSection } from "../../lib/codex-mcp";
import { expandPermissionSelection, integrationPermissionSections, integrationPermissionLabel } from "../../lib/permissions";
import type {
  CircleApiMcpUsage,
  CircleIntegration,
  CircleIntegrationGuide,
  CircleIntegrationMode,
  Work,
} from "../../lib/types";

type EditingTarget = CircleIntegration | "new" | null;
type IssuedCredential = { integrationId: string; integrationName: string; clientId: string; clientSecret: string; rotated: boolean };
type GuideView = "reference" | "ai" | null;
type LegalUrlField = "privacyPolicyUrl" | "termsOfServiceUrl";
type LegalUrlErrors = Partial<Record<LegalUrlField, string>>;
type IntegrationPresetId = "read_only" | "creator" | "custom";

const ALL_INTEGRATION_PERMISSIONS = integrationPermissionSections.flatMap((section) =>
  section.items.map(([key]) => key),
);
const INTEGRATION_PERMISSION_SET = new Set<string>(ALL_INTEGRATION_PERMISSIONS);
const READ_ONLY_PERMISSIONS: readonly string[] = expandPermissionSelection([
  "circle.view",
  "work.view",
  "link.view",
  "banner.view",
  "logset.view",
  "clip.view",
]).filter((permission) => INTEGRATION_PERMISSION_SET.has(permission));
const CREATOR_PERMISSIONS: readonly string[] = expandPermissionSelection([
  "circle.view",
  "work.view",
  "work.create",
  "work.update",
  "link.view",
  "link.create",
  "link.update",
  "banner.view",
  "banner.create",
  "banner.update",
  "logset.view",
  "logset.create",
  "logset.update",
  "clip.view",
  "clip.manage",
]).filter((permission) => INTEGRATION_PERMISSION_SET.has(permission));

function samePermissionSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

function detectIntegrationPreset(selected: readonly string[]): IntegrationPresetId {
  if (samePermissionSet(selected, READ_ONLY_PERMISSIONS)) return "read_only";
  if (samePermissionSet(selected, CREATOR_PERMISSIONS)) return "creator";
  return "custom";
}

const PRESET_OPTIONS = [
  { id: "read_only", label: "読み取り専用" },
  { id: "creator", label: "制作・更新向け" },
  { id: "custom", label: "カスタム" },
] as const;

const PRESET_DESCRIPTIONS: Record<IntegrationPresetId, string> = {
  read_only: "サークル・作品・各サービスの参照のみ許可します。情報取得やダッシュボード連携向けです。",
  creator: "リンク・バナー・更新履歴・クリップの作成と更新を許可します（削除やメンバー管理は含みません）。",
  custom: "必要な権限だけをグループごとに選べます。",
};

function download(blob: Blob, filename: string, parent: HTMLElement) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  parent.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function curlExample(guide: CircleIntegrationGuide): string {
  const circleId = guide.request.body.input.circleId;
  const tokenRequest = guide.mode === "service_account"
    ? [
      `ACCOUNT_ARITO_ACCESS_TOKEN="$(curl -sS '${guide.endpoints.token}' \\`,
      "  --data-urlencode 'grant_type=client_credentials' \\",
      '  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \\',
      '  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET" | jq -er \'.access_token\')" \\',
      "  || echo 'アクセストークンを取得できませんでした。クライアント ID とシークレットキー、連携が有効かどうかを確かめてください。' >&2",
    ]
    : [
      "# 認可URLから戻ってきた code と、作成しておいた code_verifier を使います。",
      `ACCOUNT_ARITO_ACCESS_TOKEN="$(curl -sS '${guide.endpoints.token}' \\`,
      "  --data-urlencode 'grant_type=authorization_code' \\",
      '  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \\',
      '  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET" \\',
      '  --data-urlencode "code=$ACCOUNT_ARITO_AUTHORIZATION_CODE" \\',
      '  --data-urlencode "redirect_uri=$ACCOUNT_ARITO_REDIRECT_URI" \\',
      '  --data-urlencode "code_verifier=$ACCOUNT_ARITO_CODE_VERIFIER" | jq -er \'.access_token\')" \\',
      "  || echo 'アクセストークンを取得できませんでした。認可コード（5分・1回かぎり）と code_verifier を確かめてください。' >&2",
    ];
  const call = (comment: string, name: string) => [
    "",
    `# ${comment}`,
    `curl -sS '${guide.endpoints.call}' \\`,
    '  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \\',
    "  --header 'Content-Type: application/json' \\",
    `  --data '${JSON.stringify({ name, input: { circleId } })}'; echo`,
  ];
  return [
    "# クライアント ID とシークレットキーを環境変数に入れておきます（シークレットキーは .env やシークレット管理から読み込み、コマンドに直接書かないでください）。",
    `export ACCOUNT_ARITO_CLIENT_ID='${guide.clientId}'`,
    "# export ACCOUNT_ARITO_CLIENT_SECRET=...",
    ': "${ACCOUNT_ARITO_CLIENT_SECRET:?ACCOUNT_ARITO_CLIENT_SECRET にシークレットキーを入れてください}"',
    "",
    "# 1. アクセストークンを取得します（1時間有効。jq を使います。取得できないとエラーを表示します）。",
    ...tokenRequest,
    "",
    "# 2. 呼び出せる操作と入力の形を確かめます（認証は不要です）。",
    `curl -sS '${guide.endpoints.tools}'; echo`,
    ...call("3. 操作を呼び出します（例：このサークルの作品一覧）。", "list_circle_works"),
    ...(guide.permissions.includes("banner.view") ? call("バナーの一覧", "banner_list_banners") : []),
    ...(guide.permissions.includes("logset.view") ? call("更新履歴の出力と公開 JSON の URL", "logset_list_changelog_outputs") : []),
  ].join("\n");
}

function legalUrlErrors(error: unknown): LegalUrlErrors {
  if (!(error instanceof ApiClientError)) return {};
  const fields = error.details?.fields;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return {};
  const result: LegalUrlErrors = {};
  for (const field of ["privacyPolicyUrl", "termsOfServiceUrl"] as const) {
    const messages = (fields as Record<string, unknown>)[field];
    if (Array.isArray(messages) && typeof messages[0] === "string") result[field] = messages[0];
  }
  return result;
}

function LimitedWorkNames({ circleId, ids }: { circleId: string; ids: string[] }) {
  const { snapshot } = useAccount();
  const [names, setNames] = useState<Map<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams();
    for (const id of ids) query.append("id", id);
    setNames(null);
    setError(null);
    void api<Pick<Work, "id" | "name">[]>(`/circles/${circleId}/work-names?${query}`, { signal })
      .then(rows => {
        if (!signal.aborted) setNames(new Map(rows.map(row => [row.id, row.name])));
      }).catch(caught => {
        if (!signal.aborted) setError(errorMessage(caught));
      });
    return () => controller.abort();
  }, [circleId, ids, revision, snapshot.circles]);
  if (error) return <LoadErrorNotice message={error} onRetry={() => setRevision(n => n + 1)} />;
  return names ? ids.map(id => names.get(id) ?? id).join("、") : <SkeletonCards />;
}

function Creator({ creator }: { creator: CircleIntegration["createdBy"] }) {
  if (!creator) return "不明";
  return <><span style={{ overflowWrap: "anywhere" }}>{creator.displayName}</span>{creator.isFormerMember && <> <Tag tone="outline">元メンバー</Tag></>}</>;
}

function LastUsed({ value }: { value: number | null }) {
  if (value === null) return "未使用";
  const now = Date.now();
  return <time dateTime={new Date(value).toISOString()} title={formatDate(value)}>
    {now - value < 60_000 ? "たった今" : relativeTime(value, now)}
  </time>;
}

export function CircleIntegrationsPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const { href } = useAccountNavigation();
  const canManage = circle.permissions.includes("integration.manage");
  const canViewWorks = circle.permissions.includes("work.view");
  if (!canManage || !canViewWorks) {
    return (
      <>
        <PageHeader title="API 連携" />
        <PermissionNotice
          missingAction={canManage ? "作品の閲覧" : "API 連携の管理"}
          circleName={circle.name}
          roleLabel={roleLabel(circle.role)}
          manageHref={circle.permissions.includes("permission.manage") ? href(`/app/circles/${circle.id}/permissions`) : undefined}
        />
      </>
    );
  }
  return <ManagedIntegrations circle={circle} />;
}

function ManagedIntegrations({ circle }: Pick<CircleOutletContext, "circle">) {
  const { snapshot } = useAccount();
  const { href } = useAccountNavigation();
  const developerMode = snapshot.user.developerMode;
  const [integrations, setIntegrations] = useState<CircleIntegration[] | null>(null);
  const [usage, setUsage] = useState<CircleApiMcpUsage | null>(null);
  const [usagePeriod, setUsagePeriod] = useState<"current" | "previous">("current");
  const [editing, setEditing] = useState<EditingTarget>(null);
  const [disableTarget, setDisableTarget] = useState<CircleIntegration | null>(null);
  const [rotateTarget, setRotateTarget] = useState<CircleIntegration | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CircleIntegration | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [guide, setGuide] = useState<CircleIntegrationGuide | null>(null);
  const [guideName, setGuideName] = useState("");
  const [guideView, setGuideView] = useState<GuideView>(null);
  const [issuedCredential, setIssuedCredential] = useState<IssuedCredential | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [mode, setMode] = useState<CircleIntegrationMode>("service_account");
  const [memberOnly, setMemberOnly] = useState(false);
  const [permissions, setPermissions] = useState<string[]>(["circle.view", "work.view"]);
  const [workIds, setWorkIds] = useState<string[] | null>(null);
  const works = useListPage<Work>(editing ? `/circles/${circle.id}/works` : null);
  const firstWork = works.items?.[0];
  const workSelectionReady = !!works.items && workIds?.length !== 0;
  const [redirectUris, setRedirectUris] = useState("");
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState("");
  const [termsOfServiceUrl, setTermsOfServiceUrl] = useState("");
  const [legalErrors, setLegalErrors] = useState<LegalUrlErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const { busy, setBusy, dialogError, setDialogError, runDialog } = useDialogAction();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<{ id: string; message: string } | null>(null);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const { showToast } = useToast();

  const clientsPath = `/integrations/circles/${circle.id}/clients`;

  async function load() {
    try {
      const [integrationData, usageData] = await Promise.all([
        api<CircleIntegration[]>(clientsPath),
        api<CircleApiMcpUsage>(`/integrations/circles/${circle.id}/usage`),
      ]);
      setIntegrations(integrationData);
      setUsage(usageData);
      setUsagePeriod("current");
      setLoadError(null);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }

  async function changeUsagePeriod(next: "current" | "previous") {
    setUsagePeriod(next);
    try {
      const query = next === "previous" ? "?period=previous" : "";
      setUsage(await api<CircleApiMcpUsage>(`/integrations/circles/${circle.id}/usage${query}`));
    } catch (caught) {
      setUsage(null);
      showToast(errorMessage(caught), "danger");
    }
  }

  function downloadUsageCsv() {
    if (!usage || usage.actors.length === 0) return;
    const csvCell = (value: string | number) => `"${String(value).replace(/"/gu, '""')}"`;
    const rows = [
      ["名前", "種別", "API", "MCP", "合計"],
      ...usage.actors.map((actor) => [
        actor.name,
        actor.actorKind === "user" ? "ユーザー" : "API 連携",
        actor.api,
        actor.mcp,
        actor.total,
      ]),
    ];
    const blob = new Blob(["\uFEFF", rows.map((row) => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    download(blob, `api-mcp-usage-${usage.period}.csv`, document.body);
    showToast("利用状況を CSV で書き出しました。");
  }

  useEffect(() => {
    void load();
  }, [circle.id]);

  function open(target?: CircleIntegration) {
    setDetailId(null);
    setEditing(target ?? "new");
    setName(target?.name ?? "");
    setDescription(target?.description ?? "");
    setMode(target?.mode ?? "service_account");
    setMemberOnly(target?.memberOnly ?? false);
    setPermissions(target?.permissions ?? ["circle.view", "work.view"]);
    setWorkIds(target?.workIds.length ? target.workIds : null);
    setRedirectUris(target?.redirectUris.join("\n") ?? "");
    setPrivacyPolicyUrl(target?.privacyPolicyUrl ?? "");
    setTermsOfServiceUrl(target?.termsOfServiceUrl ?? "");
    setLegalErrors({});
    setFormError(null);
    setDialogError(null);
  }

  function changeMode(nextMode: CircleIntegrationMode) {
    setMode(nextMode);
    if (nextMode === "service_account") {
      setMemberOnly(false);
      setRedirectUris("");
      setPrivacyPolicyUrl("");
      setTermsOfServiceUrl("");
      setLegalErrors({});
    }
  }

  function togglePermission(permission: string, checked: boolean) {
    if (permission === "circle.view") return;
    setPermissions(checked ? [...new Set([...permissions, permission])] : permissions.filter((item) => item !== permission));
  }

  function applyPreset(preset: IntegrationPresetId) {
    if (preset === "read_only") setPermissions([...READ_ONLY_PERMISSIONS]);
    else if (preset === "creator") setPermissions([...CREATOR_PERMISSIONS]);
  }

  function toggleSectionPermissions(sectionItems: readonly (readonly [string, string])[], selectAll: boolean) {
    const keys = sectionItems.map(([key]) => key);
    if (selectAll) {
      setPermissions((current) => [...new Set([...current, ...keys])]);
    } else {
      const removable = new Set(keys.filter((key) => key !== "circle.view"));
      setPermissions((current) => current.filter((item) => !removable.has(item)));
    }
  }

  async function save() {
    if (!workSelectionReady) return;
    setBusy(true);
    setFormError(null);
    setLegalErrors({});
    try {
      const body = {
        name,
        description,
        memberOnly,
        permissions,
        workIds: workIds ?? [],
        redirectUris: redirectUris.split("\n").map((value) => value.trim()).filter(Boolean),
        privacyPolicyUrl: privacyPolicyUrl.trim() || null,
        termsOfServiceUrl: termsOfServiceUrl.trim() || null,
      };
      if (editing === "new") {
        const result = await api<{ id: string; clientId: string; clientSecret: string }>(
          clientsPath,
          { method: "POST", ...jsonBody({ ...body, mode }) },
        );
        setIssuedCredential({ integrationId: result.id, integrationName: body.name, clientId: result.clientId, clientSecret: result.clientSecret, rotated: false });
        showToast("API 連携を作成しました。");
      } else if (editing) {
        await api(`${clientsPath}/${editing.id}`, { method: "PUT", ...jsonBody(body) });
        showToast("保存しました。");
      }
      setEditing(null);
      await load();
    } catch (caught) {
      const nextLegalErrors = legalUrlErrors(caught);
      setLegalErrors(nextLegalErrors);
      if (Object.keys(nextLegalErrors).length === 0) setFormError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function rotate() {
    if (!rotateTarget) return;
    const integration = rotateTarget;
    return runDialog(async () => {
      setCredentialError(null);
      const result = await api<{ clientSecret: string }>(
        `${clientsPath}/${integration.id}/credentials/rotate`,
        { method: "POST" },
      );
      setIssuedCredential({ integrationId: integration.id, integrationName: integration.name, clientId: integration.clientId, clientSecret: result.clientSecret, rotated: true });
      setRotateTarget(null);
      await load();
      showToast("再発行しました。");
    });
  }

  async function deactivate(action: "disable" | "delete") {
    const disabling = action === "disable";
    const target = disabling ? disableTarget : deleteTarget;
    if (!target) return;
    return runDialog(async () => {
      const path = `${clientsPath}/${target.id}`;
      if (disabling) await api(`${path}/disable`, { method: "POST" });
      else await api(path, { method: "DELETE" });
      if (issuedCredential?.integrationId === target.id) setIssuedCredential(null);
      if (disabling) setDisableTarget(null);
      else setDeleteTarget(null);
      await load();
      showToast(`${target.name}を${disabling ? "停止" : "削除"}しました。`);
    });
  }

  async function runCardAction(id: string, action: () => Promise<void>) {
    setBusy(true);
    setCardError(null);
    try {
      await action();
    } catch (caught) {
      setCardError({ id, message: errorMessage(caught) });
    } finally {
      setBusy(false);
    }
  }

  function enable(integration: CircleIntegration) {
    return runCardAction(integration.id, async () => {
      await api(`${clientsPath}/${integration.id}/enable`, { method: "POST" });
      await load();
      showToast(`${integration.name}を再開しました。`);
    });
  }

  function openGuide(integration: CircleIntegration, view: Exclude<GuideView, null>) {
    return runCardAction(integration.id, async () => {
      setDialogError(null);
      setGuide(null);
      const nextGuide = await api<CircleIntegrationGuide>(`${clientsPath}/${integration.id}/guide`);
      setDetailId(null);
      setGuide(nextGuide);
      setGuideName(integration.name);
      setGuideView(view);
    });
  }

  function closeGuide() {
    setGuideView(null);
    setGuide(null);
  }

  async function copyText(value: string, successMessage = "コピーしました。", onError = setCredentialError) {
    try {
      await navigator.clipboard.writeText(value);
      showToast(successMessage);
    } catch {
      onError("クリップボードへコピーできませんでした。");
    }
  }

  function downloadSetup() {
    if (!guide) return;
    const blob = new Blob([guide.setupMarkdown], { type: "text/markdown;charset=utf-8" });
    download(blob, `releasekit-account-${guide.clientId}-setup.md`, document.documentElement);
    showToast("セットアップ用の Markdown をダウンロードしました。");
  }

  const detail = integrations?.find((integration) => integration.id === detailId) ?? null;
  const modeTag = (value: CircleIntegrationMode) => value === "user_authorized"
    ? <Tag tone="outline"><UserCircle size={14} aria-hidden="true" />ログインして接続</Tag>
    : <Tag tone="outline"><Key size={14} aria-hidden="true" />サーバーから接続</Tag>;
  const statusTag = (integration: CircleIntegration) => <span className="status"><span className={`dot${integration.status === "active" ? " dot--ok" : ""}`} aria-hidden="true" />{integration.status === "active" ? "有効" : "停止中"}</span>;

  const createButton = <Button onClick={() => open()}><Plus size={16} aria-hidden="true" />連携を作成</Button>;
  if (!integrations) return <><PageHeader title="API 連携" action={createButton} />{loadError ? <LoadErrorNotice message={loadError} onRetry={() => void load()} /> : <SkeletonCards />}</>;

  return (
    <>
      <PageHeader title="API 連携" action={integrations.length > 0 ? createButton : undefined} />
      {!developerMode && (
        <Notice tone="info">
          開発者向け表示がオフのため、通常メニューからは非表示になっています。<Link className="link" to={href("/app/account/profile")}>プロフィール</Link>からいつでもオンにできます。
        </Notice>
      )}
      {loadError && <LoadErrorNotice message={loadError} onRetry={() => void load()} />}
      {issuedCredential && <Surface padding={0} className="panel" aria-labelledby="issued-credential-title">
        <div className="panel__head">
          <Heading level={2} id="issued-credential-title">{issuedCredential.rotated ? `「${issuedCredential.integrationName}」のシークレットキーを再発行しました` : `「${issuedCredential.integrationName}」を作成しました`}</Heading>
          <Button variant="ghost" size="sm" onClick={() => { setCredentialError(null); setIssuedCredential(null); }}>閉じる</Button>
        </div>
        <div className="panel__body dialog-form">
          {credentialError && <Notice announce tone="danger">{credentialError}</Notice>}
          <div className="field"><span className="field__label">シークレットキー<Tag tone="warning">今回だけ表示</Tag></span>
            <div className="copy-field"><code>{issuedCredential.clientSecret}</code><Button variant="secondary" size="sm" onClick={() => void copyText(issuedCredential.clientSecret)} aria-label="シークレットキーをコピー"><Copy size={16} aria-hidden="true" />コピー</Button></div>
          </div>
          <div className="field"><span className="field__label">クライアント ID</span>
            <div className="copy-field"><code>{issuedCredential.clientId}</code><Button variant="ghost" size="sm" onClick={() => void copyText(issuedCredential.clientId)} aria-label="クライアント ID をコピー"><Copy size={16} aria-hidden="true" />コピー</Button></div>
          </div>
          <div className="field"><span className="field__label">環境変数での保存例</span>
            <pre className="code-block">{`ACCOUNT_ARITO_CLIENT_ID=${issuedCredential.clientId}\nACCOUNT_ARITO_CLIENT_SECRET=（コピーしたシークレットキー）`}</pre>
          </div>
        </div>
      </Surface>}
      <section className="section" aria-labelledby="integrations-title">
        <div className="section__head"><Heading level={2} id="integrations-title">連携</Heading><span className="section__count">{integrations.length}件</span></div>
        {integrations.length === 0
          ? <EmptyState icon={<PlugsConnected size={24} />} label="API 連携はありません" action={createButton} />
          : <Surface padding={0} className="panel panel--clip">{integrations.map((integration) => <button type="button" className="row row--button" key={integration.id} onClick={() => { setCardError(null); setDetailId(integration.id); }}>
            <Avatar name={integration.name} size="md" square />
            <span className="row__main">
              <Text as="span" type="body"><span className="row__title">{integration.name}</span></Text>
              <Text as="span" type="supporting"><span className="row__sub">
                {modeTag(integration.mode)}{statusTag(integration)}
                <span>作成者: <Creator creator={integration.createdBy} /></span>
                <span>最終利用: <LastUsed value={integration.lastUsedAt} /></span>
              </span></Text>
            </span>
            <CaretRight className="row__caret" size={16} aria-hidden="true" />
          </button>)}</Surface>}
      </section>
      {usage && <section className="section" aria-labelledby="api-mcp-usage-title">
        <div className="section__head"><Heading level={2} id="api-mcp-usage-title">利用状況</Heading><Segments label="期間" options={[{ id: "current", label: "今月" }, { id: "previous", label: "先月" }]} value={usagePeriod} onChange={(value) => void changeUsagePeriod(value as "current" | "previous")} /><span className="section__count num">{usage.current.toLocaleString("ja-JP")} / {usage.limit === null ? "無制限" : `${usage.limit.toLocaleString("ja-JP")}件`}</span></div>
        {usage.limit !== null && <div className="meter" role="meter" aria-label="今月の API・MCP の利用" aria-valuemin={0} aria-valuemax={usage.limit} aria-valuenow={Math.min(usage.current, usage.limit)}><div className="meter__fill" style={{ width: `${Math.min(100, usage.limit > 0 ? (usage.current / usage.limit) * 100 : 100)}%` }} /></div>}
        {usage.actors.length > 0 && <Surface padding={0} className="panel panel--clip table-scroll" tabIndex={0} role="region" aria-label="API と MCP の利用状況"><table className="table usage-table"><thead><tr><th scope="col">名前</th><th scope="col">種別</th><th scope="col">API</th><th scope="col">MCP</th><th scope="col">合計</th></tr></thead><tbody>{usage.actors.map((actor) => <tr key={`${actor.actorKind}:${actor.actorId}`}><th scope="row">{actor.name}</th><td className="muted" data-label="種別">{actor.actorKind === "user" ? "ユーザー" : "API 連携"}</td><td className="num" data-label="API">{actor.api.toLocaleString("ja-JP")}</td><td className="num" data-label="MCP">{actor.mcp.toLocaleString("ja-JP")}</td><td className="num" data-label="合計">{actor.total.toLocaleString("ja-JP")}</td></tr>)}</tbody></table></Surface>}
        {usage.actors.length > 0 && <div className="usage-actions"><Button variant="secondary" size="sm" onClick={downloadUsageCsv}><DownloadSimple size={16} aria-hidden="true" />CSV</Button></div>}
      </section>}

      <Modal open={detail !== null} onClose={() => setDetailId(null)} title={detail?.name ?? "API 連携"} footer={detail && (detail.status === "active"
        ? <>
          <Button variant="secondary" className="modal__foot-start" disabled={busy} onClick={() => { setDialogError(null); setDetailId(null); setDisableTarget(detail); }}><Prohibit size={16} aria-hidden="true" />停止</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { setDialogError(null); setDetailId(null); setRotateTarget(detail); }}><ArrowsClockwise size={16} aria-hidden="true" />再発行</Button>
          <Button variant="secondary" disabled={busy} onClick={() => open(detail)}><PencilSimple size={16} aria-hidden="true" />編集</Button>
        </>
        : <>
          <Button variant="danger" className="modal__foot-start" disabled={busy} onClick={() => { setDialogError(null); setDetailId(null); setDeleteTarget(detail); }}>削除</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void enable(detail)}><ArrowUUpLeft size={16} aria-hidden="true" />再開</Button>
        </>)}>
        {detail && <>
          <span className="tags">{modeTag(detail.mode)}{statusTag(detail)}</span>
          <dl className="terms">
            <dt>作成者</dt><dd><Creator creator={detail.createdBy} /></dd>
            <dt>最終利用</dt><dd><LastUsed value={detail.lastUsedAt} /></dd>
            <dt>許可</dt><dd><span className="tags">{detail.permissions.map((permission) => <Tag tone="neutral" key={permission}>{integrationPermissionLabel(permission)}</Tag>)}</span></dd>
            <dt>作品</dt><dd>{detail.workIds.length === 0 ? "すべて" : <LimitedWorkNames circleId={circle.id} ids={detail.workIds} />}</dd>
            <dt>シークレットキー</dt><dd><code>•••• {detail.credentialHint}</code></dd>
          </dl>
          {cardError?.id === detail.id && <Notice announce tone="danger">{cardError.message}</Notice>}
          <div className="button-row"><Button variant="secondary" disabled={detail.status === "disabled" || busy} onClick={() => void openGuide(detail, "ai")}><Sparkle size={16} aria-hidden="true" />AI でセットアップ</Button><Button variant="secondary" disabled={busy} onClick={() => void openGuide(detail, "reference")}><BookOpen size={16} aria-hidden="true" />接続情報</Button></div>
        </>}
      </Modal>

      {editing && <FormModal
        open
        submitDisabled={!workSelectionReady}
        onClose={() => setEditing(null)}
        title={editing === "new" ? "API 連携を作成" : "API 連携を編集"}
        description={circle.name}
        size="lg"
        className="integration-modal"
        submitLabel={editing === "new" ? "作成" : "保存"}
        busy={busy}
        footerStart={<span className="integration-modal__count num" data-testid="integration-perm-count">選択中の権限: <strong>{permissions.length}</strong>件</span>}
        onSubmit={() => void save()}
      >
        {formError && <Notice announce tone="danger">{formError}</Notice>}
        <Notice>公開 JSON の取得にシークレットキーは不要です。シークレットキーはゲーム本体に含めないでください。</Notice>
        <div className="grid-2">
          <Field label="連携名"><Input className="input" name="name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
          {editing === "new" && <div className="field"><span className="field__label">接続のしかた</span><Segments label="接続のしかた" block value={mode} onChange={(value) => changeMode(value === "user_authorized" ? "user_authorized" : "service_account")} options={[
            { id: "service_account", label: "サーバーから接続", icon: <Key size={16} aria-hidden="true" /> },
            { id: "user_authorized", label: "ログインして接続", icon: <UserCircle size={16} aria-hidden="true" /> },
          ]} /></div>}
        </div>
        <Field label="説明" optional><Textarea className="textarea" name="description" maxLength={500} rows={2} value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        {mode === "user_authorized" && <>
          <Checkbox className="check" checked={memberOnly} onChange={(event) => setMemberOnly(event.target.checked)}><span className="check__text">同じサークルのメンバーだけに許可する</span></Checkbox>
          <Field label="リダイレクト URL" hint="1行に1URL"><Textarea className="textarea" name="redirectUris" required rows={3} value={redirectUris} onChange={(event) => setRedirectUris(event.target.value)} /></Field>
          <div className="grid-2">
            <Field label="プライバシーポリシー URL" optional error={legalErrors.privacyPolicyUrl}><Input className="input" name="privacyPolicyUrl" type="url" inputMode="url" maxLength={2000} aria-invalid={Boolean(legalErrors.privacyPolicyUrl)} value={privacyPolicyUrl} onChange={(event) => { setPrivacyPolicyUrl(event.target.value); setLegalErrors((current) => ({ ...current, privacyPolicyUrl: undefined })); }} /></Field>
            <Field label="利用規約 URL" optional error={legalErrors.termsOfServiceUrl}><Input className="input" name="termsOfServiceUrl" type="url" inputMode="url" maxLength={2000} aria-invalid={Boolean(legalErrors.termsOfServiceUrl)} value={termsOfServiceUrl} onChange={(event) => { setTermsOfServiceUrl(event.target.value); setLegalErrors((current) => ({ ...current, termsOfServiceUrl: undefined })); }} /></Field>
          </div>
        </>}
        <div className="integration-perms-section">
          <div className="integration-presets">
            <div className="integration-presets__head">
              <span className="field__label">許可する操作（用途別プリセット）</span>
              <span className="integration-presets__badge num">{permissions.length} / {ALL_INTEGRATION_PERMISSIONS.length}</span>
            </div>
            <Segments
              label="用途別プリセット"
              block
              value={detectIntegrationPreset(permissions)}
              onChange={(value) => applyPreset(value as IntegrationPresetId)}
              options={PRESET_OPTIONS}
            />
            <p className="field__hint">{PRESET_DESCRIPTIONS[detectIntegrationPreset(permissions)]}</p>
          </div>
          <div className="integration-permissions-scroll">
            <div className="integration-permissions">
              {integrationPermissionSections.map((section) => {
                const selectedInSection = section.items.filter(([key]) => permissions.includes(key)).length;
                const toggleableCount = section.items.filter(([key]) => key !== "circle.view").length;
                const allSelected = selectedInSection === section.items.length;
                return (
                  <fieldset key={section.id} className="integration-perm-card">
                    <legend className="vh">{section.title}</legend>
                    <div className="integration-perm-card__head">
                      <span className="integration-perm-card__title" aria-hidden="true">{section.title}</span>
                      <span className="integration-perm-card__count num">{selectedInSection}/{section.items.length}</span>
                      {toggleableCount > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => toggleSectionPermissions(section.items, !allSelected)}
                          aria-label={`${section.title}の権限を${allSelected ? "すべて解除" : "すべて選択"}`}
                        >
                          {allSelected ? "すべて解除" : "すべて選択"}
                        </Button>
                      )}
                    </div>
                    <div className="integration-perm-card__items">
                      {section.items.map(([key, label]) => (
                        <Checkbox
                          className={`check${key === "circle.view" ? " is-locked" : ""}`}
                          key={key}
                          checked={permissions.includes(key)}
                          disabled={key === "circle.view"}
                          onChange={(event) => togglePermission(key, event.target.checked)}
                        >
                          <span className="check__text">{label}</span>
                        </Checkbox>
                      ))}
                    </div>
                  </fieldset>
                );
              })}
            </div>
          </div>
        </div>
        <fieldset className="field"><legend className="field__label">許可する作品</legend><div>
          <label className="check"><input type="radio" name="workScope" checked={workIds === null} onChange={() => setWorkIds(null)} /><span className="check__text">すべての作品</span></label>
          {works.error ? <LoadErrorNotice message={works.error} onRetry={works.reload} /> : !works.items ? <SkeletonCards /> : <>
            {works.items.map(work => <Checkbox className="check integration-work" key={work.id}
              disabled={!workIds} checked={workIds?.includes(work.id) ?? false}
              onChange={event => {
                if (workIds) setWorkIds(event.target.checked ? [...workIds, work.id] : workIds.filter(id => id !== work.id));
              }}><span className="check__text">{work.name}</span></Checkbox>)}
            {firstWork && !workIds && <Button variant="ghost" size="sm" onClick={() => setWorkIds([firstWork.id])}>作品を個別に選択</Button>}
            {works.controls}
          </>}
        </div></fieldset>
      </FormModal>}

      <ConfirmModal open={Boolean(rotateTarget)} onClose={() => setRotateTarget(null)} title={rotateTarget ? `「${rotateTarget.name}」のシークレットキーを再発行しますか？` : "シークレットキーを再発行しますか？"} confirmLabel="再発行" danger busy={busy} error={dialogError} onConfirm={() => void rotate()}>
        <ul className="impacts"><li><ArrowsClockwise size={16} aria-hidden="true" /><span>古いシークレットキーと発行済みトークンは、すぐに無効になります。</span></li><li><Key size={16} aria-hidden="true" /><span>サーバー・CI を新しいシークレットキーへ更新するまで、連携からの操作は失敗します。</span></li></ul>
      </ConfirmModal>
      <ConfirmModal open={Boolean(disableTarget)} onClose={() => setDisableTarget(null)} title={`${disableTarget?.name ?? "API 連携"}を停止しますか？`} confirmLabel="停止" danger busy={busy} error={dialogError} onConfirm={() => void deactivate("disable")}>
        <ul className="impacts"><li><Prohibit size={16} aria-hidden="true" /><span>発行済みトークンも無効になり、この連携から操作できなくなります。</span></li></ul>
      </ConfirmModal>
      <ConfirmModal open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} title={`${deleteTarget?.name ?? "API 連携"}を削除しますか？`} confirmLabel="削除" danger busy={busy} error={dialogError} onConfirm={() => void deactivate("delete")}>
        <ul className="impacts"><li><Trash size={16} aria-hidden="true" /><span>シークレットキーとこの連携へのユーザーの許可も削除され、元に戻せません。</span></li></ul>
      </ConfirmModal>

      <Modal open={guideView !== null} onClose={closeGuide} title={guideView === "ai" ? "AI でセットアップ" : `${guideName}の接続情報`} size="lg" footer={guide && (guideView === "ai"
        ? <>
          <ActionLink variant={"ghost"} className="modal__foot-start" href={integrationDocsSection("サークルの外部連携を作る")} target="_blank" rel="noreferrer"><BookOpen size={16} aria-hidden="true" />手順書</ActionLink>
          <Button variant="secondary" onClick={() => downloadSetup()}><DownloadSimple size={16} aria-hidden="true" />ダウンロード</Button>
          <Button onClick={() => void copyText(guide.setupMarkdown, "AI 用のセットアップ指示をコピーしました。", setDialogError)}><Copy size={16} aria-hidden="true" />コピー</Button>
        </>
        : <>
          <ActionLink variant={"ghost"} className="modal__foot-start" href={integrationDocsSection(guide.mode === "user_authorized" ? "ユーザー許可型" : "サーバー間連携")} target="_blank" rel="noreferrer"><BookOpen size={16} aria-hidden="true" />手順書</ActionLink>
          <Button variant="secondary" onClick={closeGuide}>閉じる</Button>
        </>)}>
        {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
        {guide && guideView === "ai" && <>
          <Notice>シークレットキーとアクセストークンは含まれません。秘密値は AI へ渡さず、環境変数へ入力してください。</Notice>
          <pre className="code-block code-block--tall" tabIndex={0}>{guide.setupMarkdown}</pre>
        </>}
        {guide && guideView === "reference" && <>
          <Notice>シークレットキーはサーバーや CI の環境変数に置き、ゲームやアプリの本体には入れないでください。</Notice>
          {([["クライアント ID", guide.clientId], ["認可 URL", guide.endpoints.authorization], ["トークン URL", guide.endpoints.token], ["操作 URL", guide.endpoints.call]] as const).map(([label, value]) => value && <div className="field" key={label}><span className="field__label">{label}</span><div className="copy-field"><code>{value}</code><Button variant="ghost" size="sm" onClick={() => void copyText(value, `${label}をコピーしました。`, setDialogError)} aria-label={`${label}をコピー`}><Copy size={16} aria-hidden="true" />コピー</Button></div></div>)}
          <section className="field" aria-labelledby="integration-guide-curl-title">
            <div className="guide-curl__head"><Heading level={3} id="integration-guide-curl-title" className="field__label">curl で試す</Heading><Button variant="secondary" size="sm" onClick={() => void copyText(curlExample(guide), "curl の例をコピーしました。", setDialogError)}><Copy size={16} aria-hidden="true" />コピー</Button></div>
            <pre className="code-block" tabIndex={0}>{curlExample(guide)}</pre>
          </section>
          <details className="disclosure"><summary>認証リクエスト</summary><pre className="code-block">{JSON.stringify(guide.oauth, null, 2)}</pre></details>
          <details className="disclosure"><summary>操作リクエスト</summary><pre className="code-block">{JSON.stringify(guide.request, null, 2)}</pre></details>
          <details className="disclosure"><summary>OpenAPI</summary><pre className="code-block">{JSON.stringify(guide.openapi, null, 2)}</pre></details>
        </>}
      </Modal>
    </>
  );
}
