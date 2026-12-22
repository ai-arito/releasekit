import { Text } from '@astryxdesign/core/Text';
import { Input, PermissionNotice, Surface, Textarea, UploadProgress } from '@service-arito/ui';
import { ArrowCounterClockwise, Image as ImageIcon, SignOut, Trash, Warning } from "@phosphor-icons/react";
import { contextSearch } from "@service-arito/brand";
import { useUnsavedChanges } from "@service-arito/ui";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { Avatar, Button, ConfirmModal, Field, LoadErrorNotice, Notice, PageHeader, Section } from "../../components/ui";
import { ImageUpload, useStagedImage } from "../../components/image-upload";
import { useAccount } from "../../context/account-context";
import { useAccountNavigation } from "../../context/navigation-context";
import { useToast } from "../../context/toast-context";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { useDialogAction } from "./use-dialog-action";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import type { Member } from "../../lib/types";

function parseDomains(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/u).map((item) => item.trim()).filter(Boolean))];
}

export function CircleSettingsPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const { snapshot, refresh } = useAccount();
  const { href } = useAccountNavigation();
  const [name, setName] = useState(circle.name);
  const [domains, setDomains] = useState(circle.allowedEmailDomains.join("\n"));
  const [savedSettings, setSavedSettings] = useState({ name: circle.name, domains: circle.allowedEmailDomains });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [leaveOpen, setLeaveOpen] = useState(false);
  const { busy, setBusy, dialogError, setDialogError, runDialog } = useDialogAction();
  const [iconError, setIconError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const stagedIcon = useStagedImage();
  const [adminCount, setAdminCount] = useState<number | null>(null);
  const [adminCountError, setAdminCountError] = useState<string | null>(null);
  const isAdminRole = circle.role === "owner" || circle.role === "admin";
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canManage = circle.permissions.includes("circle.manage");
  const canDelete = circle.permissions.includes("circle.delete");
  const nextDomains = parseDomains(domains);
  const dirty = name !== savedSettings.name || nextDomains.join("\n") !== savedSettings.domains.join("\n") || stagedIcon.image !== null;
  useUnsavedChanges(canManage && dirty);

  async function loadAdminCount() {
    try {
      const members = await api<Member[]>(`/circles/${circle.id}/members`);
      setAdminCount(members.filter((member) => member.role === "owner" || member.role === "admin").length);
      setAdminCountError(null);
    } catch (caught) { setAdminCountError(errorMessage(caught)); }
  }
  useEffect(() => { if (isAdminRole) void loadAdminCount(); }, [circle.id, isAdminRole]);

  function leaveCirclePage() {
    const remaining = snapshot.circles.find((item) => item.id !== circle.id);
    navigate(remaining ? `/app/circles${contextSearch({ circleId: remaining.id }, "account")}` : "/app/circles", { replace: true });
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setSettingsError(null); setIconError(null);
    let imageSaved = false;
    try {
      if (stagedIcon.image) {
        const icon = stagedIcon.image;
        await api(`/circles/${circle.id}/icon`, { method: "PUT", headers: { "Content-Type": icon.type }, body: icon });
        imageSaved = true;
      }
      await api(`/circles/${circle.id}`, { method: "PATCH", ...jsonBody({ name, allowedEmailDomains: nextDomains }) });
      setDomains(nextDomains.join("\n")); setSavedSettings({ name, domains: nextDomains });
      showToast("保存しました。");
    }
    catch (caught) { setSettingsError(errorMessage(caught)); }
    finally {
      if (imageSaved) {
        await refresh();
        stagedIcon.clear();
      } else {
        void refresh();
      }
      setBusy(false);
    }
  }
  async function leave() {
    return runDialog(async () => {
      await api(`/circles/${circle.id}/leave`, { method: "POST" });
      await refresh();
      showToast(`${circle.name}から退出しました。`);
      leaveCirclePage();
    });
  }
  async function remove() {
    return runDialog(async () => {
      await api(`/circles/${circle.id}`, { method: "DELETE", ...jsonBody({ confirmName: deleteConfirm }) });
      await refresh();
      showToast("サークルの削除を申請しました。30日以内ならサークル一覧から元に戻せます。");
      leaveCirclePage();
    });
  }
  const canLeave = !isAdminRole || (adminCount !== null && adminCount > 1);
  return (
    <>
      <PageHeader title="サークル設定" />
      {!canManage && (
        <PermissionNotice
          missingAction="サークル設定の変更"
          circleName={circle.name}
          roleLabel={roleLabel(circle.role)}
          manageHref={circle.permissions.includes("permission.manage") ? href(`/app/circles/${circle.id}/permissions`) : undefined}
        />
      )}
      {canManage && <form className="panel" onSubmit={(event) => void save(event)} aria-label="サークル設定">
        <div className="panel__body settings-grid">
          {(iconError || settingsError) && <div className="settings-grid__full notice-stack">
            {iconError && <Notice announce tone="danger">{iconError}</Notice>}
            {settingsError && <Notice announce tone="danger">{settingsError}</Notice>}
          </div>}
          <span className="settings-grid__label">アイコン</span>
          <div className="settings-grid__control">
            <Avatar name={circle.name} src={stagedIcon.previewUrl ?? circle.iconUrl} size="xl" square />
            <ImageUpload disabled={busy} onError={setIconError} onCrop={(image) => { setIconError(null); stagedIcon.stage(image); }}><ImageIcon size={16} aria-hidden="true" />変更<span className="vh">（アイコン）</span></ImageUpload>
          </div>
          <label className="settings-grid__label" htmlFor="circle-name">名前</label>
          <Input id="circle-name" className="input settings-grid__input" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
          <details className="disclosure settings-grid__full" open={circle.allowedEmailDomains.length > 0}>
            <summary>参加メールドメイン</summary>
            <div className="field" style={{ marginTop: "var(--space-3)" }}>
              <label className="field__label" htmlFor="circle-domains">参加ドメイン</label>
              <Textarea id="circle-domains" className="textarea settings-grid__input" rows={3} value={domains} placeholder="example.com" onChange={(event) => setDomains(event.target.value)} />
              <span className="field__hint">1行に1ドメイン・空欄は制限なし（組織やチーム向け）</span>
            </div>
          </details>
          {busy && stagedIcon.image && (
            <div className="settings-grid__full">
              <UploadProgress label="サークルアイコンをアップロード中" />
            </div>
          )}
        </div>
        <div className="panel__foot"><Button type="submit" busy={busy} disabled={!dirty}>保存</Button></div>
      </form>}
      {(!isAdminRole || adminCount !== null || adminCountError) && <Section title="サークル">
        <Surface padding={0} className="panel panel--clip">
          {isAdminRole && adminCountError
            ? <div className="row"><div className="row__main"><LoadErrorNotice message={`退出できるかを確認できませんでした。${adminCountError}`} onRetry={() => void loadAdminCount()} /></div></div>
            : <div className="row row--stack">
              <div className="row__main"><Text as="span" type="body"><span className="row__title">サークルから退出</span></Text>{isAdminRole && adminCount !== null && adminCount <= 1 && <Text as="span" type="supporting"><span className="row__sub">最後の管理者は退出できません。別のメンバーを管理者にしてから退出してください。</span></Text>}</div>
              <div className="row__end"><Button variant="secondary" size="sm" disabled={!canLeave} onClick={() => { setDialogError(null); setLeaveOpen(true); }}><SignOut size={16} aria-hidden="true" />退出</Button></div>
            </div>}
          {canDelete && <div className="row row--stack">
            <div className="row__main"><Text as="span" type="body"><span className="row__title">サークルの削除</span></Text></div>
            <div className="row__end"><Button variant="danger" size="sm" onClick={() => { setDialogError(null); setDeleteConfirm(""); setDeleteOpen(true); }} aria-label="サークルの削除を申請" title="サークルの削除を申請"><Trash size={16} aria-hidden="true" />削除</Button></div>
          </div>}
        </Surface>
      </Section>}
      <ConfirmModal open={leaveOpen} onClose={() => setLeaveOpen(false)} title={`${circle.name}から退出しますか？`} confirmLabel="退出" busy={busy} error={dialogError} onConfirm={() => void leave()} />
      <ConfirmModal open={deleteOpen} onClose={() => setDeleteOpen(false)} title={`${circle.name}を削除しますか？`} confirmLabel="削除を申請" danger busy={busy} disabled={deleteConfirm !== circle.name} error={dialogError} onConfirm={() => void remove()}>
        <ul className="impacts">
          <li><Warning size={16} aria-hidden="true" /><span><strong>申請するとすぐに消えるもの：</strong>リンク・バナー・更新履歴・クリップに登録したこのサークルのデータ。サークルを元に戻しても、これらは戻りません。</span></li>
          <li><ArrowCounterClockwise size={16} aria-hidden="true" /><span><strong>30日以内なら戻せるもの：</strong>サークルの設定・メンバー・作品・権限グループ。申請中はだれも使えなくなり、サークル一覧から元に戻せます。</span></li>
          <li><Trash size={16} aria-hidden="true" /><span><strong>30日たつと：</strong>元に戻していないサークルは完全に削除され、戻せなくなります。</span></li>
        </ul>
        <Field label="確認のためサークル名を入力">
          <Input className="input" value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} autoComplete="off" />
        </Field>
      </ConfirmModal>
    </>
  );
}
