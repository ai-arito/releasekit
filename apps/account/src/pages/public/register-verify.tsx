import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { EnvelopeOpen } from "@phosphor-icons/react";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, Notice } from "../../components/ui";

import { AuthLayout, AuthMark } from "../../components/auth-layout";
import { authReturnPath } from "../../lib/auth-return";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";

export function RegisterVerifyPage() {
  const [search] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string; next: string | null } | null>(null);
  const navigate = useNavigate();
  const token = search.get("token");

  async function submit() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ verified: boolean; redirectTo: string }>("/auth/registration/verify", {
        method: "POST",
        ...jsonBody({ token }),
      });
      navigate(authReturnPath(result.redirectTo), { replace: true });
    } catch (caught) {
      setError({
        code: caught instanceof ApiClientError ? caught.code : "REQUEST_FAILED",
        message: errorMessage(caught),
        next: caught instanceof ApiClientError && typeof caught.details?.next === "string" ? caught.details.next : null,
      });
      setBusy(false);
    }
  }

  const accountExists = error?.code === "EMAIL_ALREADY_REGISTERED" || error?.code === "ACCOUNT_DELETION_REQUESTED";

  return (
    <AuthLayout>
      <AuthMark><EnvelopeOpen size={26} /></AuthMark>
      <Heading level={1}>メールアドレスを確認</Heading>
      {!token && <Notice tone="danger">リンクが正しくありません。</Notice>}
      {error && <Notice announce tone="danger">{error.message}</Notice>}
      <div className="stack">
        {accountExists ? (
          <ActionLink size={"lg"} block={true} to={error?.next ? `/login?next=${encodeURIComponent(error.next)}` : "/login"}>ログイン</ActionLink>
        ) : (
          <Button size="lg" block busy={busy} disabled={!token} onClick={() => void submit()}>登録を続ける</Button>
        )}
        {error && !accountExists && <ActionLink variant={"secondary"} size={"lg"} block={true} to="/register">登録をやり直す</ActionLink>}
      </div>
    </AuthLayout>
  );
}
