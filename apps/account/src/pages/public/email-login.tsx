import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { EnvelopeSimpleOpen } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, Notice } from "../../components/ui";

import { AuthLayout, AuthMark } from "../../components/auth-layout";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { authReturnPath } from "../../lib/auth-return";
import { applyTheme } from "../../lib/theme";
import type { Theme } from "../../../shared/theme";

export function EmailLoginPage() {
  const [search] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ status: "loading" } | { status: "ready"; email: string } | { status: "error"; message: string }>({ status: "loading" });
  const token = search.get("token");

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setPreview({ status: "loading" });
    api<{ email: string }>(`/auth/email-login/preview?token=${encodeURIComponent(token)}`)
      .then((result) => { if (!cancelled) setPreview({ status: "ready", email: result.email }); })
      .catch((caught: unknown) => { if (!cancelled) setPreview({ status: "error", message: errorMessage(caught) }); });
    return () => { cancelled = true; };
  }, [token]);

  async function submit() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ authenticated: boolean; redirectTo: string; theme?: Theme }>("/auth/email-login/consume", {
        method: "POST",
        ...jsonBody({ token }),
      });
      if (result.theme) applyTheme(result.theme);
      window.location.assign(authReturnPath(result.redirectTo));
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <AuthMark><EnvelopeSimpleOpen size={26} /></AuthMark>
      <Heading level={1}>メールのリンクでログイン</Heading>
      {!token && <Notice tone="danger">リンクが正しくありません。</Notice>}
      {preview.status === "loading" && <p className="auth-text">アカウントを確認しています…</p>}
      {preview.status === "ready" && <p className="auth-text"><b>{preview.email}</b> のアカウントでログインします。</p>}
      {preview.status === "error" && <Notice announce tone="danger">{preview.message}</Notice>}
      {error && <Notice announce tone="danger">{error}</Notice>}
      <div className="stack">
        <Button size="lg" block busy={busy} disabled={!token || preview.status !== "ready"} onClick={() => void submit()}>ログイン</Button>
        <ActionLink variant="secondary" block to="/login">ログイン画面へ戻る</ActionLink>
      </div>
    </AuthLayout>
  );
}
