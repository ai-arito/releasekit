import { useEffect, useState } from "react";
import { getService } from "@service-arito/brand";
import {
  ServiceGlyph,
  type PaletteItem,
  type PaletteAiResult,
  type PaletteSearchResult,
  type PaletteAiAvailability,
} from "@service-arito/ui";
import type {
  SavedWorkContext,
  SettingsScreenId,
} from "@service-arito/brand/contracts";
import {
  intentStatusSchema,
  intentResultSchema,
  intentSelectionSchema,
  searchResponseSchema,
} from "../../shared/unified-contracts";
import { api, ApiClientError, errorMessage, jsonBody } from "../lib/api";
import type { BannerTarget } from "../lib/banner-context";
const labels: Record<SettingsScreenId, string> = {
  "account.profile": "プロフィール",
  "account.security": "ログインとセキュリティ",
  "account.integrations": "許可したアプリ",
  "circles.list": "サークル",
  "circle.members": "メンバー",
  "circle.invitations": "招待",
  "circle.permissions": "権限",
  "circle.works": "作品",
  "circle.integrations": "API 連携",
  "circle.settings": "サークル設定",
  "work.settings": "作品設定",
};
export const paletteGroups = [
  { id: "screens", label: "画面" },
  { id: "actions", label: "操作" },
  { id: "circles", label: "サークル" },
  { id: "works", label: "作品" },
  { id: "links", label: "リンク" },
  { id: "banners", label: "バナー" },
  { id: "entries", label: "更新履歴" },
  { id: "clips", label: "エラー監視" },
  { id: "members", label: "メンバー" },
];
function settingsDestination(href: string): string {
  const url = new URL(href);
  if (
    url.origin !== "https://account.releasekit.example.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/app(?:\/[A-Za-z0-9_-]+)*\/?$/.test(url.pathname)
  )
    throw new Error("検索の移動先を確認できませんでした。");
  return url.href;
}
export function useSharedNavigation(
  accountId: string | undefined,
  target: BannerTarget | null,
  open: boolean,
  follow: (href: string) => void | Promise<void>,
) {
  const [aiAvailability, setAiAvailability] = useState<PaletteAiAvailability>({ enabled: false, reason: "確認中" });
  const context: SavedWorkContext = target
    ? {
        circleId: target.circle.id,
        workId: target.scope === "work" ? target.id : null,
      }
    : null;
  useEffect(() => {
    setAiAvailability({ enabled: false, reason: "確認中" });
    if (!open || !accountId) return;
    const controller = new AbortController();
    api("/shared/intent", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          const status = intentStatusSchema.parse(data);
          setAiAvailability(status.enabled ? { enabled: true } : { enabled: false, reason: "未設定" });
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setAiAvailability({ enabled: false, reason: errorMessage(caught) });
      });
    return () => controller.abort();
  }, [open, accountId]);
  async function search(
    query: string,
    signal: AbortSignal,
  ): Promise<PaletteSearchResult> {
    const response = searchResponseSchema.parse(
      await api("/shared/search", {
        method: "POST",
        ...jsonBody({ query, context, limit: 50 }),
        signal,
      }),
    );
    signal.throwIfAborted();
    return {
      services: response.services,
      hasMore: response.hasMore,
      items: response.results.map((result): PaletteItem => ({
        id: result.id,
        group: result.group,
        title: result.title,
        subtitle: result.subtitle,
        icon: <ServiceGlyph icon={getService(result.service).icon} size={18} />,
        onSelect: () => follow(result.href),
      })),
    };
  }
  async function ai(
    query: string,
    signal: AbortSignal,
  ): Promise<PaletteAiResult> {
    const scope = context
      ? {
          circleId: context.circleId,
          ...(context.workId ? { workId: context.workId } : {}),
        }
      : {};
    let response;
    try {
      response = intentResultSchema.parse(
        await api("/shared/intent", {
          method: "POST",
          ...jsonBody({ text: query, ...scope }),
          signal,
        }),
      );
    } catch (caught) {
      const reasons: Record<string, string> = {
        INTENT_NAVIGATION_NOT_CONFIGURED: "未設定",
        INTENT_NAVIGATION_BUDGET_EXCEEDED: "予算上限",
        INTENT_NAVIGATION_AI_BUSY: "混雑",
        INTENT_NAVIGATION_AI_UNAVAILABLE: "取得失敗",
        RATE_LIMITED: "利用制限",
      };
      if (!signal.aborted && caught instanceof ApiClientError && reasons[caught.code]) setAiAvailability({ enabled: false, reason: reasons[caught.code] });
      throw caught;
    }
    signal.throwIfAborted();
    return {
      outcome: response.outcome,
      items: response.screenIds.map((screenId) => ({
        id: `account:screen:${screenId}`,
        group: "screens",
        title: labels[screenId],
        onSelect: async () => {
          const selected = intentSelectionSchema.parse(
            await api(`/shared/intent/${response.requestId}/select`, {
              method: "POST",
              ...jsonBody({ screenId, ...scope }),
            }),
          );
          const url = new URL(selected.path, "https://account.releasekit.example.com");
          await follow(settingsDestination(url.href));
        },
      })),
    };
  }
  return { search, ai, aiAvailability };
}
