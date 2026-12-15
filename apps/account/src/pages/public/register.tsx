import { Heading } from '@astryxdesign/core/Heading';
import { Tag, Input } from '@service-arito/ui';
import { Clock, EnvelopeSimple, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ActionLink, Avatar, Button, Notice } from "../../components/ui";
import { AuthLayout, AuthMark } from "../../components/auth-layout";
import { ProviderAuthButton } from "../../components/auth-method-button";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { oauthProviders } from "../../lib/auth-methods";
import { useAuthProviders } from "../../lib/auth-providers";
import { authReturnPath } from "../../lib/auth-return";

type DeliveryStatus = "queued" | "sending" | "retrying" | "sent" | "failed";

type Delivery = {
  requestId: string;
  email: string;
  via: "email" | "invitation";
  status: DeliveryStatus;
  requestedAt: number;
};

type InvitationContext = {
  circle: { name: string; iconUrl: string | null } | null;
  targetEmail: string | null;
  unavailableReason: string | null;
};

type RegistrationResult =
  | { requestId: string; status: "queued" }
  | { requestId: string; status: "verified" };

const resendDelaySeconds = 60;
const pollingLimitMilliseconds = 2 * 60 * 1_000;

export function RegisterPage() {
  const [busy, setBusy] = useState(false);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [delayed, setDelayed] = useState(false);
  const [secondsUntilResend, setSecondsUntilResend] = useState(resendDelaySeconds);
  const [email, setEmail] = useState("");
  const [emailVerificationNonce, setEmailVerificationNonce] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invitationContext, setInvitationContext] = useState<InvitationContext | null>(null);
  const statusHeadingRef = useRef<HTMLHeadingElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const emailVerificationTokenRef = useRef<HTMLInputElement>(null);
  const [search] = useSearchParams();
  const { providers, providerError } = useAuthProviders();
  const invitation = search.get("invitation") ?? undefined;
  const requestedNext = search.get("next");
  const next = requestedNext === null ? undefined : authReturnPath(requestedNext);
  const oauthParams = {
    ...(invitation ? { invitation } : {}),
    ...(next ? { next } : {}),
  };

  async function refreshEmailVerificationChallenge(signal?: AbortSignal) {
    setEmailVerificationNonce(null);
    if (emailVerificationTokenRef.current) emailVerificationTokenRef.current.value = "";
    try {
      const result = await api<{ nonce: string }>("/auth/registration/email-verification/challenge", {
        method: "POST",
        signal,
      });
      setEmailVerificationNonce(result.nonce);
    } catch {
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refreshEmailVerificationChallenge(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!invitation) return;
    const controller = new AbortController();
    void api<InvitationContext>(`/invitations/${encodeURIComponent(invitation)}`, { signal: controller.signal })
      .then(setInvitationContext)
      .catch(() => {
      });
    return () => controller.abort();
  }, [invitation]);

  useEffect(() => {
    if (!delivery) return;
    statusHeadingRef.current?.focus();
  }, [delivery?.requestId]);

  useEffect(() => {
    if (!delivery) return;
    const requestedAt = delivery.requestedAt;
    const delayedTimer = window.setTimeout(() => setDelayed(true), 12_000);
    const countdownTimer = window.setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - requestedAt) / 1_000);
      setSecondsUntilResend(Math.max(0, resendDelaySeconds - elapsedSeconds));
    }, 1_000);
    return () => {
      window.clearTimeout(delayedTimer);
      window.clearInterval(countdownTimer);
    };
  }, [delivery?.requestId, delivery?.requestedAt]);

  useEffect(() => {
    if (!delivery || delivery.status === "sent" || delivery.status === "failed") return;
    const requestId = delivery.requestId;
    const startedAt = Date.now();
    const controller = new AbortController();
    let stopped = false;
    let pollTimer: number | undefined;

    async function pollStatus() {
      try {
        const result = await api<{ status: DeliveryStatus }>(
          `/auth/registration/request/${encodeURIComponent(requestId)}/status`,
          { signal: controller.signal },
        );
        if (stopped) return;
        setDelivery((current) => current?.requestId === requestId
          ? { ...current, status: result.status }
          : current);
        if (result.status === "sent" || result.status === "failed") {
          setDelayed(false);
          return;
        }
      } catch {
        if (stopped) return;
      }

      const elapsed = Date.now() - startedAt;
      if (elapsed >= pollingLimitMilliseconds) {
        setDelayed(true);
        return;
      }
      pollTimer = window.setTimeout(() => void pollStatus(), elapsed < 15_000 ? 1_500 : 5_000);
    }

    pollTimer = window.setTimeout(() => void pollStatus(), 700);
    return () => {
      stopped = true;
      controller.abort();
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    };
  }, [delivery?.requestId, delivery?.status]);

  function startDelivery(requestId: string, shownEmail: string, via: Delivery["via"], status: DeliveryStatus) {
    setDelayed(false);
    setSecondsUntilResend(resendDelaySeconds);
    setDelivery({ requestId, email: shownEmail, via, status, requestedAt: Date.now() });
  }

  async function requestInvitationEmail(maskedEmail: string) {
    if (!invitation) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ requestId: string; status: "queued" }>("/auth/registration/invitation-request", {
        method: "POST",
        ...jsonBody({ invitationToken: invitation, ...(next ? { next } : {}) }),
      });
      startDelivery(result.requestId, maskedEmail, "invitation", result.status);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function requestConfirmationEmail(targetEmail: string, emailVerificationToken?: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await api<RegistrationResult>("/auth/registration/request", {
        method: "POST",
        ...jsonBody({
          email: targetEmail,
          ...(invitation ? { invitationToken: invitation } : {}),
          ...(next ? { next } : {}),
          ...(emailVerificationToken ? { emailVerificationToken } : {}),
        }),
      });
      if (result.status === "verified") {
        window.location.assign("/register/passkey");
        return;
      }
      startDelivery(result.requestId, targetEmail.trim(), "email", result.status);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const emailVerificationToken = emailVerificationTokenRef.current?.value.trim();
    await requestConfirmationEmail(email, emailVerificationToken || undefined);
  }

  function changeEmail() {
    setDelivery(null);
    setDelayed(false);
    setError(null);
    void refreshEmailVerificationChallenge();
    window.setTimeout(() => emailInputRef.current?.focus(), 0);
  }

  const isPending = delivery?.status === "queued" || delivery?.status === "sending" || delivery?.status === "retrying";
  const isDelayed = isPending && (delayed || delivery?.status === "retrying");
  const canResend = delivery?.status === "failed" || secondsUntilResend === 0;

  if (delivery) {
    return (
      <AuthLayout>
        <AuthMark>
          {delivery.status === "failed" ? <WarningCircle size={26} /> : isDelayed ? <Clock size={26} /> : <EnvelopeSimple size={26} />}
        </AuthMark>
        <Heading level={1} ref={statusHeadingRef} tabIndex={-1}>
          {delivery.status === "failed" ? "メールを送信できませんでした" : "メールを確認"}
        </Heading>
        <p className="auth-sent-to" aria-live="polite" aria-busy={isPending}>
          <b>{delivery.email}</b>
          {delivery.status === "sent" && <Tag tone="neutral">30分有効</Tag>}
          {isDelayed && <Tag tone="warning">送信に時間がかかっています</Tag>}
          {isPending && !isDelayed && <Tag tone="neutral">送信中</Tag>}
        </p>
        {delivery.status !== "failed" && (
          <p className="auth-text">届いたメール内のリンクを開くと登録を続けられます。届かない場合は迷惑メールフォルダも確認してください。</p>
        )}
        {error && <Notice announce tone="danger">{error}</Notice>}
        <div className="stack">
          <Button
            variant="secondary"
            size="lg"
            block
            busy={busy}
            disabled={!canResend}
            onClick={() => void (delivery.via === "invitation" ? requestInvitationEmail(delivery.email) : requestConfirmationEmail(delivery.email))}
          >
            {canResend ? "再送" : `再送 ${secondsUntilResend}秒`}
          </Button>
          <Button variant="ghost" size="lg" block disabled={busy} onClick={changeEmail}>{delivery.via === "invitation" ? "別の方法で登録" : "アドレスを変更"}</Button>
        </div>
      </AuthLayout>
    );
  }

  const invitedEmail = invitationContext?.targetEmail && invitationContext.unavailableReason === null
    ? invitationContext.targetEmail
    : null;

  return (
    <AuthLayout form>
      <Heading level={1}>アカウントを作成</Heading>
      {invitationContext?.circle && (
        <div className="auth-context" role="note">
          <Avatar name={invitationContext.circle.name} src={invitationContext.circle.iconUrl} size="md" square />
          <span className="auth-context__text"><b>{invitationContext.circle.name}への招待</b></span>
        </div>
      )}
      {(error || providerError) && <Notice announce tone="danger">{error ?? providerError}</Notice>}
      {invitedEmail && <>
        <Button className="login-btn" block busy={busy} onClick={() => void requestInvitationEmail(invitedEmail)}>
          {!busy && <EnvelopeSimple size={18} aria-hidden="true" />}招待を受けたアドレスで登録
        </Button>
        <p className="auth-text">{invitedEmail} あてに確認メールを送ります。ほかのアドレスでは、この招待で参加できません。</p>
        <p className="or">または</p>
      </>}
      <div className="stack">
        {oauthProviders.map((provider) => <ProviderAuthButton key={provider} provider={provider} providers={providers} params={oauthParams} verb="で登録" featured={false} />)}
      </div>
      <p className="or">または</p>
      <form className="stack auth-email" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="field__label" htmlFor="register-email">メールアドレス</label>
          <Input ref={emailInputRef} id="register-email" className="input" required name="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" />
        </div>
        {emailVerificationNonce && (
          <input
            ref={emailVerificationTokenRef}
            type="hidden"
            name="emailVerificationToken"
            autoComplete="email-verification-token"
            nonce={emailVerificationNonce}
          />
        )}
        <Button type="submit" variant="secondary" block className="login-btn" busy={busy}>{!busy && <EnvelopeSimple size={18} aria-hidden="true" />}メールで登録</Button>
      </form>
      <p className="legal-notice auth-consent">登録すると、<Link className="link" to="/terms">利用規約</Link>と<Link className="link" to="/privacy">プライバシーポリシー</Link>に同意したものとみなします。</p>
      <div className="outside__links">
        <ActionLink variant="secondary" block to={next ? `/login?next=${encodeURIComponent(next)}` : "/login"}>ログイン</ActionLink>
      </div>
    </AuthLayout>
  );
}
