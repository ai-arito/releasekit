import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { Tag, Surface } from '@service-arito/ui';
import { BookOpen, ClockCounterClockwise, Copy, LinkBreak, PlugsConnected, Robot } from "@phosphor-icons/react";
import { AvatarIcon, Segments } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Avatar, Button, ConfirmModal, EmptyState, LoadErrorNotice, Modal, Notice, PageHeader, SkeletonCards } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { useAccountNavigation } from "../../context/navigation-context";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { ACCOUNT_MCP_SCOPE_LABELS, isAccountMcpScope } from "../../../shared/mcp-scopes";
import { isPermission } from "../../../shared/permissions";
import { useToast } from "../../context/toast-context";
import { formatDate } from "../../lib/format";
import { permissionLabel } from "../../lib/permissions";
import { ACCOUNT_MCP_URL, CLAUDE_CODE_MCP_COMMAND, CODEX_MCP_SETUP_PROMPT, INTEGRATION_DOCS_PATH, integrationDocsSection } from "../../lib/codex-mcp";

type IntegrationGrant = {
  source: "remote_mcp" | "circle_integration";
  id: string;
  clientId: string;
  clientName: string;
  circleNames: string[];
  scopes: string[];
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt?: number;
};

type McpClient = "claude-code" | "claude-app" | "codex";

const mcpClientLabels: ReadonlyArray<readonly [McpClient, string]> = [
  ["claude-code", "Claude Code"],
  ["claude-app", "Claude アプリ"],
  ["codex", "Codex"],
];

type IntegrationGrantPage = { grants: IntegrationGrant[]; nextCursor: string | null };

type IntegrationClientGroup = {
  key: string;
  source: IntegrationGrant["source"];
  clientId: string;
  clientName: string;
  grants: IntegrationGrant[];
};

type RevokeTarget =
  | { kind: "grant"; grant: IntegrationGrant }
  | { kind: "cleanup"; group: IntegrationClientGroup; keep: "latest" | "none" };

function scopeLabel(scope: string): string | null {
  if (isAccountMcpScope(scope)) return ACCOUNT_MCP_SCOPE_LABELS[scope];
  if (isPermission(scope)) return permissionLabel(scope);
  return null;
}

function groupByClient(grants: readonly IntegrationGrant[]): IntegrationClientGroup[] {
  const groups = new Map<string, IntegrationClientGroup>();
  for (const grant of grants) {
    const key = `${grant.source}:${grant.clientId}`;
    const group = groups.get(key) ?? { key, source: grant.source, clientId: grant.clientId, clientName: grant.clientName, grants: [] };
    group.grants.push(grant);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => {
      const sorted = [...group.grants].sort((left, right) => right.createdAt - left.createdAt);
      return { ...group, grants: sorted, clientName: sorted[0]!.clientName };
    })
    .sort((left, right) => right.grants[0]!.createdAt - left.grants[0]!.createdAt);
}

function revokeDialogTitle(target: RevokeTarget | null): string {
  if (!target) return "";
  if (target.kind === "grant") return "この許可を取り消しますか？";
  return target.keep === "latest"
    ? `${target.group.clientName}の古い許可を整理しますか？`
    : `${target.group.clientName}の許可をすべて取り消しますか？`;
}

function revokeDialogDescription(target: RevokeTarget | null): string {
  if (!target) return "";
  if (target.kind === "grant") return "この許可での API・MCP 操作は使えなくなります。";
  return target.keep === "latest"
    ? "最新以外の許可を取り消します。古い許可を使うアプリは再連携が必要です。"
    : "このアプリから操作できなくなります。利用を続けるには再連携が必要です。";
}

const SUMMARY_SCOPE_LIMIT = 5;

