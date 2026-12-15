import type { SensitiveAction } from "../../shared/account-types";
export type { SensitiveAction } from "../../shared/account-types";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { api, jsonBody } from "./api";
import { ReauthenticationCancelledError } from "./passkey-errors";
import type { AccountSnapshot } from "./types";

export async function reauthenticateSensitiveAction(action: SensitiveAction): Promise<string> {
  const options = await api<PublicKeyCredentialRequestOptionsJSON>(
    "/account/me/reauthentication/options",
    { method: "POST", ...jsonBody({ action }) },
  );
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({ publicKey });
  } catch (error) {
    if (error instanceof DOMException && ["AbortError", "NotAllowedError"].includes(error.name)) {
      throw new ReauthenticationCancelledError();
    }
    throw error;
  }
  if (!(credential instanceof PublicKeyCredential)) throw new ReauthenticationCancelledError();
  const result = await api<{ authorization: string; expiresInSeconds: number }>(
    "/account/me/reauthentication/verify",
    {
      method: "POST",
      ...jsonBody({ action, response: credential.toJSON() }),
    },
  );
  return result.authorization;
}

export function reauthenticationDeviceNotice(snapshot: AccountSnapshot): string | null {
  const current = snapshot.sessions.find((session) => session.current);
  if (!current || current.authenticationMethod === "passkey") return null;
  return "この端末ではパスキーを使わずにログインしています。この端末にパスキーがないときは、本人確認の画面で「別の端末」（QRコード）を選び、パスキーを登録したスマホやPCで確認してください。";
}

export function canAddPasskeyWithEmailCode(snapshot: AccountSnapshot): boolean {
  return snapshot.passkeyAddByEmailCodeUntil !== null && snapshot.passkeyAddByEmailCodeUntil > Date.now();
}

export async function sendPasskeyAddEmailCode(): Promise<void> {
  await api("/account/me/reauthentication/email-code", { method: "POST", ...jsonBody({ action: "passkey_add" }) });
}

export async function verifyPasskeyAddEmailCode(code: string): Promise<string> {
  const result = await api<{ authorization: string; expiresInSeconds: number }>(
    "/account/me/reauthentication/email-code/verify",
    { method: "POST", ...jsonBody({ action: "passkey_add", code }) },
  );
  return result.authorization;
}
