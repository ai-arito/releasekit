import { ActionLink } from './ui';
import { Fingerprint } from "@phosphor-icons/react";

import { useState } from "react";

import { Button, Notice } from "./ui";
import { useAccount } from "../context/account-context";
import { useAccountNavigation } from "../context/navigation-context";
import { api, errorMessage } from "../lib/api";
import { formatDate } from "../lib/format";

export function EmailCodePasskeyReviewNotice({ linkToSecurity }: { linkToSecurity: boolean }) {
  const { snapshot, refresh } = useAccount();
  const { href } = useAccountNavigation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passkeys = snapshot.passkeys.filter((passkey) => snapshot.emailCodePasskeysToReview.includes(passkey.id));
  if (passkeys.length === 0) return null;
  async function acknowledge() {
    setBusy(true); setError(null);
    try { await api("/account/me/passkeys/email-code-review", { method: "POST" }); await refresh(); }
    catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  return (
    <>
      <Notice icon={<Fingerprint size={20} aria-hidden="true" />} actions={<>
        {linkToSecurity && <ActionLink variant={"secondary"} size={"sm"} to={href("/app/account/security")}>パスキーを確認</ActionLink>}
        <Button variant="ghost" size="sm" busy={busy} onClick={() => void acknowledge()}>心当たりがある</Button>
      </>}>
        <p>メールの確認コードで追加されたパスキーがあります：{passkeys.map((passkey) => `${passkey.name}（${formatDate(passkey.createdAt)}${passkey.createdOn === null ? "" : `・${passkey.createdOn}`}）`).join("、")}。心当たりがなければ削除してください。</p>
      </Notice>
      {error && <Notice announce tone="danger">{error}</Notice>}
    </>
  );
}
