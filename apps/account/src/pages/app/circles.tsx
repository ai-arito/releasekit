import { useQuickCreate } from "../../lib/use-quick-create";
import { Text } from '@astryxdesign/core/Text';
import { Surface } from '@service-arito/ui';
import { ArrowCounterClockwise, Plus, Trash, UsersThree } from "@phosphor-icons/react";
import { AvatarIcon } from "@service-arito/ui";
import { useAccountNavigation } from "../../context/navigation-context";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ConfirmModal, EmptyState, PageHeader, Section } from "../../components/ui";
import { CircleRows } from "../../components/circle-rows";
import { CreateCircleDialog } from "../../components/create-circle-dialog";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import { api, errorMessage } from "../../lib/api";
import { remainingLabel } from "../../lib/format";
import type { DeletionRequestedCircle } from "../../lib/types";

export function CirclesPage() {
  const { href, context } = useAccountNavigation();
  const { snapshot, refresh } = useAccount();
  const [open, setOpen] = useState(false);
  useQuickCreate(true, () => setOpen(true));
  const [restoreTarget, setRestoreTarget] = useState<DeletionRequestedCircle | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { showToast } = useToast();

  async function restore(circleId: string) {
    setRestoring(true); setRestoreError(null);
    try {
      await api(`/circles/${circleId}/restore`, { method: "POST" });
      await refresh();
      setRestoreTarget(null);
      showToast("サークルを元に戻しました。");
      navigate(href(`/app/circles/${circleId}`));
    } catch (caught) {
      setRestoreError(errorMessage(caught));
    } finally {
      setRestoring(false);
    }
  }

  const createButton = <Button onClick={() => setOpen(true)} aria-label="サークルを作成" title="サークルを作成"><Plus size={16} aria-hidden="true" />作成</Button>;
  return (
    <>
      <PageHeader title="サークル" action={snapshot.circles.length > 0 ? createButton : undefined} />
      {snapshot.circles.length === 0
        ? <EmptyState icon={<UsersThree size={24} />} label="サークルはありません" action={createButton} />
        : <CircleRows circles={snapshot.circles} currentId={context?.circleId} />}
      {snapshot.deletionRequestedCircles.length > 0 && <Section title="削除予定" count={`${snapshot.deletionRequestedCircles.length}件`}>
        <Surface padding={0} className="panel panel--clip">
          {snapshot.deletionRequestedCircles.map((circle) => <div key={circle.id} className="row">
            <AvatarIcon icon={<Trash size={16} />} size="md" />
            <span className="row__main"><Text as="span" type="body"><span className="row__title">{circle.name}</span></Text><Text as="span" type="supporting"><span className="row__sub num">{remainingLabel(circle.deletesAt)}</span></Text></span>
            <span className="row__end"><Button variant="secondary" size="sm" onClick={() => { setRestoreError(null); setRestoreTarget(circle); }}><ArrowCounterClockwise size={16} aria-hidden="true" />元に戻す</Button></span>
          </div>)}
        </Surface>
      </Section>}
      <CreateCircleDialog open={open} onClose={() => setOpen(false)} />
      <ConfirmModal open={restoreTarget !== null} onClose={() => setRestoreTarget(null)} title={`${restoreTarget?.name ?? ""}を元に戻しますか？`} confirmLabel="元に戻す" busy={restoring} error={restoreError} onConfirm={() => { if (restoreTarget) void restore(restoreTarget.id); }}>
        <ul className="impacts">
          <li><ArrowCounterClockwise size={16} aria-hidden="true" /><span>サークルの設定・メンバー・作品・権限グループを元に戻します。</span></li>
          <li><Trash size={16} aria-hidden="true" /><span>リンク・バナー・更新履歴・クリップのデータは戻りません。</span></li>
        </ul>
      </ConfirmModal>
    </>
  );
}
