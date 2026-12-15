import { useEffect, useRef } from "react";
import { ArrowClockwise } from "@phosphor-icons/react";
import { Button, buttonClass } from "@service-arito/ui";
import { Notice } from "./notice";

export function ReauthNotice({
  pendingAction = null,
  savedResult = false,
  impact: customImpact,
}: {
  pendingAction?: "save" | "delete" | "clear" | null;
  savedResult?: boolean;
  impact?: string;
}) {
  const impactRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    impactRef.current?.focus();
  }, [pendingAction, savedResult]);
  const impact = customImpact ?? (savedResult
    ? "再ログイン後、保存済みの内容を確認できます。"
    : pendingAction === "delete"
      ? "再ログイン後、このバナーを削除します。"
      : pendingAction === "clear"
        ? "再ログイン後、推奨設定を解除します。"
        : pendingAction === "save"
          ? "入力を保持し、再ログイン後に保存します。"
          : "入力内容は保持されます。");
  return (
    <Notice
      title="ログインの有効期限が切れました"
      actions={
        <a
          className={buttonClass({ variant: "secondary", size: "sm" })}
          href="/login"
          target="_blank"
          rel="noopener noreferrer"
        >
          再ログイン
        </a>
      }
    >
      <p className="banner-impact" role="note" tabIndex={-1} ref={impactRef}>
        <ArrowClockwise size={16} aria-hidden="true" />
        <span className="banner-impact__copy">{impact}</span>
      </p>
    </Notice>
  );
}

export function RetryNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <Notice
      actions={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <ArrowClockwise size={16} aria-hidden="true" />
          再試行
        </Button>
      }
    >
      ログイン状態と権限を確認できませんでした
    </Notice>
  );
}
