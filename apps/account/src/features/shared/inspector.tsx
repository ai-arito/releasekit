import { useEffect, useState } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import { IconButton } from "@service-arito/ui";
import { useCopyWithToast } from "./hooks";

function readPreference(key: string) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

export function useInspectorPreference(key: string) {
  const [preference, setPreference] = useState(() => ({ key, value: readPreference(key) }));
  if (preference.key !== key) setPreference({ key, value: readPreference(key) });
  function save(value: string) {
    setPreference({ key, value });
    try { localStorage.setItem(key, value); }
    catch { /* Keep the selection for this view when storage is unavailable. */ }
  }
  return [preference.value, save] as const;
}

export function CopyDestination({ label, url }: { label: string; url: string }) {
  const copy = useCopyWithToast();
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return <IconButton label={`${label} をコピー`} title={copied === url ? "コピーしました" : `${label} をコピー`}
    disabled={!url} onClick={async () => { if (await copy(label, url)) setCopied(url); }}>
    {copied === url ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
  </IconButton>;
}
