import { DEFAULT_HOME_SERVICES, type DefaultHomeService } from "../../../shared/account-types";
import { Text } from '@astryxdesign/core/Text';
import { Input, SavingIndicator, Surface, Switch, UploadProgress } from '@service-arito/ui';
import { ArrowCounterClockwise, Camera, SealCheck, SignOut, Trash } from "@phosphor-icons/react";
import { useUnsavedChanges } from "@service-arito/ui";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Avatar, Button, Field, FormModal, Modal, Notice, PageHeader, Section, Select } from "../../components/ui";
import { ImageUpload, useStagedImage } from "../../components/image-upload";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { ReauthenticationNotice } from "../../components/reauthentication-notice";
import { reauthenticateSensitiveAction } from "../../lib/sensitive-action";

const homeLabels: Record<DefaultHomeService, string> = {
  account: "概要", li1: "リンク", banner: "バナー", logset: "更新履歴", clip: "エラー監視",
};

type DeletionImpact = {
  blockers: Array<{ id: string; name: string }>;
};

export function AccountProfilePage() {
  const { snapshot, refresh, patchUser } = useAccount();
  const [displayName, setDisplayName] = useState(snapshot.user.displayName);
  const [defaultHomeService, setDefaultHomeService] = useState(snapshot.user.defaultHomeService);
  const [homeBusy, setHomeBusy] = useState(false);
  useEffect(() => { setDefaultHomeService(snapshot.user.defaultHomeService); }, [snapshot.user.defaultHomeService]);
  const [developerMode, setDeveloperMode] = useState(snapshot.user.developerMode);
  const [developerModeBusy, setDeveloperModeBusy] = useState(false);
  useEffect(() => { setDeveloperMode(snapshot.user.developerMode); }, [snapshot.user.developerMode]);
  const [newEmail, setNewEmail] = useState("");
  const [savedProfile, setSavedProfile] = useState({ displayName: snapshot.user.displayName });
  const stagedAvatar = useStagedImage();
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const avatarChanged = stagedAvatar.image !== null || removeAvatar;
  useUnsavedChanges(displayName !== savedProfile.displayName || avatarChanged || newEmail !== "");
  const [busy, setBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<unknown>(null);
  const [deletionCheckError, setDeletionCheckError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<unknown>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [deletionImpact, setDeletionImpact] = useState<DeletionImpact | null>(null);
  const navigate = useNavigate();
  const { showToast } = useToast();

  async function saveProfile(event: FormEvent) {
    event.preventDefault(); setProfileError(null);
    if (displayName.trim() === "") { setProfileError("表示名を入力してください。空白だけの名前は使えません。"); return; }
    setBusy(true);
    let imageSaved = false;
    try {
      if (stagedAvatar.image) {
        const image = stagedAvatar.image;
        await api("/account/me/avatar", { method: "PUT", headers: { "Content-Type": image.type }, body: image });
        imageSaved = true;
      } else if (removeAvatar) {
        await api("/account/me/avatar", { method: "DELETE" });
        setRemoveAvatar(false);
      }
      if (displayName !== savedProfile.displayName) {
        await api("/account/me", { method: "PATCH", ...jsonBody({ displayName }) });
        patchUser({ displayName });
        setSavedProfile({ displayName });
      }
      showToast("保存しました。");
    } catch (caught) { setProfileError(errorMessage(caught)); } finally {
      if (imageSaved) {
        await refresh();
        stagedAvatar.clear();
      } else {
        void refresh();
      }
      setBusy(false);
    }
  }
  async function requestEmailChange() {
    setEmailError(null);
    if (newEmail.trim().toLowerCase() === snapshot.user.email.toLowerCase()) { setEmailError("現在と同じメールアドレスです。別のアドレスを入力してください。"); return; }
    setBusy(true);
    try {
      const authorization = await reauthenticateSensitiveAction("email_change");
      await api("/account/me/email-change", {
        method: "POST",
        ...jsonBody({ email: newEmail, authorization }),
      });
      showToast(`${newEmail}へ確認メールを送りました。`, "info");
      setNewEmail(""); setEmailOpen(false);
    } catch (caught) { setEmailError(caught); } finally { setBusy(false); }
  }
  async function deleteAccount() {
    setBusy(true); setDialogError(null);
    try {
      const authorization = await reauthenticateSensitiveAction("account_delete");
      const result = await api<{ deletionRequested: true; deletesAt: number }>("/account/me", { method: "DELETE", ...jsonBody({ authorization }) });
      navigate("/account/restore", { replace: true, state: { deletionRequested: { deletesAt: result.deletesAt, email: snapshot.user.email } } });
    } catch (caught) { setDialogError(caught); } finally { setBusy(false); }
  }
  async function openDeleteDialog() {
    setBusy(true); setDeletionCheckError(null); setDialogError(null);
    try {
      setDeletionImpact(await api<DeletionImpact>("/account/me/deletion-impact"));
      setDeleteOpen(true);
    } catch (caught) {
      setDeletionCheckError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  async function changeHome(value: string) {
    const next = DEFAULT_HOME_SERVICES.find(service => service === value);
    if (!next || homeBusy || next === defaultHomeService) return;
    const previous = defaultHomeService;
    setDefaultHomeService(next);
    patchUser({ defaultHomeService: next });
    setHomeBusy(true);
    try {
      await api("/account/me", { method: "PATCH", ...jsonBody({ defaultHomeService: next }) });
      showToast("ログイン時に開く画面を保存しました。");
    } catch (caught) {
      setDefaultHomeService(previous);
      patchUser({ defaultHomeService: previous });
      showToast(errorMessage(caught), "danger");
    } finally {
      setHomeBusy(false);
    }
  }

  async function changeDeveloperMode(next: boolean) {
    const previous = developerMode;
    setDeveloperMode(next);
    patchUser({ developerMode: next });
    setDeveloperModeBusy(true);
    try {
      await api<{ updated: true; developerMode: boolean }>("/account/me", {
        method: "PATCH",
        ...jsonBody({ developerMode: next }),
      });
      showToast(next ? "開発者向け表示をオンにしました。" : "開発者向け表示をオフにしました。");
    } catch (caught) {
      setDeveloperMode(previous);
      patchUser({ developerMode: previous });
      showToast(errorMessage(caught), "danger");
    } finally {
      setDeveloperModeBusy(false);
    }
  }
  function openEmailDialog() { setNewEmail(""); setEmailError(null); setEmailOpen(true); }
  function closeEmailDialog() { setNewEmail(""); setEmailOpen(false); }
  const profileChanged = displayName !== savedProfile.displayName || avatarChanged;
  const avatarSrc = stagedAvatar.previewUrl ?? (removeAvatar ? null : snapshot.user.avatarUrl);
  return (
    <>
      <PageHeader title="プロフィール" />
      <form className="panel" onSubmit={(event) => void saveProfile(event)} aria-label="プロフィール">
        <div className="panel__body settings-grid">
          {profileError && <div className="settings-grid__full"><Notice announce tone="danger">{profileError}</Notice></div>}
          <span className="settings-grid__label">画像</span>
          <div className="settings-grid__control">
            <Avatar name={snapshot.user.displayName} src={avatarSrc} size="xl" />
            <ImageUpload disabled={busy} onError={setAvatarError} onCrop={(image) => { setAvatarError(null); setRemoveAvatar(false); stagedAvatar.stage(image); }}><Camera size={16} aria-hidden="true" />変更<span className="vh">（画像）</span></ImageUpload>
            {avatarSrc && <Button variant="ghost" size="sm" disabled={busy} onClick={() => { stagedAvatar.clear(); setRemoveAvatar(snapshot.user.avatarUrl !== null); }} aria-label="画像を外す" title="画像を外す">外す</Button>}
            {avatarError && <div className="settings-grid__full"><Notice announce tone="danger">{avatarError}</Notice></div>}
          </div>
          <label className="settings-grid__label" htmlFor="profile-display-name">表示名</label>
          <Input id="profile-display-name" className="input settings-grid__input" required maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          <span className="settings-grid__label">メール</span>
          <div className="settings-grid__control"><span className="profile-email">{snapshot.user.email}</span><span className="status status--ok" title="確認済み"><SealCheck size={16} aria-hidden="true" /><span className="vh">確認済み</span></span><Button variant="secondary" size="sm" onClick={openEmailDialog} aria-label="メールアドレスを変更" title="メールアドレスを変更">変更</Button></div>
          {busy && stagedAvatar.image && (
            <div className="settings-grid__full">
              <UploadProgress label="プロフィール画像をアップロード中" />
            </div>
          )}
        </div>
        <div className="panel__foot"><Button type="submit" busy={busy} disabled={!profileChanged}>保存</Button></div>
      </form>
      <Section title="ホーム画面">
        <Surface padding={0} className="panel">
          <div className="row row--stack">
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">ログイン時に開く画面</span></Text>
            </div>
            <div className="row__end">
              {homeBusy && <SavingIndicator />}
              <Select id="default-home-service" label="ログイン時に開く画面" value={defaultHomeService}
                disabled={homeBusy} onChange={value => void changeHome(value)}>
                {DEFAULT_HOME_SERVICES.map(service => <option key={service} value={service}>{homeLabels[service]}</option>)}
              </Select>
            </div>
          </div>
        </Surface>
      </Section>
      <Section title="開発者向け表示">
        <Surface padding={0} className="panel">
          <div className="row row--stack">
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">開発者向けメニューを表示</span></Text>
              <Text as="span" type="supporting"><span id="developer-mode-desc" className="row__sub">API 連携・Remote MCP・公開 JSON を表示（オフでもデータ保持）</span></Text>
            </div>
            <div className="row__end">
              {developerModeBusy && <SavingIndicator />}
              <Switch
                label="開発者向けメニューを表示"
                isLabelHidden
                aria-describedby="developer-mode-desc"
                value={developerMode}
                isDisabled={developerModeBusy}
                onChange={(value) => void changeDeveloperMode(value)}
              />
            </div>
          </div>
        </Surface>
      </Section>
      <Section title="アカウント">
        {deletionCheckError && <Notice announce tone="danger">{deletionCheckError}</Notice>}
        <Surface padding={0} className="panel"><div className="row">
          <span className="row__main"><Text as="span" type="body"><span className="row__title">アカウントの削除</span></Text></span>
          <span className="row__end"><Button variant="danger" size="sm" busy={busy} onClick={() => void openDeleteDialog()} aria-label="アカウントの削除を申請" title="アカウントの削除を申請"><Trash size={16} aria-hidden="true" />削除</Button></span>
        </div></Surface>
      </Section>
      <FormModal open={emailOpen} onClose={closeEmailDialog} title="メールアドレスを変更" submitLabel="確認メールを送る" busy={busy} onSubmit={() => void requestEmailChange()}>
        <ReauthenticationNotice error={emailError} lead="登録済みのパスキーで本人確認したあと、新しいアドレスへ確認メールを送ります。" />
        <Field label="新しいメールアドレス"><Input className="input" required type="email" autoComplete="email" maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="new@example.com" /></Field>
      </FormModal>
      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="アカウントを削除しますか？" size="confirm" dismissible={!busy} footer={<>
        <Button variant="secondary" disabled={busy} onClick={() => setDeleteOpen(false)}>キャンセル</Button>
        <Button variant="danger-solid" disabled={!deletionImpact || deletionImpact.blockers.length > 0} busy={busy} onClick={() => void deleteAccount()}>本人確認して削除を申請</Button>
      </>}>
        <div className="dialog-form">
          <ul className="impacts">
            <li><SignOut size={16} aria-hidden="true" /><span>すべての端末からログアウトし、30日後にアカウントのデータを削除します。</span></li>
            <li><ArrowCounterClockwise size={16} aria-hidden="true" /><span>30日以内にもう一度ログインすると取り消せます。</span></li>
            <li><Trash size={16} aria-hidden="true" /><span>自分だけが参加しているサークルのリンク・バナー・更新履歴・クリップのデータは、申請時に削除され、戻りません。</span></li>
          </ul>
          {deletionImpact && deletionImpact.blockers.length > 0 && (
            <Notice tone="danger">
              次のサークルには他の管理者がいません。先に別の管理者を指定してください：
              {deletionImpact.blockers.map((circle) => circle.name).join("、")}
            </Notice>
          )}
          {deletionImpact && deletionImpact.blockers.length === 0 && (
            <ReauthenticationNotice error={dialogError} lead="続行すると、パスキーによる本人確認が始まります。" />
          )}
        </div>
      </Modal>
    </>
  );
}
