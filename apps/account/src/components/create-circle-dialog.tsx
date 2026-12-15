import { Input } from '@service-arito/ui';
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Field, FormModal, Notice } from "./ui";
import { useAccount } from "../context/account-context";
import { useAccountNavigation } from "../context/navigation-context";
import { useToast } from "../context/toast-context";
import { api, errorMessage, jsonBody } from "../lib/api";

export function CreateCircleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refresh } = useAccount();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();
  const { href } = useAccountNavigation();
  const navigate = useNavigate();
  async function create() {
    setBusy(true); setError(null);
    try {
      const created = await api<{ id: string; name: string }>("/circles", { method: "POST", ...jsonBody({ name, allowedEmailDomains: [] }) });
      await refresh(); onClose(); setName(""); showToast("サークルを作成しました。");
      navigate(href(`/app/circles/${created.id}`));
    } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  return <FormModal open={open} onClose={onClose} title="サークルを作成" submitLabel="作成" busy={busy} onSubmit={() => void create()}>
    {error && <Notice announce tone="danger">{error}</Notice>}
    <Field label="サークル名"><Input className="input" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
  </FormModal>;
}
