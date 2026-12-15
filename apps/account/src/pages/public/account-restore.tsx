import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { Tag } from '@service-arito/ui';
import { ArrowCounterClockwise, CheckCircle, Trash, UsersThree } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { Button, LoadingScreen, Notice } from "../../components/ui";

import { AuthErrorState, AuthLayout, AuthMark } from "../../components/auth-layout";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { authReturnPath } from "../../lib/auth-return";
import { formatDate } from "../../lib/format";

type RestorationPreview = {
  email: string;
  deletionRequestedAt: number;
  deletesAt: number;
  circles: Array<{ id: string; name: string }>;
};

type DeletionRequestedState = { deletionRequested: { deletesAt: number; email: string } };

function isDeletionRequestedState(value: unknown): value is DeletionRequestedState {
  if (typeof value !== "object" || value === null || !("deletionRequested" in value)) return false;
  const requested = value.deletionRequested;
  return typeof requested === "object" && requested !== null
    && "deletesAt" in requested && typeof requested.deletesAt === "number"
    && "email" in requested && typeof requested.email === "string";
}

export function AccountRestorePage() {
  const location = useLocation();
  if (isDeletionRequestedState(location.state)) return <DeletionRequested {...location.state.deletionRequested} />;
  return <AccountRestore />;
}

function DeletionRequested({ deletesAt, email }: { deletesAt: number; email: string }) {
  return (
    <AuthLayout>
      <AuthMark><Trash size={26} /></AuthMark>
      <Heading level={1}>削除を申請しました</Heading>
      <p className="auth-sent-to"><b>{email}</b><Tag tone="warning">{formatDate(deletesAt)}に削除</Tag></p>
      <Notice>すべての端末からログアウトしました。削除予定日までにログインすると取り消せます。申請の通知は上記のアドレスへ送ります。</Notice>
      <div className="stack">
        <ActionLink size={"lg"} block={true} to="/login">ログインして取り消す</ActionLink>
        <ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink>
      </div>
    </AuthLayout>
  );
}

function AccountRestore() {
  const [search] = useSearchParams();
  const [preview, setPreview] = useState<RestorationPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoredTo, setRestoredTo] = useState<string | null>(null);
  const next = search.get("next");

  useEffect(() => {
    const controller = new AbortController();
    void api<RestorationPreview>("/auth/account-restoration", { signal: controller.signal })
      .then(setPreview)
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(caught));
      });
    return () => controller.abort();
  }, []);

  async function restore() {
    setBusy(true); setError(null);
    try {
      const result = await api<{ restored: boolean; redirectTo: string }>("/auth/account-restoration", {
        method: "POST",
        ...jsonBody(next === null ? {} : { next }),
      });
      setRestoredTo(authReturnPath(result.redirectTo));
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  if (restoredTo !== null) {
    return (
      <AuthLayout>
        <AuthMark><CheckCircle size={26} /></AuthMark>
        <Heading level={1}>削除を取り消しました</Heading>
        <Notice tone="success">ログイン済みです。取り消しの通知は登録メールアドレスへ送ります。</Notice>
        <Button size="lg" block onClick={() => window.location.assign(restoredTo)}>続ける</Button>
      </AuthLayout>
    );
  }
  if (!preview && !loadError) return <LoadingScreen label="アカウントを確認しています" />;
  if (!preview) {
    return (
      <AuthErrorState title="続けられませんでした" message={loadError ?? ""}>
        <ActionLink size={"lg"} block={true} to="/login">ログイン</ActionLink>
      </AuthErrorState>
    );
  }
  return (
    <AuthLayout>
      <AuthMark><ArrowCounterClockwise size={26} /></AuthMark>
      <Heading level={1}>削除を申請中です</Heading>
      <p className="auth-sent-to"><b>{preview.email}</b><Tag tone="warning">{formatDate(preview.deletesAt)}に削除</Tag></p>
      {preview.circles.length > 0 && <>
        <ul className="tags auth-tags" aria-label="一緒に元に戻るサークル">
          {preview.circles.map((circle) => <li key={circle.id} className="tag"><UsersThree size={14} aria-hidden="true" />{circle.name}</li>)}
        </ul>
        <p className="auth-text">リンク・バナー・更新履歴・エラー監視のデータは戻りません</p>
      </>}
      {error && <Notice announce tone="danger">{error}</Notice>}
      <div className="stack">
        <Button size="lg" block busy={busy} onClick={() => void restore()}>削除を取り消してログイン</Button>
        <ActionLink variant={"secondary"} size={"lg"} block={true} to="/">取り消さずに戻る</ActionLink>
      </div>
    </AuthLayout>
  );
}