function GrantScopes({ grant, summary = false }: { grant: IntegrationGrant; summary?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const labels = [
    ...grant.scopes.flatMap((scope) => {
      const label = scopeLabel(scope);
      return label === null ? [] : [label];
    }),
    ...grant.circleNames,
  ];
  if (labels.length === 0) return null;
  const visible = summary && !expanded ? labels.slice(0, SUMMARY_SCOPE_LIMIT) : labels;
  const hidden = labels.length - visible.length;
  return <span className="tags grant-scopes">
    {visible.map((label, index) => <Tag tone="outline" key={`${index}:${label}`}>{label}</Tag>)}
    {hidden > 0 && <button type="button" className="grant-scopes__more" aria-expanded={false} onClick={() => setExpanded(true)}>ほか{hidden}件</button>}
  </span>;
}

export function AccountIntegrationsPage() {
  const { snapshot } = useAccount();
  const { href } = useAccountNavigation();
  const developerMode = snapshot.user.developerMode;
  const [grants, setGrants] = useState<IntegrationGrant[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [mcpClient, setMcpClient] = useState<McpClient>("claude-code");
  const [revokeTarget, setRevokeTarget] = useState<RevokeTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [dialogError, setDialogError] = useState<string | null>(null);
  const { showToast } = useToast();

  async function load() {
    try {
      const page = await api<IntegrationGrantPage>("/integrations/grants");
      setGrants(page.grants);
      setNextCursor(page.nextCursor);
      setPageError(null);
    } catch (caught) {
      setPageError(errorMessage(caught));
    }
  }
  useEffect(() => { void load(); }, []);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api<IntegrationGrantPage>(`/integrations/grants?cursor=${encodeURIComponent(nextCursor)}`);
      setGrants((current) => [...(current ?? []), ...page.grants]);
      setNextCursor(page.nextCursor);
      setPageError(null);
    } catch (caught) {
      setPageError(errorMessage(caught));
    } finally {
      setLoadingMore(false);
    }
  }

  async function copyToClipboard(text: string, message: string) {
    setSetupError(null);
    try {
      await navigator.clipboard.writeText(text);
      showToast(message);
    } catch {
      setSetupError("クリップボードへコピーできませんでした。");
    }
  }

  async function revoke() {
    if (!revokeTarget) return;
    setBusy(true); setDialogError(null);
    try {
      if (revokeTarget.kind === "grant") {
        await api(`/integrations/grants/${revokeTarget.grant.source}/${revokeTarget.grant.id}`, { method: "DELETE" });
      } else if (revokeTarget.group.source === "remote_mcp") {
        let remaining: number;
        do {
          ({ remaining } = await api<{ revoked: number; remaining: number }>("/integrations/grants/remote_mcp/cleanup", {
            method: "POST",
            ...jsonBody({ clientId: revokeTarget.group.clientId, keep: revokeTarget.keep }),
          }));
        } while (remaining > 0);
      } else {
        for (const grant of revokeTarget.group.grants) {
          await api(`/integrations/grants/${grant.source}/${grant.id}`, { method: "DELETE" });
        }
      }
      const message = revokeTarget.kind === "cleanup" && revokeTarget.keep === "latest"
        ? "古い許可を整理しました。"
        : "許可を取り消しました。";
      setRevokeTarget(null);
      await load();
      showToast(message);
    } catch (caught) {
      setDialogError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const groups = grants ? groupByClient(grants) : null;
  const setupButton = developerMode
    ? <Button onClick={() => { setSetupError(null); setSetupOpen(true); }}><Robot size={16} aria-hidden="true" />AI と連携（MCP）</Button>
    : undefined;
  const toggleHistory = (key: string) => setHistoryOpen((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const copyButton = mcpClient === "claude-code"
    ? <Button onClick={() => void copyToClipboard(CLAUDE_CODE_MCP_COMMAND, "Claude Code 用のコマンドをコピーしました。")}><Copy size={16} aria-hidden="true" />コマンドをコピー</Button>
    : mcpClient === "claude-app"
      ? <Button onClick={() => void copyToClipboard(ACCOUNT_MCP_URL, "MCP の URL をコピーしました。")}><Copy size={16} aria-hidden="true" />URL をコピー</Button>
      : <Button onClick={() => void copyToClipboard(CODEX_MCP_SETUP_PROMPT, "Codex 用のセットアップ指示をコピーしました。")}><Copy size={16} aria-hidden="true" />指示をコピー</Button>;
  const docsHref = mcpClient === "codex" ? `${INTEGRATION_DOCS_PATH}/codex-mcp` : integrationDocsSection("AIと連携（Remote MCP）");
  return (
    <>
      <PageHeader title="許可したアプリ" action={setupButton} />
      {pageError && <LoadErrorNotice message={pageError} onRetry={() => void load()} />}
      {!grants && !pageError && <SkeletonCards />}
      {groups?.length === 0 && <EmptyState icon={<PlugsConnected size={24} />} label="許可したアプリはありません" />}
      {groups && groups.length > 0 && <section className="section" aria-labelledby="grants-title">
        <div className="section__head"><Heading level={2} id="grants-title">許可中</Heading><span className="section__count">{groups.length}件</span></div>
        <Surface padding={0} className="panel panel--clip">
          {groups.map((group) => {
            const latest = group.grants[0]!;
            const older = group.grants.length - 1;
            const revokeAll = group.grants.length > 1 || (group.source === "remote_mcp" && nextCursor !== null);
            const open = historyOpen.has(group.key);
            return <article className="grant-card" key={group.key}>
              <div className="row row--stack grant-card__header">
                {group.source === "remote_mcp" ? <AvatarIcon icon={<Robot size={16} />} size="md" square={false} /> : <Avatar name={group.clientName} size="md" square />}
                <div className="row__main">
                  <Heading level={3} className="row__title grant-card__title">{group.clientName}</Heading>
                  {latest.lastUsedAt !== undefined && <Text as="span" type="supporting"><span className="row__sub grant-card__last-used">最終利用 <time dateTime={new Date(latest.lastUsedAt).toISOString()}>{formatDate(latest.lastUsedAt)}</time></span></Text>}
                  <GrantScopes grant={latest} summary />
                </div>
                <div className="row__end">
                  {group.source === "remote_mcp" && older > 0 && <Button variant="ghost" size="sm" onClick={() => { setDialogError(null); setRevokeTarget({ kind: "cleanup", group, keep: "latest" }); }}>古い許可を整理</Button>}
                  <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => toggleHistory(group.key)}><ClockCounterClockwise size={16} aria-hidden="true" />履歴</Button>
                  <Button variant="danger" size="sm" aria-label={revokeAll ? "許可をすべて取り消し" : undefined} onClick={() => { setDialogError(null); setRevokeTarget(revokeAll ? { kind: "cleanup", group, keep: "none" } : { kind: "grant", grant: latest }); }}>取り消し</Button>
                </div>
              </div>
              {open && <ul className="grant-card__history plain-list">{group.grants.map((grant) => <li key={grant.id} className="row row--stack">
                <div className="row__main"><time className="row__sub" dateTime={new Date(grant.createdAt).toISOString()}>{formatDate(grant.createdAt)}</time><GrantScopes grant={grant} /></div>
                <div className="row__end"><Button variant="danger" size="sm" onClick={() => { setDialogError(null); setRevokeTarget({ kind: "grant", grant }); }} aria-label="この許可を取り消し">取り消し</Button></div>
              </li>)}</ul>}
            </article>;
          })}
        </Surface>
        {nextCursor && <div><Button variant="secondary" busy={loadingMore} onClick={() => void loadMore()}>さらに読み込む</Button></div>}
      </section>}
      {!developerMode && (
        <details className="disclosure">
          <summary>開発者向け：AI と連携（Remote MCP）</summary>
          <Surface padding={0} className="panel" style={{ marginTop: "var(--space-2)" }}>
            <div className="panel__body dialog-form">
              <Text as="p" type="supporting" className="muted">
                Claude Code・Claude アプリ・Codex から直接操作したい場合は、Remote MCP で接続できます。通常メニューに常時表示するには<Link className="link" to={href("/app/account/profile")}>プロフィール</Link>から「開発者向け表示」をオンにしてください。
              </Text>
              <div>
                <Button variant="secondary" size="sm" onClick={() => { setSetupError(null); setSetupOpen(true); }}>
                  <Robot size={16} aria-hidden="true" />AI と連携（MCP）の手順を見る
                </Button>
              </div>
            </div>
          </Surface>
        </details>
      )}
      <Modal open={setupOpen} onClose={() => setSetupOpen(false)} title="AI と連携（Remote MCP）" footer={<>
        <ActionLink variant={"ghost"} className="modal__foot-start" href={docsHref} target="_blank" rel="noreferrer"><BookOpen size={16} aria-hidden="true" />手順書</ActionLink>
        {copyButton}
      </>}>
        {setupError && <Notice announce tone="danger">{setupError}</Notice>}
        <div className="field">
          <span className="field__label">MCP の URL</span>
          <div className="copy-field"><code>{ACCOUNT_MCP_URL}</code><Button variant="secondary" size="sm" onClick={() => void copyToClipboard(ACCOUNT_MCP_URL, "MCP の URL をコピーしました。")} aria-label="MCP の URL をコピー"><Copy size={16} aria-hidden="true" />コピー</Button></div>
        </div>
        <div className="mcp-client-selector">
          <Segments label="使っている AI" block value={mcpClient} onChange={(value) => setMcpClient(value as McpClient)} options={mcpClientLabels.map(([id, label]) => ({ id, label }))} />
        </div>
        {mcpClient === "claude-code" && <>
          <Text as="p" type="supporting" className="muted">ターミナルで次のコマンドを実行します。そのあと Claude Code で <code>/mcp</code> を開き、「arito」を選んでブラウザで ReleaseKit にログインし、許可するサークルと権限を選んでください。</Text>
          <pre className="code-block" tabIndex={0}><code>{CLAUDE_CODE_MCP_COMMAND}</code></pre>
        </>}
        {mcpClient === "claude-app" && <ol className="steps-list">
          <li>Claude Desktop（デスクトップアプリ）または claude.ai（Web・スマホアプリ）の「設定」→「コネクタ」を開き、「カスタムコネクタを追加」を選びます。</li>
          <li>名前に「ReleaseKit」、URL に上の「MCP の URL」を入力して追加します。</li>
          <li>追加したコネクタの「連携」を押し、ブラウザで ReleaseKit にログインして、許可するサークルと権限を選びます。</li>
        </ol>}
        {mcpClient === "codex" && <>
          <Text as="p" type="supporting" className="muted">次の指示をコピーして Codex に渡すと、設定と接続確認まで進めます。</Text>
          <pre className="code-block" tabIndex={0}><code>{CODEX_MCP_SETUP_PROMPT}</code></pre>
        </>}
      </Modal>
      <ConfirmModal open={Boolean(revokeTarget)} onClose={() => setRevokeTarget(null)} title={revokeDialogTitle(revokeTarget)} confirmLabel={revokeTarget?.kind === "cleanup" && revokeTarget.keep === "latest" ? "古い許可を取り消し" : "取り消し"} danger busy={busy} error={dialogError} onConfirm={() => void revoke()}>
        <ul className="impacts"><li><LinkBreak size={16} aria-hidden="true" /><span>{revokeDialogDescription(revokeTarget)}</span></li></ul>
      </ConfirmModal>
    </>
  );
}
