import { Key } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { Notice } from "./ui";
import { useAccount } from "../context/account-context";
import { useAccountNavigation } from "../context/navigation-context";
import { passkeyErrorMessage, ReauthenticationCancelledError } from "../lib/passkey-errors";
import { canAddPasskeyWithEmailCode, reauthenticationDeviceNotice } from "../lib/sensitive-action";

export function ReauthenticationNotice({ error, lead }: { error: unknown; lead?: string }) {
  const { snapshot } = useAccount();
  const { href } = useAccountNavigation();
  const target = new URL(href("/app/account/security"), window.location.origin);
  target.searchParams.set("add", "passkey");
  const addHere = canAddPasskeyWithEmailCode(snapshot)
    ? <Link className="link" to={target.pathname + target.search}>メールの確認コードで、この端末にパスキーを作成</Link>
    : null;
  if (error !== null) {
    return (
      <Notice announce tone="danger">
        <p>{typeof error === "string" ? error : passkeyErrorMessage(error)}</p>
        {error instanceof ReauthenticationCancelledError && <p>{addHere}</p>}
      </Notice>
    );
  }
  const text = [lead, reauthenticationDeviceNotice(snapshot)].filter((part): part is string => Boolean(part)).join("");
  if (text === "") return null;
  return <Notice icon={<Key size={20} aria-hidden="true" />}><p>{text}</p>{addHere && <p>{addHere}</p>}</Notice>;
}
