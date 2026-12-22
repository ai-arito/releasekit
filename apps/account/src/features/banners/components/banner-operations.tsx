import { useLayoutEffect, useMemo } from "react";
import { Button } from "@service-arito/ui";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { Notice } from "./notice";
import { api, ApiClientError } from "../lib/api";
import type { BannerTarget } from "../lib/banner-context";
import { OperationScope } from "../lib/operation-scope";
import type { ManagedBanner } from "../lib/types";

export function useOperationScope(key: string) {
  const scope = useMemo(() => new OperationScope(), [key]);
  useLayoutEffect(() => () => scope.cancel(), [scope]);
  return scope;
}

export type BannerConflict = "updated" | "deleted";

export function isBannerConflict(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409 && error.code === "BANNER_CONFLICT";
}

export async function fetchLatestBanner(
  context: BannerTarget,
  bannerId: string,
  signal: AbortSignal,
): Promise<ManagedBanner | null> {
  const path = context.scope === "circle"
    ? `/circles/${encodeURIComponent(context.id)}/banners`
    : `/banners?${new URLSearchParams({ workId: context.id })}`;
  const banners = await api<ManagedBanner[]>(path, { signal });
  return banners.find((banner) => banner.id === bannerId) ?? null;
}

export function ConflictNotice({ conflict, busy, discardsInput, onReload }: {
  conflict: BannerConflict;
  busy: boolean;
  discardsInput: boolean;
  onReload: () => void;
}) {
  if (conflict === "deleted") return <Notice>このバナーは別の操作で削除されています。</Notice>;
  return (
    <Notice
      title="別の操作で更新されています"
      actions={
        <Button variant="secondary" size="sm" busy={busy} aria-describedby={discardsInput ? "banner-conflict-impact" : undefined} onClick={onReload}>
          最新の内容を読み込む
        </Button>
      }
    >
      {discardsInput && <p className="banner-impact" id="banner-conflict-impact" role="note" tabIndex={-1}><ArrowsClockwise size={16} aria-hidden="true" /><span className="banner-impact__copy">再読み込みで入力内容を破棄します。</span></p>}
    </Notice>
  );
}
