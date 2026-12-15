import { Text } from '@astryxdesign/core/Text';
import { Surface, Tag, Input, SavingIndicator, Switch } from '@service-arito/ui';
import { CloudCheck, Desktop, DeviceMobile, Key, LinkBreak, PencilSimple, Plus } from "@phosphor-icons/react";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { AvatarIcon } from "@service-arito/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { EmailCodePasskeyReviewNotice } from "../../components/email-code-passkey-review";
import { ProviderIcon } from "../../components/provider-icon";
import { Button, ConfirmModal, Field, FormModal, Notice, PageHeader, Section } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { oauthProviders, providerNames, type OAuthProviderName } from "../../lib/auth-methods";
import { useAuthProviders } from "../../lib/auth-providers";
import { formatDate, formatDay, relativeTime } from "../../lib/format";
import { passkeyErrorMessage } from "../../lib/passkey-errors";
import { canAddPasskeyWithEmailCode, reauthenticateSensitiveAction, reauthenticationDeviceNotice, sendPasskeyAddEmailCode, verifyPasskeyAddEmailCode } from "../../lib/sensitive-action";
import { applyTheme } from "../../lib/theme";
import type { AccountSnapshot } from "../../lib/types";

const linkErrorLabels: Record<string, string> = {
  cancelled: "外部アカウントの連携がキャンセルされました。",
  IDENTITY_ALREADY_LINKED: "この外部アカウントは、別のaritoアカウントに連携済みです。",
  PROVIDER_ALREADY_LINKED: "このサービスには、別の外部アカウントを連携済みです。解除してから連携し直してください。",
  VERIFIED_EMAIL_REQUIRED: "外部サービスで確認済みのメールアドレスが必要です。外部サービス側でメールアドレスを確認してから、もう一度お試しください。",
  AUTHENTICATION_REQUIRED: "連携を始めたときと別のアカウントでログインしています。もう一度連携してください。",
  OAUTH_FLOW_EXPIRED: "連携の有効時間が切れました。もう一度お試しください。",
  OAUTH_PROVIDER_ERROR: "外部サービスとの通信に失敗しました。しばらくしてからもう一度お試しください。",
  OAUTH_NOT_CONFIGURED: "この外部サービスとの連携はまだ使えません。",
  OAUTH_FAILED: "外部アカウントを連携できませんでした。",
};

function isOAuthProviderName(value: string): value is OAuthProviderName {
  return (oauthProviders as readonly string[]).includes(value);
}

function spaced(text: string): string {
  return /[A-Za-z0-9)]$/u.test(text) ? `${text} ` : text;
}

function authenticationMethodLabel(method: NonNullable<AccountSnapshot["sessions"][number]["authenticationMethod"]>): string {
  return method === "passkey" ? "パスキー" : method === "email" ? "メールリンク" : providerNames[method];
}

function isMobileDevice(userAgent: string): boolean {
  return /iPhone|iPad|iPod|Android|Mobile/i.test(userAgent);
}

