import { defaultHomePath, explicitOverviewReturnPath } from "../../../shared/account-types";
import { parseAuthReturnPath } from "../../../shared/auth-return-path";
import { trackFunnelEvent } from "../../lib/analytics";
import { Heading } from '@astryxdesign/core/Heading';
import { Input } from '@service-arito/ui';
import { Fingerprint } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ActionLink, Button, LoadingScreen, Notice } from "../../components/ui";
import { AuthErrorState, AuthLayout, AuthMark } from "../../components/auth-layout";
import { useToast } from "../../context/toast-context";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import { authReturnPath, useContinueTo } from "../../lib/auth-return";
import { passkeyErrorMessage } from "../../lib/passkey-errors";
import type { AccountSnapshot } from "../../lib/types";

type RegisterMode =
  | { status: "checking" }
  | { status: "signup" }
  | { status: "account"; account: AccountSnapshot }
  | { status: "reauth" | "expired"; message: string }
  | { status: "error"; message: string };

export function PasskeyRegisterPage() {
  const [mode, setMode] = useState<RegisterMode>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [displayNameError, setDisplayNameError] = useState<string | null>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const continueTo = useContinueTo();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const parsedNext = parseAuthReturnPath(search.get("next") ?? "");
  const next = parsedNext && explicitOverviewReturnPath(parsedNext);
  const loginPath = next ? "/login?next=" + encodeURIComponent(next) : "/login";
  const { showToast } = useToast();

  useEffect(() => {
    const controller = new AbortController();
    setMode({ status: "checking" });
    void api<AccountSnapshot>("/account/me", { signal: controller.signal })
      .then((account) => setMode(account.passkeyBootstrapRequiresReauth
        ? { status: "reauth", message: "ログインから時間が経ったため、もう一度ログインしてからパスキーを登録してください。" }
        : { status: "account", account }))
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof ApiClientError && caught.status === 401) {
          setMode({ status: "signup" });
          return;
        }
        setMode({ status: "error", message: errorMessage(caught) });
      });
    return () => controller.abort();
  }, [attempt]);

  async function createPasskey(options: PublicKeyCredentialCreationOptionsJSON) {
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
    const credential = await navigator.credentials.create({ publicKey });
    if (!(credential instanceof PublicKeyCredential)) {
      throw new DOMException("パスキーの操作が完了しませんでした。", "NotAllowedError");
    }
    return credential.toJSON();
  }

  async function logout(destination: string) {
    setBusy(true);
    setError(null);
    try {
      await api("/auth/logout", { method: "POST", ...jsonBody({ scope: "all" }) });
      navigate(destination, { replace: true });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function register(event: FormEvent) {
    event.preventDefault();
    if (mode.status === "signup" && displayName.trim() === "") {
      setDisplayNameError("表示名を入力してください。");
      displayNameRef.current?.focus();
      return;
    }
    setDisplayNameError(null);
    setBusy(true); setError(null);
    try {
      if (mode.status === "account") {
        const nextPath = next ?? defaultHomePath(mode.account.user.defaultHomeService);
        if (mode.account.passkeys.length > 0) {
          continueTo(nextPath);
          return;
        }
        const options = await api<PublicKeyCredentialCreationOptionsJSON>(
          "/account/me/passkeys/bootstrap/options",
          { method: "POST" },
        );
        const response = await createPasskey(options);
        await api("/account/me/passkeys", { method: "POST", ...jsonBody({ response }) });
        showToast("パスキーを登録しました。");
        continueTo(nextPath);
        return;
      }
      const options = await api<PublicKeyCredentialCreationOptionsJSON>("/auth/passkey/registration/options", {
        method: "POST",
        ...jsonBody({ displayName }),
      });
      const response = await createPasskey(options);
      const result = await api<{ userId: string; redirectTo: string }>("/auth/passkey/registration/verify", { method: "POST", ...jsonBody(response) });
      trackFunnelEvent("registration_complete", { method: "passkey" });
      showToast("パスキーを登録しました。");
      continueTo(authReturnPath(result.redirectTo));
    } catch (caught) {
      if (caught instanceof ApiClientError) {
        if (mode.status === "account" && caught.status === 401 &&
          ["RECENT_LOGIN_REQUIRED", "AUTHENTICATION_REQUIRED", "ACCOUNT_INACTIVE"].includes(caught.code)) {
          setMode({ status: "reauth", message: caught.message });
          return;
        }
        if (mode.status === "signup" && ["SIGNUP_SESSION_EXPIRED", "SIGNUP_SESSION_REQUIRED"].includes(caught.code)) {
          setMode({ status: "expired", message: caught.message });
          return;
        }
      }
      setError(passkeyErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (mode.status === "checking") return <LoadingScreen label="登録の状態を確認しています" />;
  if (mode.status === "error") {
    return (
      <AuthErrorState title="続けられませんでした" message={mode.message}>
        <Button size="lg" block onClick={() => setAttempt((current) => current + 1)}>再試行</Button>
      </AuthErrorState>
    );
  }

  if (mode.status === "reauth" || mode.status === "expired") {
    return (
      <AuthLayout>
        <div className="auth-form">
          <AuthMark><Fingerprint size={26} /></AuthMark>
          <Heading level={1}>パスキーを登録</Heading>
          <Notice announce tone="danger">{error ?? mode.message}</Notice>
          {mode.status === "reauth" ? (
            <Button size="lg" block busy={busy} onClick={() => void logout(loginPath)}>もう一度ログイン</Button>
          ) : (
            <ActionLink size="lg" block to="/register">登録をやり直す</ActionLink>
          )}
        </div>
      </AuthLayout>
    );
  }

  if (mode.status === "account") {
    return (
      <AuthLayout>
        <form className="auth-form" onSubmit={(event) => void register(event)}>
          <AuthMark><Fingerprint size={26} /></AuthMark>
          <Heading level={1}>パスキーを登録</Heading>
          <p className="auth-text">この端末の PIN・顔認証・指紋などで安全にログインできます。</p>
          {error && <Notice announce tone="danger">{error}</Notice>}
          <Button type="submit" size="lg" block busy={busy}>{!busy && <Fingerprint size={18} aria-hidden="true" />}この端末で作成</Button>
          <Button type="button" variant="ghost" size="lg" block disabled={busy} onClick={() => void logout("/login")}>ログアウト</Button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <form className="auth-form" noValidate onSubmit={(event) => void register(event)}>
        <AuthMark><Fingerprint size={26} /></AuthMark>
        <Heading level={1}>名前とパスキー</Heading>
        <p className="auth-text">この端末の PIN・顔認証・指紋などで安全にログインできます。</p>
        {error && <Notice announce tone="danger">{error}</Notice>}
        <div className="field">
          <label className="field__label" htmlFor="display-name">表示名</label>
          <Input
            ref={displayNameRef}
            id="display-name"
            className="input"
            required
            name="displayName"
            autoComplete="name"
            maxLength={80}
            value={displayName}
            onChange={(event) => { setDisplayName(event.target.value); setDisplayNameError(null); }}
            placeholder="山田 花子"
            aria-invalid={displayNameError ? true : undefined}
            aria-describedby={displayNameError ? "display-name-error display-name-hint" : "display-name-hint"}
          />
          {displayNameError && <span id="display-name-error" className="field__error" role="alert">{displayNameError}</span>}
          <span id="display-name-hint" className="field__hint">サークルのメンバーや、招待した相手に表示されます。あとから変更できます。</span>
        </div>
        <Button type="submit" size="lg" block busy={busy}>{!busy && <Fingerprint size={18} aria-hidden="true" />}この端末で作成</Button>
      </form>
    </AuthLayout>
  );
}
