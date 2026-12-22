import { copyText } from "../../shared/clipboard";
import { useEffect, useState } from "react";
import { Input } from "@service-arito/ui";
export function ManualCopy({ url }: { url: string }) {
  return <label className="field"><span className="field__hint">URL を選択してコピーしてください。</span>
    <Input className="input" aria-label="手動コピー用の固定 URL" value={url} readOnly onFocus={event => event.currentTarget.select()} />
  </label>;
}

export function useCopy(text: string, onFailure?: () => void) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_600);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    setFailed(false);
    if (await copyText(text)) setCopied(true);
    else {
      setFailed(true);
      onFailure?.();
    }
  }
  return { copied, failed, copy };
}
