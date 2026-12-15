import { ActionLink } from '../../components/ui';
import { useSearchParams } from "react-router-dom";

import { AuthErrorState } from "../../components/auth-layout";

type ErrorContent = { title: string; message: string; action?: { label: string; to: string } };

const errorContents: Record<string, ErrorContent> = {
  PROVIDER_NOT_FOUND: { title: "ログインできませんでした", message: "指定された外部サービスには対応していません。", action: { label: "ログイン画面へ", to: "/login" } },
  OAUTH_NOT_CONFIGURED: { title: "ログインできませんでした", message: "この外部サービスでのログインは、まだ準備中です。別の方法でログインしてください。", action: { label: "ログイン画面へ", to: "/login" } },
  INVALID_OAUTH_MODE: { title: "連携できませんでした", message: "外部アカウントの連携は、アカウントのセキュリティ設定から始めてください。", action: { label: "セキュリティ設定へ", to: "/app/account/security" } },
  INVALID_LOGIN_REQUEST: { title: "ログインできませんでした", message: "ログインのリクエストを確認できませんでした。ログイン画面からやり直してください。", action: { label: "ログイン画面へ", to: "/login" } },
  INVALID_RETURN_PATH: { title: "ログインできませんでした", message: "戻り先のアドレスが正しくありません。ログイン画面からやり直してください。", action: { label: "ログイン画面へ", to: "/login" } },
  INVALID_INVITATION_LINK: { title: "招待を開けませんでした", message: "招待リンクが正しくありません。届いたリンクをもう一度開いてください。" },
  INVITATION_NOT_FOUND: { title: "招待を開けませんでした", message: "招待が見つかりません。招待した人に、新しい招待リンクを依頼してください。" },
  RATE_LIMITED: { title: "一時的に止めています", message: "短い時間に何度も試されたためです。しばらく待ってから、もう一度お試しください。" },
  INVALID_SSO_REQUEST: { title: "ログインできませんでした", message: "連携先のサービスからのログインリクエストを確認できませんでした。連携先のサービスから、もう一度お試しください。" },
  INVALID_SSO_CLIENT: { title: "ログインできませんでした", message: "連携先のサービスを確認できませんでした。連携先のサービスから、もう一度お試しください。" },
  AUTHENTICATION_REQUIRED: { title: "ログインできませんでした", message: "ログインの状態を確認できませんでした。もう一度ログインしてください。", action: { label: "ログイン画面へ", to: "/login" } },
};

const unknownErrorContent: ErrorContent = { title: "続けられませんでした", message: "処理を完了できませんでした。時間をおいて、もう一度お試しください。" };

export function ErrorPage() {
  const [search] = useSearchParams();
  const code = search.get("code") ?? "";
  const { title, message, action } = errorContents[code] ?? unknownErrorContent;
  return (
    <AuthErrorState title={title} message={message}>
      {action && <ActionLink size={"lg"} block={true} to={action.to}>{action.label}</ActionLink>}
      <ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink>
    </AuthErrorState>
  );
}
