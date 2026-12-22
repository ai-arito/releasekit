import { explicitOverviewReturnPath } from "../../../shared/account-types";
import { Heading } from '@astryxdesign/core/Heading';
import { Tag, Input } from '@service-arito/ui';
import { EnvelopeSimple, PaperPlaneTilt } from "@phosphor-icons/react";
import { authReturnPath, useContinueTo } from "../../lib/auth-return";
import { startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, LoadingScreen, Notice } from "../../components/ui";
import { AuthLayout, AuthMark, nameWith } from "../../components/auth-layout";
import { LoginScreen } from "@service-arito/ui";
import { ProviderIcon } from "../../components/provider-icon";
import { useFeedback } from "../../components/feedback-button";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { authenticationMethodOrder, providerNames, type AuthenticationMethod } from "../../lib/auth-methods";
import { useAuthProviders } from "../../lib/auth-providers";
import { passkeyErrorMessage } from "../../lib/passkey-errors";
import { applyTheme } from "../../lib/theme";
import type { Theme } from "../../../shared/theme";

const errorLabels: Record<string, string> = {
  cancelled: "外部サービスでのログインがキャンセルされました。",
  ACCOUNT_DELETION_REQUESTED: "このメールアドレスのアカウントは削除申請中です。以前と同じ方法でログインすると、削除を取り消せます。",
  ACCOUNT_LINK_REQUIRED: "同じメールアドレスのアカウントがあります。メールのログインリンクか、これまでの方法でログインしてから、「ログインとセキュリティ」で連携してください。",
  OAUTH_FLOW_EXPIRED: "ログインの有効時間が切れました。もう一度お試しください。",
  OAUTH_FAILED: "外部サービスでログインできませんでした。",
  OAUTH_PROVIDER_ERROR: "外部サービスとの通信に失敗しました。しばらくしてからもう一度お試しください。",
  OAUTH_NOT_CONFIGURED: "この外部サービスでのログインはまだ使えません。ほかの方法でログインしてください。",
  VERIFIED_EMAIL_REQUIRED: "外部サービスで確認済みのメールアドレスが必要です。外部サービス側でメールアドレスを確認してから、もう一度お試しください。",
  ACCOUNT_CREATION_FAILED: "アカウントを作成できませんでした。もう一度お試しください。",
  provider: "外部サービスを確認できませんでした。もう一度お試しください。",
};

type LoginResult = { authenticated: boolean; restorationRequired?: boolean; redirectTo: string; theme?: Theme };

type LoginEntry = { client: { displayName: string } | null };

export function LoginPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entry, setEntry] = useState<LoginEntry | null>(null);
  const [email, setEmail] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailSentTo, setEmailSentTo] = useState<string | null>(null);
  const { providers, providerError } = useAuthProviders();
  const [search] = useSearchParams();
  const continueTo = useContinueTo();
  const feedback = useFeedback(null);

  const queryError = search.get("error");
  const requestedNext = search.get("next");
  const next = requestedNext === null ? "/app" : explicitOverviewReturnPath(authReturnPath(requestedNext));

  useEffect(() => {
    const controller = new AbortController();
    const query = requestedNext === null ? "" : `?next=${encodeURIComponent(requestedNext)}`;
    void api<LoginEntry>(`/auth/entry${query}`, { signal: controller.signal })
      .then(setEntry)
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorMessage(caught));
        setEntry({ client: null });
      });
    return () => controller.abort();
  }, [requestedNext]);

  const service = entry?.client ?? null;
  const previousMethod = providers?.previousMethod ?? null;
  const previousButtonMethod = previousMethod === "email" ? null : previousMethod;
  const featuredMethod: AuthenticationMethod = previousButtonMethod ?? (service ? "google" : "passkey");
  const orderedMethods = authenticationMethodOrder(featuredMethod);
  const verb = service ? "で続ける" : "でログイン";

  async function loginWithPasskey() {
    setBusy(true); setError(null);
    try {
      const options = await api<PublicKeyCredentialRequestOptionsJSON>("/auth/passkey/login/options");
      const response = await startAuthentication({ optionsJSON: options });
      const result = await api<LoginResult>("/auth/passkey/login/verify", { method: "POST", ...jsonBody(response) });
      if (result.theme) applyTheme(result.theme);
      if (result.restorationRequired) {
        const restorePath = authReturnPath(result.redirectTo);
        continueTo(requestedNext === null ? restorePath : `${restorePath}?next=${encodeURIComponent(next)}`);
        return;
      }
      continueTo(requestedNext === null ? authReturnPath(result.redirectTo) : next);
    } catch (caught) {
      setError(passkeyErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function requestEmailLink(event: FormEvent) {
    event.preventDefault();
    setEmailBusy(true); setError(null);
    try {
      const target = email.trim();
      await api<{ sent: boolean }>("/auth/email-login/request", {
        method: "POST",
        ...jsonBody({ email: target, ...(requestedNext === null ? {} : { next }) }),
      });
      setEmailSentTo(target);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setEmailBusy(false);
    }
  }

  if (!entry) return <LoadingScreen label="ログイン画面を準備しています" />;

  if (emailSentTo) {
    return (
      <AuthLayout>
        <AuthMark><PaperPlaneTilt size={26} /></AuthMark>
        <Heading level={1}>メールを確認</Heading>
        <p className="auth-sent-to" aria-live="polite"><b>{emailSentTo}</b><Tag tone="neutral">15分・1回のみ</Tag></p>
        <Button variant="secondary" size="lg" block onClick={() => setEmailSentTo(null)}>アドレスを変更</Button>
      </AuthLayout>
    );
  }

  return <>
    <LoginScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref="/app/support?from=account"
      onFeedback={feedback.show}
      title={service ? nameWith(service.displayName, previousMethod ? "にログイン" : "をはじめる") : "ログイン"}
      methodOrder={orderedMethods} previousMethod={previousMethod}
      passkeyLabel={`パスキー${verb}`} passkeyBusy={busy} passkeyDisabled={providers?.passkey === false} onPasskey={() => void loginWithPasskey()}
      providers={(["google", "discord", "github"] as const).map(provider => ({ id: provider, label: providerNames[provider], icon: <ProviderIcon provider={provider} />,
        actionLabel: `${providerNames[provider]} ${verb}`, disabled: providers?.[provider] !== true,
        disabledLabel: providers?.[provider] === false ? "準備中" : undefined,
        href: `/api/v1/auth/oauth/${provider}/start${requestedNext === null ? "" : `?${new URLSearchParams({ next })}`}` }))}
      onEmail={() => {}} createAccountHref={requestedNext === null ? "/register" : `/register?next=${encodeURIComponent(next)}`} hideCreateAccount={Boolean(service)}
      error={(error || providerError || queryError) ? <Notice announce tone="danger">{error ?? providerError ?? errorLabels[queryError ?? ""] ?? "ログインを完了できませんでした。"}</Notice> : undefined}
      emailForm={<form className="stack auth-email" onSubmit={(event) => void requestEmailLink(event)}>
        <div className="field">
          <label className="field__label" htmlFor="login-email">メールアドレス</label>
          <Input id="login-email" className="input" required name="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" />
        </div>
        <Button type="submit" variant="secondary" block className="login-btn login-btn--wrap" style={{ height: "auto", minHeight: "var(--ctl-h)" }} busy={emailBusy}>
          {!emailBusy && <EnvelopeSimple size={18} aria-hidden="true" />}ログインリンクを送る{previousMethod === "email" && <Tag tone="outline">前回使用</Tag>}
        </Button>
      </form>}
    />
    {feedback.dialog}
  </>;
}
