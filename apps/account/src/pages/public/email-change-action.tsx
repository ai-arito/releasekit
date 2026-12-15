import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import type { EmailChangeState } from "../../../shared/account-types";
import { ArrowCounterClockwise, EnvelopeSimpleOpen, ShieldWarning } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { Button, LoadingScreen, Notice } from "../../components/ui";

import { AuthErrorState, AuthLayout, AuthMark } from "../../components/auth-layout";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import { passkeyErrorMessage } from "../../lib/passkey-errors";
import { reauthenticateSensitiveAction } from "../../lib/sensitive-action";
import { formatDate } from "../../lib/format";
import { applyTheme } from "../../lib/theme";

type EmailChangeMode = "confirm" | "cancel" | "restore";

type EmailChangeDetails = {
  state: EmailChangeState;
  oldEmail: string | null;
  newEmail: string;
  confirmedAt: number | null;
  revertExpiresAt: number | null;
  restoreExpiresAt: number | null;
};

const supportGuidance = "ログインできる端末がないときは、このページ下部の「不具合の報告・ご意見」からご連絡ください。";

export function EmailChangeActionPage({ mode }: { mode: EmailChangeMode }) {
  const [search] = useSearchParams();
  const token = search.get("token");
  const [details, setDetails] = useState<EmailChangeDetails | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<"confirmed" | "cancelled" | "reverted" | "restored" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const location = useLocation();

  useEffect(() => {
    if (mode !== "restore") return;
    const controller = new AbortController();
    api("/account/me", { signal: controller.signal })
      .then(() => setSignedIn(true))
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof ApiClientError && caught.status === 401) setSignedIn(false);
        else setLoadError(errorMessage(caught));
      });
    return () => controller.abort();
  }, [mode, attempt]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setLoadError(null);
    api<EmailChangeDetails>("/auth/email-change/inspect", {
      method: "POST",
      signal: controller.signal,
      ...jsonBody({ token, link: mode }),
    })
      .then(setDetails)
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(caught));
      });
    return () => controller.abort();
  }, [token, mode, attempt]);

  async function submit() {
    if (!token || !details) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "confirm") {
        await api("/auth/email-change/confirm", { method: "POST", ...jsonBody({ token }) });
        setDone("confirmed");
      } else if (mode === "restore") {
        const authorization = await reauthenticateSensitiveAction("email_change");
        await api("/auth/email-change/restore", { method: "POST", ...jsonBody({ token, authorization }) });
        setDone("restored");
      } else {
        const result = await api<{ result: "cancelled" | "reverted" }>("/auth/email-change/cancel", { method: "POST", ...jsonBody({ token }) });
        applyTheme("system");
        setDone(result.result);
      }
    } catch (caught) {
      setError(passkeyErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <AuthErrorState title="続けられませんでした" message="リンクが正しくありません。メールのリンクをそのまま開いてください。" />;
  if (loadError) {
    return (
      <AuthErrorState title="続けられませんでした" message={loadError}>
        <Button size="lg" block onClick={() => setAttempt((current) => current + 1)}>再試行</Button>
      </AuthErrorState>
    );
  }
  if (!details || (mode === "restore" && signedIn === null)) return <LoadingScreen label="メールアドレスの変更を確認しています" />;

  const addresses = <dl className="panel auth-addresses">
    {details.oldEmail !== null && <div><dt>変更前</dt><dd>{details.oldEmail}</dd></div>}
    <div><dt>変更後</dt><dd>{details.newEmail}</dd></div>
  </dl>;

  if (done) {
    const finished = {
      confirmed: { title: "メールアドレスを変更しました", lead: "変更前のアドレスにも、変更したことをお知らせしています。", to: "/app/account/profile", label: "アカウントへ戻る" },
      cancelled: { title: "変更を取り消しました", lead: "メールアドレスは変わっていません。すべての端末からログアウトしました。", to: "/login", label: "ログイン" },
      reverted: { title: "元のアドレスに戻しました", lead: "すべての端末からログアウトし、AI やアプリへの許可も取り消しました。登録済みのパスキーでログインし、「ログインとセキュリティ」で心当たりのないパスキーがあれば削除してください。安全のため、これから 7日間は、メールの確認コードでパスキーを追加できません。", to: "/login", label: "ログイン" },
      restored: { title: "変更後のアドレスに戻し直しました", lead: "この変更は、変更前のアドレスからは元に戻せなくなりました。この端末以外をログアウトし、AI やアプリへの許可も取り消しました。「ログインとセキュリティ」で、心当たりのないパスキーや外部アカウントがないか確かめてください。", to: "/app/account/security", label: "ログインとセキュリティを開く" },
    }[done];
    return (
      <AuthLayout>
        <AuthMark>{done === "confirmed" || done === "restored" ? <EnvelopeSimpleOpen size={26} /> : <ShieldWarning size={26} />}</AuthMark>
        <Heading level={1}>{finished.title}</Heading>
        {addresses}
        <p className="auth-text">{finished.lead}</p>
        <ActionLink size={"lg"} block={true} to={finished.to}>{finished.label}</ActionLink>
      </AuthLayout>
    );
  }

  const view = actionView(mode, details);
  const loginToRestore = view.action === "restore" && signedIn === false;
  return (
    <AuthLayout>
      <AuthMark>{view.action === "revert" ? <ArrowCounterClockwise size={26} /> : view.action === "confirm" ? <EnvelopeSimpleOpen size={26} /> : <ShieldWarning size={26} />}</AuthMark>
      <Heading level={1}>{view.title}</Heading>
      {addresses}
      <p className="auth-text">{view.lead}</p>
      {error && <Notice announce tone="danger">{error}</Notice>}
      {loginToRestore && (
        <ActionLink size={"lg"} block={true} to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`}>パスキーでログイン</ActionLink>
      )}
      {view.action && !loginToRestore && (
        <Button
          variant={view.action === "confirm" || view.action === "restore" ? "primary" : view.action === "revert" ? "danger" : "secondary"}
          size="lg"
          block
          busy={busy}
          onClick={() => void submit()}
        >
          {{ confirm: "変更", cancel: "取り消し", revert: "元のアドレスに戻す", restore: "パスキーで本人確認して戻し直す" }[view.action]}
        </Button>
      )}
      {!view.action && <ActionLink variant={"secondary"} size={"lg"} block={true} to="/login">ログイン</ActionLink>}
    </AuthLayout>
  );
}

function actionView(mode: EmailChangeMode, details: EmailChangeDetails): { title: string; lead: string; action: "confirm" | "cancel" | "revert" | "restore" | null } {
  if (mode === "restore") return restoreView(details);
  switch (details.state) {
    case "pending":
      return mode === "confirm"
        ? { title: "メールアドレスを変更", lead: "このアドレスへの変更を確定します。心当たりがなければ、このページを閉じてください。", action: "confirm" }
        : { title: "変更を取り消す", lead: "この変更の申請を取り消し、すべての端末からログアウトします。心当たりがない申請なら、取り消してください。", action: "cancel" };
    case "revertable":
      return mode === "confirm"
        ? { title: "変更は確定しています", lead: "このメールアドレスへの変更は、すでに確定しています。", action: null }
        : {
          title: "メールアドレスを元に戻す",
          lead: `この変更は${details.confirmedAt === null ? "" : `${formatDate(details.confirmedAt)}に`}確定しています。${details.revertExpiresAt === null ? "" : `${formatDate(details.revertExpiresAt)}までは、`}変更前のアドレスに戻せます。戻すと、すべての端末からログアウトし、AI やアプリへの許可も取り消します。心当たりのない変更なら、元に戻してください。`,
          action: "revert",
        };
    case "confirmed":
      return mode === "confirm"
        ? { title: "変更は確定しています", lead: "このメールアドレスへの変更は、すでに確定しています。", action: null }
        : {
          title: "変更は確定済みです",
          lead: `この変更は${details.confirmedAt === null ? "" : `${formatDate(details.confirmedAt)}に`}確定し、このリンクで元に戻せる期間も過ぎています。ログインできる端末があれば、「プロフィール」からメールアドレスを変更し直せます。${supportGuidance}`,
          action: null,
        };
    case "reverted":
      return { title: "元のアドレスに戻されています", lead: "この変更は、すでに変更前のアドレスに戻されています。心当たりがなければ、このページ下部の「不具合の報告・ご意見」からご連絡ください。", action: null };
    case "restored":
      return { title: "元に戻せなくなっています", lead: "この変更は、一度元に戻されたあと、変更後のアドレスの持ち主が登録済みのパスキーで本人確認して戻し直しました。変更前のアドレスからは、もう元に戻せません。心当たりがなければ、このページ下部の「不具合の報告・ご意見」からご連絡ください。", action: null };
    case "cancelled":
      return { title: "この申請は取り消されています", lead: "取り消されたか、新しい申請に置き換えられました。メールアドレスは変わっていません。", action: null };
    case "expired":
      return mode === "confirm"
        ? { title: "確認の期限が切れました", lead: "30分以内に確認されなかったため、メールアドレスは変わっていません。変更するときは、もう一度「プロフィール」から申請してください。", action: null }
        : { title: "この申請は期限切れです", lead: "新しいアドレスで確認されないまま期限が切れたため、メールアドレスは変わっていません。取り消す必要はありません。", action: null };
  }
}

function restoreView(details: EmailChangeDetails): { title: string; lead: string; action: "restore" | null } {
  if (details.state === "restored") {
    return { title: "戻し直し済みです", lead: "このメールアドレスの変更は、すでに戻し直しています。変更前のアドレスからは元に戻せません。", action: null };
  }
  if (details.state !== "reverted" || details.restoreExpiresAt === null) {
    return { title: "このリンクは使えません", lead: "この変更は、戻し直せる状態ではありません。", action: null };
  }
  if (details.restoreExpiresAt <= Date.now()) {
    return { title: "戻し直せる期間を過ぎています", lead: `元に戻されてから 7日を過ぎたため、このリンクでは戻し直せません。${supportGuidance}`, action: null };
  }
  return {
    title: "変更後のアドレスに戻し直す",
    lead: `変更前のアドレスに届いたリンクから、メールアドレスが元に戻されました。あなたが戻したのでなければ、変更前のアドレスを第三者が使っているおそれがあります。${formatDate(details.restoreExpiresAt)}までは、登録済みのパスキーで本人確認して、このアドレスに戻し直せます。戻し直すと、変更前のアドレスからは元に戻せなくなり、この端末以外はログアウトします。`,
    action: "restore",
  };
}
