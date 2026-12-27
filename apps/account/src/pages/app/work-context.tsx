import { Heading } from '@astryxdesign/core/Heading';
import { PermissionNotice, Input, UploadProgress } from '@service-arito/ui';
import { Image as ImageIcon, PencilSimple, Trash } from "@phosphor-icons/react";
import { useAccountNavigation, useCircleNavigation } from "../../context/navigation-context";
import { useWorkSummaries } from "../../components/work-summaries";
import { WorkHomeCockpit } from "../../components/work-home-cockpit";
import { useNavigationGuard, useUnsavedChanges } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { Link, useNavigate, useOutletContext, useParams } from "react-router-dom";
import { Avatar, Button, ConfirmModal, Field, FormModal, LoadErrorNotice, LoadingScreen, Notice } from "../../components/ui";
import { ImageUpload, useStagedImage } from "../../components/image-upload";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { useDialogAction } from "./use-dialog-action";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import type { Work } from "../../lib/types";

export function WorkContextPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const { href, context } = useAccountNavigation();
  const { work: selectedWork } = useCircleNavigation();
  const { refresh } = useAccount();
  const { workId } = useParams();
  const preloadedWork = context?.circleId === circle.id && selectedWork?.id === workId ? selectedWork : null;
  const [work, setWork] = useState<Work | null>(preloadedWork);
  const [error, setError] = useState<string | null>(null);
  const { busy, dialogError, setDialogError, runDialog } = useDialogAction();
  const [editOpen, setEditOpen] = useState(false);
  const [name, setName] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const stagedIcon = useStagedImage();
  const { showToast } = useToast();
  const { confirm } = useNavigationGuard();
  const navigate = useNavigate();
  useUnsavedChanges(Boolean(work && editOpen && (name !== work.name || stagedIcon.image)));
  const canUpdate = circle.permissions.includes("work.update");
  const canDelete = circle.permissions.includes("work.delete");

  async function load() {
    if (!workId) return;
    try {
      const next = await api<Work>(`/circles/${circle.id}/works/${workId}`);
      setWork(next);
      setError(null);
    }
    catch (caught) { setError(errorMessage(caught)); }
  }
  useEffect(() => {
    setError(null);
    if (preloadedWork) {
      setWork(preloadedWork);
    } else {
      setWork(null);
      void load();
    }
  }, [circle.id, workId]);
  const summary = useWorkSummaries(workId ? [{ circleId: circle.id, workId }] : []);

  function openEditor() {
    if (!work) return;
    setName(work.name); stagedIcon.clear(); setDialogError(null); setEditOpen(true);
  }
  const closeEditor = () => confirm(() => { stagedIcon.clear(); setEditOpen(false); });
  function openDelete() {
    setEditOpen(false); setDialogError(null); setDeleteConfirm(""); setDeleteOpen(true);
  }
  function closeDelete() {
    setDeleteOpen(false); setDeleteConfirm(""); setDialogError(null); setEditOpen(true);
  }

  async function saveWork() {
    if (!work) return;
    return runDialog(async () => {
      let saved = work;
      if (stagedIcon.image) {
        const icon = stagedIcon.image;
        const result = await api<{ iconUrl: string }>(`/circles/${circle.id}/works/${work.id}/icon`, { method: "PUT", headers: { "Content-Type": icon.type }, body: icon });
        saved = { ...saved, iconUrl: result.iconUrl };
        setWork(saved);
        stagedIcon.clear();
      }
      await api(`/circles/${circle.id}/works/${work.id}`, { method: "PUT", ...jsonBody({ name }) });
      setWork({ ...saved, name });
      setEditOpen(false);
      showToast("保存しました。");
      void refresh();
    });
  }

  async function removeWork() {
    if (!work) return;
    return runDialog(async () => {
      await api(`/circles/${circle.id}/works/${work.id}`, { method: "DELETE", ...jsonBody({ confirmName: deleteConfirm }) });
      setDeleteOpen(false);
      showToast(`${work.name}を削除しました。`);
      await refresh();
      navigate(`/app/circles/${circle.id}/works`, { replace: true });
    });
  }

  if (error) return <LoadErrorNotice message={error} onRetry={() => void load()} />;
  if (!work) return <LoadingScreen label="作品を読み込んでいます" />;


  return (
    <>
      <div className="page-head work-identity">
        <Avatar name={work.name} src={work.iconUrl} size="xl" square />
        <div className="page-head__title"><Link className="home-scope" to={href(`/app/circles/${circle.id}`)}>{circle.name} · 作品</Link><Heading level={1}>{work.name}</Heading></div>
        {canUpdate && <div className="page-head__actions"><Button variant="secondary" onClick={openEditor}><PencilSimple size={16} aria-hidden="true" />作品を編集</Button></div>}
      </div>
      {!canUpdate && (
        <PermissionNotice
          variant="inline"
          missingAction="作品の編集・言語設定の変更"
          circleName={circle.name}
          roleLabel={roleLabel(circle.role)}
          manageHref={circle.permissions.includes("permission.manage") ? href(`/app/circles/${circle.id}/permissions`) : undefined}
        />
      )}
      {summary.error && <LoadErrorNotice message={summary.error} onRetry={summary.retry} />}
      <WorkHomeCockpit key={work.id} circle={circle} work={work} summary={summary.works?.[0]} error={summary.error} />
      <FormModal open={editOpen} onClose={closeEditor} title="作品を編集" submitLabel="保存" busy={busy} onSubmit={() => void saveWork()}>
        {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
        <div className="avatar-editor"><Avatar name={work.name} src={stagedIcon.previewUrl ?? work.iconUrl} size="xl" square /><ImageUpload disabled={busy} onError={setDialogError} onCrop={stagedIcon.stage}><ImageIcon size={16} aria-hidden="true" />アイコンを変更</ImageUpload></div>
        {busy && stagedIcon.image && <UploadProgress label="作品アイコンをアップロード中" />}
        <Field label="作品名"><Input className="input" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
        {canDelete && <><hr className="work-delete-rule" />
          <Button type="button" variant="danger" className="work-delete" onClick={openDelete}>作品を削除</Button></>}
      </FormModal>
      <ConfirmModal open={deleteOpen} onClose={closeDelete} title={`${work.name}を削除しますか？`} confirmLabel="削除" danger busy={busy} disabled={deleteConfirm !== work.name} error={dialogError} onConfirm={() => void removeWork()}>
        <ul className="impacts"><li><Trash size={16} aria-hidden="true" /><span>この作品のリンク・バナー・更新履歴・クリップのデータも削除され、元に戻せません。</span></li></ul>
        <Field label="確認のため作品名を入力">
          <Input className="input" value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} autoComplete="off" />
        </Field>
      </ConfirmModal>
    </>
  );
}
