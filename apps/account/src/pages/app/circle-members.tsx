import { useListPage } from "../../components/list-page";
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Checkbox } from '@service-arito/ui';
import { Surface, Tag, Input } from '@service-arito/ui';
import { ArrowClockwise, Check, Copy, EnvelopeSimple, FileCsv, LinkSimple, MagnifyingGlass, PencilSimple, UploadSimple, UserPlus, UsersThree, WarningCircle, CheckCircle } from "@phosphor-icons/react";
import { AvatarIcon, Segments } from "@service-arito/ui";
import { useEffect, useState, type ChangeEvent } from "react";
import { useLocation, useOutletContext } from "react-router-dom";
import { Avatar, Button, ConfirmModal, EmptyState, Field, FormModal, LoadErrorNotice, Modal, Notice, PageHeader, Select, SkeletonCards } from "../../components/ui";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { useToast } from "../../context/toast-context";
import { remainingLabel, roleLabel, roleTagTone } from "../../lib/format";
import { invitationEmailsFromCsv, type InvitationCsvInvalidRow, type InvitationCsvResult } from "../../lib/invitation-csv";
import type { Member, PermissionGroup } from "../../lib/types";
import { permissionSummaryLines } from "../../../shared/permission-summary";

type Invitation = {
  id: string; targetEmail: string | null; role: "admin" | "member"; permissionGroupId: string | null;
  maxUses: number | null; useCount: number; expiresAt: number | null; revoked: boolean; createdAt: number; inviterName: string;
  emailDeliveryStatus: "queued" | "sending" | "retrying" | "sent" | "failed" | null;
};

type CreatedInvitation = Pick<Invitation, "id" | "targetEmail" | "expiresAt" | "emailDeliveryStatus"> & {
  invitationUrl: string;
};

type SkippedRecipient = { email: string; reason: "already_member" | "already_invited" };

type BulkInvitationResult = { count: number; skipped: SkippedRecipient[] };

type InviteMethod = "single" | "csv";

const INVITATION_FILTER_THRESHOLD = 6;

const DEFAULT_INVITE_ROLE = "member";
const DEFAULT_INVITE_EXPIRES_HOURS = 168;
const DEFAULT_INVITE_MAX_USES = 1;

const EXPIRES_OPTIONS: ReadonlyArray<readonly [number | null, string]> = [[24, "1日"], [168, "7日"], [720, "30日"], [null, "なし"]];
const MAX_USES_OPTIONS: ReadonlyArray<readonly [number | null, string]> = [[1, "1回"], [5, "5回"], [10, "10回"], [50, "50回"], [100, "100回"], [null, "無制限"]];

function optionId(value: number | null): string {
  return value === null ? "none" : String(value);
}

function optionValue(id: string): number | null {
  return id === "none" ? null : Number(id);
}

function InvitationDelivery({ status }: { status: Invitation["emailDeliveryStatus"] }) {
  if (status === "queued" || status === "sending" || status === "retrying") return <span className="status">メール送信待ち</span>;
  if (status === "failed") return <span className="status status--danger"><WarningCircle size={16} aria-hidden="true" />メール送信失敗</span>;
  if (status === "sent") return <span className="status status--accent"><Check size={16} aria-hidden="true" />メール送信済み</span>;
  return <span>リンクのみ</span>;
}

function canResendInvitation(invitation: Invitation): boolean {
  return invitation.targetEmail !== null && (invitation.emailDeliveryStatus === "sent" || invitation.emailDeliveryStatus === "failed");
}

function invalidRowsLabel(rows: readonly InvitationCsvInvalidRow[]): string {
  const shown = rows.slice(0, 5).map((row) => `${row.line}行目「${row.value.length > 40 ? `${row.value.slice(0, 40)}…` : row.value}」`).join("、");
  return rows.length > 5 ? `${shown}ほか${rows.length - 5}行` : shown;
}

function emailListLabel(emails: readonly string[]): string {
  const shown = emails.slice(0, 5).join("、");
  return emails.length > 5 ? `${shown}ほか${emails.length - 5}件` : shown;
}