export function AccountSecurityPage() {
  const { snapshot, refresh } = useAccount();
  const [loginNotice, setLoginNotice] = useState(snapshot.user.loginNotice);
  const [noticeBusy, setNoticeBusy] = useState(false);
  useEffect(() => { setLoginNotice(snapshot.user.loginNotice); }, [snapshot.user.loginNotice]);
  const [addOpen, setAddOpen] = useState(false);
  const [passkeyName, setPasskeyName] = useState("");
  const [useEmailCode, setUseEmailCode] = useState(false);
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [emailCode, setEmailCode] = useState("");
  const [passkeyToDelete, setPasskeyToDelete] = useState<AccountSnapshot["passkeys"][number] | null>(null);
  const [passkeyToRename, setPasskeyToRename] = useState<AccountSnapshot["passkeys"][number] | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const [sessionToRevoke, setSessionToRevoke] = useState<AccountSnapshot["sessions"][number] | null>(null);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<OAuthProviderName | null>(null);
  const { providers, providerError } = useAuthProviders();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const linkResultShown = useRef(false);

  useEffect(() => {
    const linked = search.get("linked");
    const linkError = search.get("link_error");
    if (linked === null && linkError === null) return;
    if (!linkResultShown.current) {
      linkResultShown.current = true;
      if (linked !== null && isOAuthProviderName(linked)) showToast(`${spaced(providerNames[linked])}と連携しました。`);
      if (linkError !== null) showToast(linkErrorLabels[linkError] ?? "外部アカウントを連携できませんでした。", "info");
    }
    setSearch((current) => {
      const cleaned = new URLSearchParams(current);
      cleaned.delete("linked");
      cleaned.delete("link_error");
      return cleaned;
    }, { replace: true });
  }, [search, setSearch, showToast]);

  const emailCodeAvailable = canAddPasskeyWithEmailCode(snapshot);
  const deviceNotice = reauthenticationDeviceNotice(snapshot);
  const openAdd = useCallback(() => {
    setDialogError(null); setPasskeyName(""); setEmailCode(""); setEmailCodeSent(false);
    setUseEmailCode(emailCodeAvailable); setAddOpen(true);
  }, [emailCodeAvailable]);
  const addRequested = search.get("add") === "passkey";
  useEffect(() => {
    if (!addRequested) return;
    openAdd();
    setSearch((current) => {
      const cleaned = new URLSearchParams(current);
      cleaned.delete("add");
      return cleaned;
    }, { replace: true });
  }, [addRequested, openAdd, setSearch]);
  async function createPasskey(authorization: string) {
    const options = await api<PublicKeyCredentialCreationOptionsJSON>(
      "/account/me/passkeys/options",
      { method: "POST", ...jsonBody({ authorization }) },
    );
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
    const credential = await navigator.credentials.create({ publicKey });
    if (!(credential instanceof PublicKeyCredential)) {
      throw new DOMException("パスキーの操作が完了しませんでした。", "NotAllowedError");
    }
    const response = credential.toJSON();
    const name = passkeyName.trim();
    await api("/account/me/passkeys", { method: "POST", ...jsonBody(name === "" ? { response } : { name, response }) });
    await refresh(); setAddOpen(false); setPasskeyName(""); showToast("パスキーを追加しました。");
  }
  async function addPasskey() {
    setBusy(true); setDialogError(null);
    try {
      if (!useEmailCode) await createPasskey(await reauthenticateSensitiveAction("passkey_add"));
      else if (!emailCodeSent) { await sendPasskeyAddEmailCode(); setEmailCodeSent(true); setEmailCode(""); }
      else await createPasskey(await verifyPasskeyAddEmailCode(emailCode));
    } catch (caught) { setDialogError(passkeyErrorMessage(caught)); } finally { setBusy(false); }
  }
  async function resendEmailCode() {
    setBusy(true); setDialogError(null);
    try { await sendPasskeyAddEmailCode(); setEmailCode(""); showToast("確認コードを送り直しました。", "info"); }
    catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function removePasskey(id: string) {
    setBusy(true); setDialogError(null);
    try { const authorization = await reauthenticateSensitiveAction("passkey_delete"); await api(`/account/me/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", ...jsonBody({ authorization }) }); await refresh(); setPasskeyToDelete(null); showToast("パスキーを削除しました。"); }
    catch (caught) { setDialogError(passkeyErrorMessage(caught)); } finally { setBusy(false); }
  }
  function openRename(passkey: AccountSnapshot["passkeys"][number]) {
    setDialogError(null); setRenameValue(passkey.name); setPasskeyToRename(passkey);
  }
  async function renamePasskey() {
    if (!passkeyToRename) return;
    const name = renameValue.trim();
    if (name === "") { setDialogError("パスキー名を入力してください。"); return; }
    setBusy(true); setDialogError(null);
    try {
      await api(`/account/me/passkeys/${encodeURIComponent(passkeyToRename.id)}`, { method: "PATCH", ...jsonBody({ name }) });
      await refresh(); setPasskeyToRename(null); showToast("パスキーの名前を変更しました。");
    } catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function unlink(provider: OAuthProviderName) {
    setBusy(true); setDialogError(null);
    try { const authorization = await reauthenticateSensitiveAction("identity_unlink"); await api(`/account/me/identities/${provider}`, { method: "DELETE", ...jsonBody({ authorization }) }); await refresh(); setUnlinkTarget(null); showToast("連携を解除しました。"); }
    catch (caught) { setDialogError(passkeyErrorMessage(caught)); } finally { setBusy(false); }
  }
  async function link(provider: OAuthProviderName) {
    setBusy(true); setIdentityError(null);
    try {
      const authorization = await reauthenticateSensitiveAction("identity_link");
      const result = await api<{ redirectTo: string }>(`/account/me/identities/${provider}/link`, {
        method: "POST",
        ...jsonBody({ authorization }),
      });
      window.location.assign(result.redirectTo);
    } catch (caught) { setIdentityError(passkeyErrorMessage(caught)); setBusy(false); }
  }
  async function revokeSession(id: string) {
    setBusy(true); setDialogError(null);
    try { await api(`/account/me/sessions/${id}`, { method: "DELETE" }); await refresh(); setSessionToRevoke(null); showToast("ログアウトしました。"); }
    catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function revokeOthers() {
    setBusy(true); setDialogError(null);
    try { await api("/account/me/sessions/revoke-others", { method: "POST" }); await refresh(); setRevokeOthersOpen(false); showToast("ほかの端末をログアウトしました。"); }
    catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }
  const otherSessionCount = snapshot.sessions.filter((session) => !session.current).length;
  async function revokeAll() {
    setBusy(true); setDialogError(null);
    try {
      await api("/account/me/revoke-all-access", { method: "POST" });
      applyTheme("system");
      showToast("すべての端末からログアウトし、アプリへの許可を取り消しました。"); navigate("/login", { replace: true });
    } catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function changeLoginNotice(next: boolean) {
    const previous = loginNotice;
    setLoginNotice(next);
    setNoticeBusy(true);
    try {
      await api("/account/me", { method: "PATCH", ...jsonBody({ loginNotice: next }) });
      showToast(next ? "新しいブラウザのログイン通知をオンにしました。" : "新しいブラウザのログイン通知をオフにしました。");
    } catch (caught) {
      setLoginNotice(previous);
      showToast(errorMessage(caught), "danger");
    } finally {
      setNoticeBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="ログインとセキュリティ" />
      <Section title="パスキー" action={<Button variant="secondary" size="sm" onClick={openAdd}><Plus size={16} aria-hidden="true" />パスキーを追加</Button>}>
        <EmailCodePasskeyReviewNotice linkToSecurity={false} />
        <Surface padding={0} className="panel panel--clip">{snapshot.passkeys.map((passkey) => {
          const lastPasskey = snapshot.passkeys.length === 1;
          return <div key={passkey.id} className="row row--stack">
            <AvatarIcon icon={<Key size={16} />} square={false} />
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">{passkey.name}{passkey.backedUp && <span className="status status--ok"><CloudCheck size={16} aria-hidden="true" />同期済み</span>}{passkey.addedWithEmailCode && <Tag tone="warning">メールの確認コードで追加</Tag>}</span></Text>
              <Text as="span" type="supporting"><span className="row__sub">{[`${formatDay(passkey.createdAt)}に${passkey.createdOn === null ? "追加" : `${spaced(passkey.createdOn)}で作成`}`, passkey.lastUsedAt === null ? "まだ使われていません" : `最終使用 ${relativeTime(passkey.lastUsedAt)}`].join("・")}</span></Text>
            </div>
            <div className="row__end">
              <Button variant="ghost" size="sm" onClick={() => openRename(passkey)} disabled={busy} aria-label={`${passkey.name}の名前を変更`}><PencilSimple size={16} aria-hidden="true" />名前を変更</Button>
              <Button variant="danger" size="sm" onClick={() => { setDialogError(null); setPasskeyToDelete(passkey); }} disabled={busy || lastPasskey} aria-label={lastPasskey ? `${passkey.name}は最後のパスキーのため削除できません` : `${passkey.name}を削除`}>削除</Button>
            </div>
          </div>;
        })}</Surface>
      </Section>
      <Section title="ログイン通知">
        <Surface padding={0} className="panel">
          <div className="row">
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">新しいブラウザのログイン</span></Text>
              <Text as="span" type="supporting"><span className="row__sub">メールで知らせる</span></Text>
            </div>
            <div className="row__end">
              {noticeBusy && <SavingIndicator />}
              <Switch label="新しいブラウザのログインをメールで知らせる" isLabelHidden value={loginNotice} isDisabled={noticeBusy} onChange={(value) => void changeLoginNotice(value)} />
            </div>
          </div>
        </Surface>
      </Section>
      <Section title="外部アカウント">
        {(identityError || providerError) && <Notice announce tone="danger">{identityError ?? providerError}</Notice>}
        <Surface padding={0} className="panel panel--clip">{oauthProviders.map((provider) => {
          const identity = snapshot.identities.find((item) => item.provider === provider);
          const unavailable = !identity && providers !== null && providers[provider] !== true;
          return <div key={provider} className="row">
            <span className="av av--icon provider-mark" aria-hidden="true"><ProviderIcon provider={provider} /></span>
            <span className="row__main"><Text as="span" type="body"><span className="row__title">{providerNames[provider]}</span></Text>{identity && <Text as="span" type="supporting"><span className="row__sub">{identity.email}</span></Text>}</span>
            <span className="row__end provider-row__end">
              {identity
                ? <Button variant="danger" size="sm" onClick={() => { setDialogError(null); setUnlinkTarget(provider); }} disabled={busy} aria-label={`${spaced(providerNames[provider])}との連携を解除`}>解除</Button>
                : unavailable
                  ? <Tag tone="neutral">準備中</Tag>
                  : <Button variant="secondary" size="sm" onClick={() => void link(provider)} disabled={busy || providers?.[provider] !== true} aria-label={`${spaced(providerNames[provider])}と連携`}>連携</Button>}
            </span>
          </div>;
        })}</Surface>
      </Section>
      <Section title="ログイン中の端末" action={<><Button variant="secondary" size="sm" onClick={() => { setDialogError(null); setRevokeOthersOpen(true); }} disabled={busy || otherSessionCount === 0}>ほかの端末をログアウト</Button><Button variant="danger" size="sm" onClick={() => { setDialogError(null); setRevokeAllOpen(true); }} disabled={busy}>すべての端末をログアウト</Button></>}>
        <Surface padding={0} className="panel panel--clip">{snapshot.sessions.map((session) => {
          const Icon = isMobileDevice(session.userAgent) ? DeviceMobile : Desktop;
          return <div key={session.id} className="row row--stack">
            <AvatarIcon icon={<Icon size={16} />} square={false} />
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">{session.deviceName}{session.current && <Tag tone="accent">この端末</Tag>}</span></Text>
              <Text as="span" type="supporting"><span className="row__sub">{[`${session.browser}・${formatDate(session.createdAt)}に${session.authenticationMethod === null ? "" : `${spaced(authenticationMethodLabel(session.authenticationMethod))}で`}ログイン`, ...(session.current ? [] : [session.country, `最終利用 ${relativeTime(session.lastUsedAt)}`])].filter(Boolean).join("・")}</span></Text>
            </div>
            {!session.current && <div className="row__end"><Button variant="secondary" size="sm" onClick={() => { setDialogError(null); setSessionToRevoke(session); }} disabled={busy} aria-label={`${session.deviceName}をログアウト`}>ログアウト</Button></div>}
          </div>;
        })}</Surface>
      </Section>
      <FormModal open={addOpen} onClose={() => setAddOpen(false)} title="パスキーを追加" submitLabel={useEmailCode && !emailCodeSent ? "確認コードを送る" : "パスキーを作成"} busy={busy} onSubmit={() => void addPasskey()}
        footerStart={useEmailCode && emailCodeSent ? <Button variant="ghost" disabled={busy} onClick={() => void resendEmailCode()}>コードを送り直す</Button> : undefined}>
        <Field label="パスキー名" optional hint="空欄なら端末とブラウザーの名前"><Input className="input" maxLength={80} value={passkeyName} onChange={(event) => setPasskeyName(event.target.value)} placeholder="例：仕事用 Mac" /></Field>
        {useEmailCode && emailCodeSent && <Field label="確認コード"><Input className="input" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={emailCode} onChange={(event) => setEmailCode(event.target.value.replace(/\D/gu, ""))} /></Field>}
        {dialogError
          ? <Notice announce tone="danger">{dialogError}</Notice>
          : <Notice icon={<Key size={20} aria-hidden="true" />}>{useEmailCode
            ? emailCodeSent
              ? "確認コードで本人確認したあと、この端末で新しいパスキーを作ります。"
              : "この端末ではパスキーを使わずにログインしたため、ログインから30分以内は、登録済みのパスキーの代わりに、メールに届く確認コードで本人確認できます。別の端末は要りません。"
            : deviceNotice ?? "まず登録済みのパスキーで本人確認し、続いて新しいパスキーを作ります。"}</Notice>}
        {emailCodeAvailable && <div><Button variant="ghost" size="sm" onClick={() => { setDialogError(null); setEmailCodeSent(false); setEmailCode(""); setUseEmailCode(!useEmailCode); }}>{useEmailCode ? "登録済みのパスキーで本人確認する" : "メールの確認コードで本人確認する"}</Button></div>}
      </FormModal>
      <ConfirmModal open={Boolean(passkeyToDelete)} onClose={() => setPasskeyToDelete(null)} title={`${passkeyToDelete?.name ?? "パスキー"}を削除しますか？`} confirmLabel="削除" danger busy={busy} error={dialogError} onConfirm={() => { if (passkeyToDelete) void removePasskey(passkeyToDelete.id); }}>
        {!dialogError && deviceNotice && <Notice icon={<Key size={20} aria-hidden="true" />}>{deviceNotice}</Notice>}
      </ConfirmModal>
      <FormModal open={Boolean(passkeyToRename)} onClose={() => setPasskeyToRename(null)} title="パスキーの名前を変更" submitLabel="保存" busy={busy} onSubmit={() => void renamePasskey()}>
        {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
        <Field label="パスキー名"><Input className="input" required maxLength={80} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} placeholder="例：iPhone（iCloud キーチェーン）" /></Field>
      </FormModal>
      <ConfirmModal open={unlinkTarget !== null} onClose={() => setUnlinkTarget(null)} title={unlinkTarget ? `${spaced(providerNames[unlinkTarget])}との連携を解除しますか？` : "連携を解除しますか？"} confirmLabel="解除する" danger busy={busy} error={dialogError} onConfirm={() => { if (unlinkTarget) void unlink(unlinkTarget); }}>
        {unlinkTarget && <ul className="impacts"><li><LinkBreak size={16} aria-hidden="true" /><span>{spaced(providerNames[unlinkTarget])}でログインできなくなります。</span></li></ul>}
      </ConfirmModal>
      <ConfirmModal open={Boolean(sessionToRevoke)} onClose={() => setSessionToRevoke(null)} title={`${sessionToRevoke?.deviceName ?? "この端末"}をログアウトしますか？`} confirmLabel="ログアウト" busy={busy} error={dialogError} onConfirm={() => { if (sessionToRevoke) void revokeSession(sessionToRevoke.id); }} />
      <ConfirmModal open={revokeOthersOpen} onClose={() => setRevokeOthersOpen(false)} title="ほかの端末をログアウトしますか？" confirmLabel="ログアウト" busy={busy} error={dialogError} onConfirm={() => void revokeOthers()} />
      <ConfirmModal open={revokeAllOpen} onClose={() => setRevokeAllOpen(false)} title="すべての端末からログアウトしますか？" confirmLabel="ログアウト" danger busy={busy} error={dialogError} onConfirm={() => void revokeAll()}>
        <ul className="impacts"><li><LinkBreak size={16} aria-hidden="true" /><span>この端末も含めてログアウトし、アプリへの許可も取り消します。利用を続けるには再連携が必要です。</span></li><li><Key size={16} aria-hidden="true" /><span>サークルの API 連携のシークレットキーは無効になりません。</span></li></ul>
      </ConfirmModal>
    </>
  );
}
