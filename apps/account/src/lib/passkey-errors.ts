import { WebAuthnError } from "@simplewebauthn/browser";
import { errorMessage } from "./api";

const alreadyRegisteredMessage = "この端末（またはパスワードマネージャー）のパスキーは、すでにこのアカウントに登録されています。追加するときは、別の端末やセキュリティキーを使ってください。";

const cancelledMessage = "パスキーの操作を完了できませんでした。キャンセルしたか、時間切れになった可能性があります。";

export class ReauthenticationCancelledError extends Error {
  constructor() {
    super("本人確認を完了できませんでした。");
    this.name = "ReauthenticationCancelledError";
  }
}

export function passkeyErrorMessage(error: unknown): string {
  if (error instanceof ReauthenticationCancelledError) {
    return "本人確認を完了できませんでした。キャンセルしたか、時間切れになった可能性があります。この端末にパスキーがないときは、本人確認の画面で「別の端末」（QRコード）を選んでください。";
  }
  if (error instanceof DOMException && error.name === "InvalidStateError") {
    return alreadyRegisteredMessage;
  }
  if (error instanceof DOMException && ["AbortError", "NotAllowedError"].includes(error.name)) {
    return cancelledMessage;
  }
  if (
    error instanceof WebAuthnError
    && error.code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"
  ) {
    return cancelledMessage;
  }
  if (error instanceof WebAuthnError && error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return alreadyRegisteredMessage;
  }

  return errorMessage(error);
}
