import type { ReactNode } from "react";
import { Copy } from "@phosphor-icons/react";
import { IconButton } from "@service-arito/ui";
import { useToast } from "../../../context/toast-context";

export function CodeBlock({ text, label, children }: { text: string; label: string; children?: ReactNode }) {
  const { showToast } = useToast();
  const copy = () =>
    void navigator.clipboard
      .writeText(text)
      .then(
        () => showToast(`${label}をコピーしました`),
        () => showToast("コピーできませんでした"),
      );
  return (
    <div className="clip-code">
      <IconButton label={`${label}をコピー`} title="コピー" className="clip-code__copy" onClick={copy}>
        <Copy size={15} aria-hidden="true" />
      </IconButton>
      <pre tabIndex={0} role="region" aria-label={label}>
        <code>{children ?? text}</code>
      </pre>
    </div>
  );
}