function groupSummary(group: PermissionGroup): string {
  const lines = permissionSummaryLines(group.permissions);
  const summary = lines.length > 0 ? lines.join("、") : "できる操作はありません";
  return group.description ? `${group.description}（${summary}）` : summary;
}

function invitationLabel(invitation: Invitation): string {
  return invitation.targetEmail ?? "リンク共有";
}

export function CircleMembersPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const location = useLocation();
  const page = useListPage<Member>(`/circles/${circle.id}/members`);
  const members = page.items;
  const [memberEmails, setMemberEmails] = useState(new Set<string>());
  const [loadedCircle, setLoadedCircle] = useState<string | null>(null);
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editMember, setEditMember] = useState<Member | null>(null);
  const [targetEmail, setTargetEmail] = useState("");
  const [inviteMethod, setInviteMethod] = useState<InviteMethod>("single");
  const [csv, setCsv] = useState<InvitationCsvResult | null>(null);
  const [csvFileName, setCsvFileName] = useState("");
  const [csvError, setCsvError] = useState<string | null>(null);
  const [role, setRole] = useState<"admin" | "member">(DEFAULT_INVITE_ROLE);
  const [groupId, setGroupId] = useState("");
  const [expiresHours, setExpiresHours] = useState<number | null>(DEFAULT_INVITE_EXPIRES_HOURS);
  const [maxUses, setMaxUses] = useState<number | null>(DEFAULT_INVITE_MAX_USES);
  const [created, setCreated] = useState<{ url: string; targetEmail: string | null } | null>(null);
  const [createdBulk, setCreatedBulk] = useState<BulkInvitationResult | null>(null);
  const [invitationQuery, setInvitationQuery] = useState("");
  const [memberRole, setMemberRole] = useState<Member["role"]>("member");
  const [memberGroups, setMemberGroups] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [detailsError, setLoadError] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [invitationError, setInvitationError] = useState<string | null>(null);
  const [invitationToRevoke, setInvitationToRevoke] = useState<Invitation | null>(null);
  const [invitationToResend, setInvitationToResend] = useState<Invitation | null>(null);
  const canInvite = circle.permissions.includes("member.invite");
  useEffect(() => {
    if (canInvite && (location.state as { invite?: boolean } | null)?.invite === true) openInvitation();
  }, [location.key, canInvite]);
  const canManage = circle.permissions.includes("member.manage");
  const { showToast } = useToast();

  const loadError = page.error ?? detailsError;
  async function load(reloadMembers = true, signal?: AbortSignal) {
    if (reloadMembers) page.reload();
    try {
      const [groupData, invitationData] = await Promise.all([
        api<PermissionGroup[]>(`/circles/${circle.id}/permission-groups`, { signal }),
        canInvite ? api<Invitation[]>(`/circles/${circle.id}/invitations`, { signal }) : Promise.resolve([]),
      ]);
      if (signal?.aborted) return;
      setLoadedCircle(circle.id); setGroups(groupData); setInvitations(invitationData); setLoadError(null);
    } catch (caught) { if (!signal?.aborted) setLoadError(errorMessage(caught)); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [circle.id, canInvite]);

  function addCreatedInvitations(createdInvitations: CreatedInvitation[]) {
    const createdAt = Date.now();
    setInvitations((current) => [
      ...createdInvitations.map((invitation): Invitation => ({
        id: invitation.id,
        targetEmail: invitation.targetEmail,
        role,
        permissionGroupId: groupId || null,
        maxUses,
        useCount: 0,
        expiresAt: invitation.expiresAt,
        revoked: false,
        createdAt,
        inviterName: "",
        emailDeliveryStatus: invitation.emailDeliveryStatus,
      })),
      ...current,
    ]);
  }

  async function copyInvitationUrl(url: string, message: string) {
    try {
      await navigator.clipboard.writeText(url);
      setInviteError(null);
      showToast(message);
    } catch {
      setInviteError("クリップボードへコピーできませんでした。もう一度「コピー」を押してください。");
    }
  }

  async function createInvitation() {
    setBusy(true); setInviteError(null);
    try {
      const options = { role, ...(groupId ? { permissionGroupId: groupId } : {}), expiresInHours: expiresHours, maxUses };
      if (inviteMethod === "csv") {
        if (!csv || csv.emails.length === 0) {
          setCsvError("送信先を含むCSVファイルを選択してください。");
          return;
        }
        const result = await api<{ invitations: CreatedInvitation[]; count: number; skipped: SkippedRecipient[] }>(`/circles/${circle.id}/invitations/bulk`, {
          method: "POST",
          ...jsonBody({ targetEmails: csv.emails, ...options }),
        });
        addCreatedInvitations(result.invitations);
        setCreatedBulk({ count: result.count, skipped: result.skipped });
        if (result.count > 0) showToast(`${result.count}人に招待メールを送信しました。`);
        return;
      }
      const email = targetEmail.trim();
      const result = await api<CreatedInvitation>(`/circles/${circle.id}/invitations`, {
        method: "POST",
        ...jsonBody({ ...(email ? { targetEmail: email } : {}), ...options }),
      });
      addCreatedInvitations([result]);
      setCreated({ url: result.invitationUrl, targetEmail: result.targetEmail });
      if (result.targetEmail) showToast("招待メールを送信しました。");
      else await copyInvitationUrl(result.invitationUrl, "招待リンクを作成してコピーしました。");
    } catch (caught) { setInviteError(errorMessage(caught)); } finally { setBusy(false); }
  }

  async function readInvitationCsv(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    setCsv(null); setCsvFileName(""); setCsvError(null);
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setCsvError("CSVファイルは1MB以下にしてください。");
      return;
    }
    try {
      const parsed = invitationEmailsFromCsv(await file.text());
      const allMembers = members && members.length === page.total
        ? members
        : await api<Member[]>(`/circles/${circle.id}/members`);
      if (!input.isConnected || input.files?.[0] !== file) return;
      setMemberEmails(new Set(allMembers.flatMap(member => member.email ? [member.email.trim().toLowerCase()] : [])));
      setCsv(parsed);
      setCsvFileName(file.name);
    } catch (caught) {
      if (input.isConnected && input.files?.[0] === file) setCsvError(errorMessage(caught));
    }
  }
  function openMember(member: Member) { setEditMember(member); setMemberRole(member.role); setMemberGroups(member.permissionGroupIds); setMemberError(null); setRemoveConfirmOpen(false); }
  async function updateMember() {
    if (!editMember) return; setBusy(true); setMemberError(null);
    try { await api(`/circles/${circle.id}/members/${editMember.id}`, { method: "PATCH", ...jsonBody({ role: memberRole, permissionGroupIds: memberGroups }) }); await load(); setEditMember(null); showToast(`${editMember.displayName}さんの役割と権限を保存しました。`); }
    catch (caught) { setMemberError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function removeMember() {
    if (!editMember) return; setBusy(true); setMemberError(null);
    try { await api(`/circles/${circle.id}/members/${editMember.id}`, { method: "DELETE" }); await load(); setRemoveConfirmOpen(false); setEditMember(null); showToast(`${editMember.displayName}さんをサークルから外しました。`); }
    catch (caught) { setRemoveConfirmOpen(false); setMemberError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function revokeInvitation(id: string) {
    setBusy(true); setInvitationError(null);
    try { await api(`/circles/${circle.id}/invitations/${id}`, { method: "DELETE" }); await load(); setInvitationToRevoke(null); showToast("招待を取り消しました。"); }
    catch (caught) { setInvitationError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function resendInvitation(id: string) {
    setBusy(true); setInvitationError(null);
    try { await api(`/circles/${circle.id}/invitations/${id}/resend`, { method: "POST" }); await load(); setInvitationToResend(null); showToast("招待メールを再送しました。"); }
    catch (caught) { setInvitationError(errorMessage(caught)); } finally { setBusy(false); }
  }
  function openInvitation() {
    setTargetEmail("");
    setInviteMethod("single");
    setCsv(null);
    setCsvFileName("");
    setCsvError(null);
    setRole(DEFAULT_INVITE_ROLE);
    setGroupId("");
    setExpiresHours(DEFAULT_INVITE_EXPIRES_HOURS);
    setMaxUses(DEFAULT_INVITE_MAX_USES);
    setInviteError(null);
    setCreated(null);
    setCreatedBulk(null);
    setInviteOpen(true);
  }
  const inviteButton = canInvite ? <Button onClick={openInvitation} aria-label="メンバーを招待" title="メンバーを招待"><UserPlus size={16} aria-hidden="true" />招待</Button> : undefined;
  if (!members || loadedCircle !== circle.id) return <><PageHeader title="メンバー" action={inviteButton} />{loadError ? <LoadErrorNotice message={loadError} onRetry={() => void load()} /> : <SkeletonCards />}</>;
  const now = Date.now();
  const activeInvitations = invitations.filter((item) => !item.revoked
    && (item.expiresAt === null || item.expiresAt > now)
    && (item.maxUses === null || item.useCount < item.maxUses));
  const defaultGroup = groups.find((group) => group.default);
  const extraGroups = groups.filter((group) => !group.default);
  const groupName = (id: string) => groups.find((group) => group.id === id)?.name ?? "グループ";
  const invitationGroupsLabel = (invitation: Invitation) => [
    ...(defaultGroup ? [defaultGroup.name] : []),
    ...(invitation.permissionGroupId && invitation.permissionGroupId !== defaultGroup?.id ? [groupName(invitation.permissionGroupId)] : []),
  ].join("・") || "なし";
  const invitedEmails = new Set(activeInvitations.flatMap((invitation) => invitation.targetEmail ? [invitation.targetEmail.trim().toLowerCase()] : []));
  const csvMembers = csv?.emails.filter((email) => memberEmails.has(email)) ?? [];
  const csvInvited = csv?.emails.filter((email) => !memberEmails.has(email) && invitedEmails.has(email)) ?? [];
  const csvSendableCount = (csv?.emails.length ?? 0) - csvMembers.length - csvInvited.length;
  const csvReady = csvSendableCount > 0;
  const normalizedInvitationQuery = invitationQuery.trim().toLocaleLowerCase("ja");
  const visibleInvitations = normalizedInvitationQuery
    ? activeInvitations.filter((invitation) => [invitationLabel(invitation), invitation.inviterName, invitationGroupsLabel(invitation)]
      .some((value) => value.toLocaleLowerCase("ja").includes(normalizedInvitationQuery)))
    : activeInvitations;
  const skippedMembers = createdBulk?.skipped.filter((item) => item.reason === "already_member").map((item) => item.email) ?? [];
  const skippedInvited = createdBulk?.skipped.filter((item) => item.reason === "already_invited").map((item) => item.email) ?? [];
  const sendsEmail = targetEmail.trim().length > 0;
  const submitLabel = inviteMethod === "csv"
    ? <><EnvelopeSimple size={16} aria-hidden="true" />{csvReady ? `${csvSendableCount}人に招待メールを送る` : "招待メールを送る"}</>
    : sendsEmail ? <><EnvelopeSimple size={16} aria-hidden="true" />招待メールを送る</> : <><LinkSimple size={16} aria-hidden="true" />招待リンクを作成</>;
  const done = created !== null || createdBulk !== null;
  return (
    <>
      <PageHeader title="メンバー" action={inviteButton} />
      {loadError && <LoadErrorNotice message={loadError} onRetry={() => void load()} />}
      <section className="section" aria-label="メンバー一覧">
        {members.length === 0 ? <EmptyState icon={<UsersThree size={24} />} label="メンバーなし" /> : <Surface padding={0} className="panel panel--clip">
          <table className="table table--stack circle-members-table">
            <thead><tr><th scope="col">名前</th><th scope="col">役割</th><th scope="col">権限グループ</th><th scope="col"><span className="vh">操作</span></th></tr></thead>
            <tbody>{members.map((member) => <tr key={member.id}>
              <td><span className="who"><Avatar name={member.displayName} src={member.avatarUrl} /><span className="who__text"><Text as="span" type="body" className="who__name">{member.displayName}</Text>{member.email && <Text as="span" type="supporting" className="who__sub">{member.email}</Text>}</span></span></td>
              <td>{member.role !== "member" ? <Tag tone={roleTagTone(member.role)}>{roleLabel(member.role)}</Tag> : <Text as="span" type="supporting">{roleLabel(member.role)}</Text>}</td>
              <td className="col-wide">{member.permissionGroupIds.length > 0 ? <span className="tags">{member.permissionGroupIds.map((id) => <Tag tone="outline" key={id}>{groupName(id)}</Tag>)}</span> : <Text as="span" type="supporting"><span className="cell__none">—</span></Text>}</td>
              <td className="col-end">{canManage && (member.role !== "owner" || circle.role === "owner") && <Button variant="ghost" size="sm" onClick={() => openMember(member)} aria-label={`${member.displayName}を編集`} title={`${member.displayName}を編集`}><PencilSimple size={16} aria-hidden="true" />編集</Button>}</td>
            </tr>)}</tbody>
          </table>
        </Surface>}
        {page.controls}
      </section>
      {canInvite && activeInvitations.length > 0 && <section className="section" aria-labelledby="invitations-title">
        <div className="section__head"><Heading level={2} id="invitations-title">招待中</Heading><span className="section__count num">{activeInvitations.length}</span></div>
        {activeInvitations.length >= INVITATION_FILTER_THRESHOLD && <span className="inline-search invitation-filter"><MagnifyingGlass size={16} aria-hidden="true" /><Input className="input" type="search" value={invitationQuery} onChange={(event) => setInvitationQuery(event.target.value)} placeholder="招待を検索" aria-label="招待を検索" /></span>}
        {invitationError && !invitationToRevoke && !invitationToResend && <Notice announce tone="danger">{invitationError}</Notice>}
        {visibleInvitations.length === 0
          ? <Text as="p" type="supporting" className="muted" role="status">「{invitationQuery.trim()}」に一致する招待はありません。</Text>
          : <Surface padding={0} className="panel panel--clip">{visibleInvitations.map((invitation) => {
            const label = invitationLabel(invitation);
            return <div key={invitation.id} className="row row--stack invitation-row">
              <AvatarIcon icon={invitation.targetEmail ? <EnvelopeSimple size={16} /> : <LinkSimple size={16} />} square={false} />
              <div className="row__main">
                <Text as="span" type="body"><span className="row__title">{label}{invitation.role !== "member" && <Tag tone={roleTagTone(invitation.role)}>{roleLabel(invitation.role)}</Tag>}</span></Text>
                <Text as="span" type="supporting"><span className="row__sub"><InvitationDelivery status={invitation.emailDeliveryStatus} /><span>権限グループ：{invitationGroupsLabel(invitation)}</span><span className="num">{invitation.expiresAt === null ? "無期限" : remainingLabel(invitation.expiresAt, now)}</span></span></Text>
              </div>
              <div className="row__end">
                {canResendInvitation(invitation) && <Button variant="ghost" size="sm" onClick={() => { setInvitationError(null); setInvitationToResend(invitation); }} disabled={busy} aria-label={`${label}へ招待メールを再送`}><ArrowClockwise size={16} aria-hidden="true" />再送</Button>}
                <Button variant="danger" size="sm" onClick={() => { setInvitationError(null); setInvitationToRevoke(invitation); }} disabled={busy} aria-label={`${label}への招待を取り消し`}>取り消し</Button>
              </div>
            </div>;
          })}</Surface>}
      </section>}
      {done ? <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title={created && created.targetEmail === null ? "招待リンクを作成しました" : "招待メールを送りました"} description={circle.name} footer={<Button onClick={() => setInviteOpen(false)}>完了</Button>}>
        {inviteError && <Notice announce tone="danger">{inviteError}</Notice>}
        {created && <>
          {created.targetEmail && <Notice announce tone="success">{created.targetEmail} に招待メールを送信しました。</Notice>}
          <div className="field">
            <span className="field__label">招待URL</span>
            <div className="copy-field"><code>{created.url}</code><Button variant="secondary" size="sm" onClick={() => void copyInvitationUrl(created.url, "招待URLをコピーしました。")}><Copy size={16} aria-hidden="true" />コピー</Button></div>
          </div>
          <span className="tags">
            <Tag tone="neutral">{roleLabel(role)}</Tag>
            {groupId && <Tag tone="outline">{groupName(groupId)}</Tag>}
            <Tag tone="outline">{EXPIRES_OPTIONS.find(([value]) => value === expiresHours)?.[1]}</Tag>
            <Tag tone="outline">{MAX_USES_OPTIONS.find(([value]) => value === maxUses)?.[1]}</Tag>
          </span>
        </>}
        {createdBulk && <>
          {createdBulk.count > 0
            ? <Notice announce tone="success">{createdBulk.count}人に招待メールを送信しました。</Notice>
            : <Notice announce>新しく送った招待はありません。</Notice>}
          {skippedMembers.length > 0 && <Notice>すでにメンバーの{skippedMembers.length}人には送っていません：{emailListLabel(skippedMembers)}</Notice>}
          {skippedInvited.length > 0 && <Notice>招待中の{skippedInvited.length}人には送っていません：{emailListLabel(skippedInvited)}</Notice>}
        </>}
      </Modal> : <FormModal open={inviteOpen} onClose={() => setInviteOpen(false)} title="メンバーを招待" description={circle.name} submitLabel={submitLabel} busy={busy} submitDisabled={inviteMethod === "csv" && !csvReady} onSubmit={() => void createInvitation()}>
        {inviteError && <Notice announce tone="danger">{inviteError}</Notice>}
        <Segments label="招待のしかた" block value={inviteMethod} onChange={(value) => setInviteMethod(value === "csv" ? "csv" : "single")} options={[
          { id: "single", label: "1人ずつ", icon: <EnvelopeSimple size={16} aria-hidden="true" /> },
          { id: "csv", label: "CSVで一括", icon: <FileCsv size={16} aria-hidden="true" /> },
        ]} />
        {inviteMethod === "single" ? (
          <Field label="メールアドレス" optional>
            <Input className="input" type="email" value={targetEmail} onChange={(event) => setTargetEmail(event.target.value)} placeholder="name@example.com" />
          </Field>
        ) : (
          <>
            <div className="field">
              <span className="field__label">CSVファイル</span>
              <div className="file-picker">
                <label className="btn btn--secondary"><UploadSimple size={16} aria-hidden="true" />ファイルを選ぶ<input className="vh" type="file" accept=".csv,text/csv" onChange={(event) => void readInvitationCsv(event)} /></label>
                {csv && <span className="who__text"><Text as="span" type="body" className="who__name">{csvFileName}</Text>{csv.emails.length > 0 ? <span className="status status--ok"><CheckCircle size={16} aria-hidden="true" />{csv.emails.length}件のメールアドレス</span> : <span className="status status--danger"><WarningCircle size={16} aria-hidden="true" />送信できるメールアドレスがありません</span>}</span>}
              </div>
              <span className="field__hint">email・メールアドレス列（見出しなしは1列目）</span>
              {csvError && <span className="field__error" role="alert">{csvError}</span>}
            </div>
            {csv && (csv.duplicateCount > 0 || (csv.emails.length > 0 && csvSendableCount < csv.emails.length)) && <Notice tone={csvReady ? "info" : "danger"}>
              {csv.duplicateCount > 0 && `同じメールアドレスの${csv.duplicateCount}行は1件にまとめました。`}
              {csv.emails.length > 0 && (csvReady
                ? csvSendableCount < csv.emails.length && `このうち${csvSendableCount}人に送ります。`
                : "すべて、すでにメンバーか招待中のため、送る相手がいません。")}
            </Notice>}
            {csvMembers.length > 0 && <Notice>すでにメンバーの{csvMembers.length}人には送りません：{emailListLabel(csvMembers)}</Notice>}
            {csvInvited.length > 0 && <Notice>招待中の{csvInvited.length}人には送りません：{emailListLabel(csvInvited)}</Notice>}
            {csv && csv.invalidRows.length > 0 && <Notice tone="danger">{invalidRowsLabel(csv.invalidRows)}はメールアドレスとして読めないため、送信先に含めていません。</Notice>}
          </>
        )}
        <div className="grid-2">
          <div className="field">
            <span className="field__label" id="invite-role-label">役割</span>
            <Segments label="役割" block value={role} onChange={(value) => setRole(value === "admin" ? "admin" : "member")} options={[{ id: "member", label: "メンバー" }, { id: "admin", label: "管理者" }]} />
          </div>
          <Field label="追加する権限グループ">
            <Select label="追加する権限グループ" value={groupId} onChange={setGroupId}>
              <option value="">追加しない</option>
              {extraGroups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="field">
          <span className="field__label">有効期限</span>
          <Segments label="有効期限" block value={optionId(expiresHours)} onChange={(value) => setExpiresHours(optionValue(value))} options={EXPIRES_OPTIONS.map(([value, label]) => ({ id: optionId(value), label }))} />
        </div>
        <div className="grid-2">
          <Field label="利用回数">
            <Select label="利用回数" value={optionId(maxUses)} onChange={value => setMaxUses(optionValue(value))}>
              {MAX_USES_OPTIONS.map(([value, label]) => <option key={label} value={optionId(value)}>{label}</option>)}
            </Select>
          </Field>
        </div>
      </FormModal>}
      <ConfirmModal open={Boolean(invitationToRevoke)} onClose={() => setInvitationToRevoke(null)} title={invitationToRevoke?.targetEmail ? `${invitationToRevoke.targetEmail}への招待を取り消しますか？` : "リンク共有の招待を取り消しますか？"} confirmLabel="取り消し" danger busy={busy} error={invitationError} onConfirm={() => { if (invitationToRevoke) void revokeInvitation(invitationToRevoke.id); }} />
      <ConfirmModal open={Boolean(invitationToResend)} onClose={() => setInvitationToResend(null)} title="招待メールを再送しますか？" confirmLabel="再送" busy={busy} error={invitationError} onConfirm={() => { if (invitationToResend) void resendInvitation(invitationToResend.id); }} />
      <FormModal open={Boolean(editMember)} onClose={() => setEditMember(null)} title={`${editMember?.displayName ?? "メンバー"}さんの役割と権限`} submitLabel="保存" busy={busy} onSubmit={() => void updateMember()}
        footerStart={<Button variant="danger" disabled={busy} onClick={() => { setMemberError(null); setRemoveConfirmOpen(true); }}>サークルから外す</Button>}>
        {memberError && <Notice announce tone="danger">{memberError}</Notice>}
        <div className="field">
          <span className="field__label">役割</span>
          <Segments label="役割" block value={memberRole} onChange={(value) => { if (value === "member" || value === "admin" || value === "owner") setMemberRole(value); }} options={[{ id: "member", label: "メンバー" }, { id: "admin", label: "管理者" }, ...(circle.role === "owner" ? [{ id: "owner", label: "オーナー" }] : [])]} />
          <span className="field__hint">オーナー・管理者には、権限グループにかかわらず役割の権限が適用されます。</span>
        </div>
        {groups.length > 0 && <fieldset className="field">
          <legend className="field__label">権限グループ</legend>
          <div>{groups.map((group) => <Checkbox  key={group.id}  checked={memberGroups.includes(group.id)} onChange={(event) => setMemberGroups(event.target.checked ? [...memberGroups, group.id] : memberGroups.filter((id) => id !== group.id))}><span className="check__text"><span className="check__name">{group.name}{group.default && <Tag tone="outline">標準</Tag>}</span><span className="check__sub">{groupSummary(group)}</span></span></Checkbox>)}</div>
        </fieldset>}
      </FormModal>
      <ConfirmModal open={removeConfirmOpen} onClose={() => setRemoveConfirmOpen(false)} title={`${editMember?.displayName ?? "メンバー"}さんをサークルから外しますか？`} confirmLabel="外す" danger busy={busy} onConfirm={() => void removeMember()}>
        <ul className="impacts">
          <li><UsersThree size={16} aria-hidden="true" /><span>このサークルの作品・リンク・バナー・更新履歴・クリップを使えなくなります。</span></li>
          <li><LinkSimple size={16} aria-hidden="true" /><span>この人宛ての招待も無効になります。再参加には新しい招待が必要です。</span></li>
        </ul>
      </ConfirmModal>
    </>
  );
}
