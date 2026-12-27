import { EXPLICIT_OVERVIEW_PATH } from "../../../shared/account-types";
import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { Surface } from '@service-arito/ui';
import { CalendarBlank, Check, EnvelopeSimple, SignOut, UserPlus } from "@phosphor-icons/react";
import { startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Avatar, Button, LoadingScreen, Notice } from "../../components/ui";

import { AuthErrorState, AuthLayout } from "../../components/auth-layout";
import { PasskeyAuthButton, ProviderAuthButton } from "../../components/auth-method-button";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import { oauthProviders } from "../../lib/auth-methods";
import { useAuthProviders } from "../../lib/auth-providers";
import { formatDate, roleLabel } from "../../lib/format";
import { passkeyErrorMessage } from "../../lib/passkey-errors";
import { ADMIN_ROLE_SUMMARY } from "../../../shared/permission-summary";

type InvitationGrantGroup = { id: string; name: string; description: string; isDefault: boolean; summary: string[] };

type InvitationPreview = {
  circle: { id: string; name: string; iconUrl: string | null } | null;
  inviterName: string | null;
  role: "admin" | "member" | null;
  permissionGroup: { id: string; name: string | null } | null;
  grantGroups: InvitationGrantGroup[];
  targetEmail: string | null;
  viewerEmail: string | null;
  allowedEmailDomains: string[];
  expiresAt: number | null;
  remainingUses: number | null;
  authenticated: boolean;
  alreadyMember: boolean;
  canAccept: boolean;
  unavailableReason: string | null;
};

const askForNewInvitation = "参加するには、招待した人に新しい招待を送ってもらってください。";

const closedReasonLabels: Record<string, string> = {
  revoked: `この招待は無効になっています。${askForNewInvitation}`,
  expired: `この招待は有効期限が切れています。${askForNewInvitation}`,
  used: `この招待はすでに使われています。${askForNewInvitation}`,
  usage_limit_reached: `この招待は利用できる回数の上限に達しています。${askForNewInvitation}`,
  created_before_departure: `このサークルから抜けたあとは、以前の招待では参加できません。${askForNewInvitation}`,
};

const reasonLabels: Record<string, string> = {
  email_domain_mismatch: "ログイン中のメールアドレスは、このサークルの参加条件に一致しません。",
  seat_limit_reached: "サークルの席数上限に達しているため、いまは参加できません。招待した人に連絡してください。",
  already_member: "すでにこのサークルへ参加しています。",
};

function loadErrorMessage(caught: unknown): string {
  if (caught instanceof ApiClientError && caught.code === "INVITATION_NOT_FOUND") {
    return "招待が見つかりません。URL が途中で切れていないか確認してください。招待メールを送り直してもらった場合は、いちばん新しいメールのリンクを開いてください。";
  }
  return errorMessage(caught);
}

