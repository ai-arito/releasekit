import { Input } from '@service-arito/ui';
import { useUnsavedChanges, useNavigationGuard } from "@service-arito/ui";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Field, FormModal, Notice } from "./ui";
import { useAccount } from "../context/account-context";
import { useToast } from "../context/toast-context";
import { createAccountNavigation } from "../lib/account-navigation";
import { api, errorMessage, jsonBody } from "../lib/api";

export function CreateWorkDialog({ circleId, open, onClose }: { circleId: string; open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();
  const { refresh } = useAccount();
  const { confirm } = useNavigationGuard();
  const location = useLocation();
  const navigate = useNavigate();
  useUnsavedChanges(open && name !== "");
  const close = () => confirm(() => { setName(""); setError(null); onClose(); });
  async function save() {
    setBusy(true); setError(null);
    try {
      const created = await api<{ id: string }>(`/circles/${circleId}/works`, { method: "POST", ...jsonBody({ name, primaryLocale: "ja", locales: ["ja"] }) });
      await refresh();
      setName(""); onClose(); showToast("作品を作成しました。");
      const nextNav = createAccountNavigation(location, { circleId, workId: created.id });
      navigate(nextNav.href(`/app/circles/${circleId}/works/${created.id}`));
    } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  return <FormModal open={open} onClose={close} title="作品を作成" submitLabel="作成" busy={busy} onSubmit={() => void save()}>
    {error && <Notice announce tone="danger">{error}</Notice>}
    <Field label="作品名" hint="既定の言語「日本語」が自動で設定されます（あとから変更できます）。">
      <Input className="input" required autoFocus maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
    </Field>
  </FormModal>;
}