export function InvitationPage({ pending = false }: { pending?: boolean }) {
  const { token = "" } = useParams();
  const invitationPath = pending ? "/invitations/pending" : `/invitations/${encodeURIComponent(token)}`;
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadErrorCode, setLoadErrorCode] = useState<string | null>(null);
  const navigate = useNavigate();
  const { providers, providerError } = useAuthProviders();
  async function load() {
    try { setPreview(await api<InvitationPreview>(invitationPath)); setError(null); }
    catch (caught) { setPreview(null); setLoadErrorCode(caught instanceof ApiClientError ? caught.code : null); setError(loadErrorMessage(caught)); }
  }
  useEffect(() => { void load(); }, [invitationPath]);
  async function loginWithPasskey() {
    setBusy(true); setError(null);
    try { const options = await api<PublicKeyCredentialRequestOptionsJSON>("/auth/passkey/login/options"); const response = await startAuthentication({ optionsJSON: options }); const result = await api<{ restorationRequired?: boolean; redirectTo: string }>("/auth/passkey/login/verify", { method: "POST", ...jsonBody(response) }); if (result.restorationRequired) { navigate(`${result.redirectTo}?next=${encodeURIComponent(`/invite/${encodeURIComponent(token)}`)}`, { replace: true }); return; } await load(); }
    catch (caught) { setError(passkeyErrorMessage(caught)); } finally { setBusy(false); }
  }
  async function accept() {
    setBusy(true); setError(null);
    try {
      const result = await api<{ circleId: string }>(`${invitationPath}/accept`, { method: "POST" });
      let state: { joinedCircle: true } | undefined;
      try {
        sessionStorage.setItem("releasekit.joinedCircle", result.circleId);
      } catch {
        state = { joinedCircle: true };
      }
      navigate(`/app/circles/${result.circleId}`, { replace: true, state });
    } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function logoutAndContinue(next: "login" | "register") {
    setBusy(true); setError(null);
    try {
      await api<{ loggedOut: boolean }>("/auth/logout", { method: "POST", ...jsonBody({ scope: "all" }) });
      if (next === "register") { navigate(`/register?invitation=${encodeURIComponent(token)}`); return; }
      await load();
    } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function logoutFromPending() {
    setBusy(true); setError(null);
    try { await api<{ loggedOut: boolean }>("/auth/logout", { method: "POST", ...jsonBody({ scope: "all" }) }); navigate("/login", { replace: true }); }
    catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  if (!preview && !error) return <LoadingScreen label="招待を確認しています" />;
  if (!preview) {
    return (
      <AuthErrorState title="続けられませんでした" message={error ?? ""}>
        {loadErrorCode === "INVITATION_REPLACED"
          ? <ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink>
          : <><ActionLink size={"lg"} block={true} to="/login">ログイン</ActionLink><ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink></>}
      </AuthErrorState>
    );
  }
  const closedReason = preview.unavailableReason && !preview.alreadyMember ? closedReasonLabels[preview.unavailableReason] : undefined;
  if (!preview.circle || !preview.role || !preview.inviterName) {
    return (
      <AuthLayout>
        <Heading level={1}>この招待は使えません</Heading>
        {(error || providerError) && <Notice announce tone="danger">{error ?? providerError}</Notice>}
        <Notice tone="danger">{closedReason ?? "この招待は利用できません。"}</Notice>
        <ActionLink variant={"secondary"} size={"lg"} block={true} to={preview.authenticated ? EXPLICIT_OVERVIEW_PATH : "/"}>{preview.authenticated ? "概要を開く" : "トップへ戻る"}</ActionLink>
      </AuthLayout>
    );
  }
  const emailMismatch = preview.unavailableReason === "email_mismatch";
  const domainMismatch = preview.unavailableReason === "email_domain_mismatch";
  const abilities = [...new Set(preview.grantGroups.flatMap((group) => group.summary))];
  return (
    <AuthLayout>
      <Heading level={1}>{preview.inviterName}さんからの招待</Heading>
      <Surface padding={0} className="panel auth-invite">
        <Avatar name={preview.circle.name} src={preview.circle.iconUrl} size="lg" square />
        <p className="auth-invite__name">{preview.circle.name}</p>
        <ul className="tags auth-tags" aria-label="招待の内容">
          <li className="tag">{roleLabel(preview.role)}</li>
          {preview.role !== "admin" && preview.grantGroups.map((group) => <li key={group.id} className="tag tag--outline">{group.name}</li>)}
          <li className="tag tag--outline"><CalendarBlank size={14} aria-hidden="true" />{preview.expiresAt === null ? "無期限" : `${formatDate(preview.expiresAt)}まで`}</li>
          {preview.targetEmail && <li className="tag tag--outline"><EnvelopeSimple size={14} aria-hidden="true" />{preview.targetEmail}</li>}
        </ul>
      </Surface>
      {!closedReason && !preview.alreadyMember && (
        <section className="auth-abilities" aria-labelledby="invite-grant-title">
          <Heading level={2} id="invite-grant-title">参加するとできること</Heading>
          {preview.role === "admin" ? (
            <p className="auth-text">{ADMIN_ROLE_SUMMARY}</p>
          ) : abilities.length === 0 ? (
            <p className="auth-text">権限グループが割り当てられるまで、できる操作はありません。</p>
          ) : (
            <ul className="stack">
              {abilities.map((ability) => <li key={ability} className="status"><Check size={16} aria-hidden="true" />{ability}</li>)}
            </ul>
          )}
        </section>
      )}
      {(error || providerError) && <Notice announce tone="danger">{error ?? providerError}</Notice>}
      {closedReason && <Notice tone="danger">{closedReason}</Notice>}
      {emailMismatch && (
        <Notice tone="danger">
          この招待は {preview.targetEmail} 宛てです。いまログインしている {preview.viewerEmail} では参加できません。
          招待されたアドレスでログインし直すか、いまのアドレスで参加したいときは、{preview.inviterName}さんにこのアドレス宛てに招待を送り直してもらってください。
        </Notice>
      )}
      {preview.unavailableReason && !closedReason && !emailMismatch && (
        <Notice tone={preview.alreadyMember ? "info" : "danger"}>{reasonLabels[preview.unavailableReason] ?? "この招待は利用できません。"}</Notice>
      )}
      {preview.alreadyMember ? (
        <ActionLink size={"lg"} block={true} to={`/app/circles/${preview.circle.id}`}>サークルを開く</ActionLink>
      ) : closedReason ? (
        <ActionLink variant={"secondary"} size={"lg"} block={true} to={preview.authenticated ? EXPLICIT_OVERVIEW_PATH : "/"}>{preview.authenticated ? "概要を開く" : "トップへ戻る"}</ActionLink>
      ) : (emailMismatch || domainMismatch) ? (
        pending ? (
          <div className="stack">
            <Button variant="secondary" size="lg" block busy={busy} onClick={() => void logoutFromPending()}><SignOut size={18} aria-hidden="true" />ログアウト</Button>
            <p className="auth-text">ログアウトしたあと、招待メールのリンクをもう一度開き、招待されたアドレスでログインまたは登録してください。</p>
          </div>
        ) : (
          <div className="stack">
            <Button size="lg" block busy={busy} onClick={() => void logoutAndContinue("login")}><SignOut size={18} aria-hidden="true" />ログアウトして、招待されたアドレスでログイン</Button>
            <Button variant="secondary" size="lg" block busy={busy} onClick={() => void logoutAndContinue("register")}><UserPlus size={18} aria-hidden="true" />ログアウトして、招待されたアドレスで登録</Button>
          </div>
        )
      ) : preview.authenticated ? (
        <Button size="lg" block busy={busy} disabled={!preview.canAccept} onClick={() => void accept()}>招待を受けて参加</Button>
      ) : (
        <>
          <ActionLink size={"lg"} block={true} to={`/register?invitation=${encodeURIComponent(token)}`}>
            <UserPlus size={18} aria-hidden="true" />アカウントを作成して参加
          </ActionLink>
          <p className="or">または</p>
          <div className="stack">
            <PasskeyAuthButton verb="でログイン" featured={false} busy={busy} onClick={() => void loginWithPasskey()} />
            {oauthProviders.map((provider) => <ProviderAuthButton key={provider} provider={provider} providers={providers} params={{ invitation: token }} verb="でログイン" featured={false} />)}
          </div>
        </>
      )}
    </AuthLayout>
  );
}
