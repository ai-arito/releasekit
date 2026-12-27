import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CommandPalette, ServiceGlyph, type PaletteItem, type PaletteAiAvailability } from "@service-arito/ui";
import { getService } from "@service-arito/brand";
import type { SavedWorkContext, PaletteSearchResponse, IntentNavigationStatus, IntentNavigationResult, IntentNavigationSelection } from "@service-arito/brand/contracts";
import { settingsScreen } from "../../shared/settings-navigation";
import { api, ApiClientError, jsonBody } from "../lib/api";

const groups = [
  ["screens", "画面"], ["actions", "操作"], ["circles", "サークル"], ["works", "作品"],
  ["links", "リンク"], ["banners", "バナー"], ["entries", "更新履歴"], ["clips", "エラー監視"], ["members", "メンバー"],
].map(([id, label]) => ({ id: id!, label: label! }));
const unavailableAiReasons: Record<string, string> = {
  INTENT_NAVIGATION_NOT_CONFIGURED: "未設定",
  INTENT_NAVIGATION_BUDGET_EXCEEDED: "予算上限",
  INTENT_NAVIGATION_AI_UNAVAILABLE: "取得失敗",
  INTENT_NAVIGATION_AI_BUSY: "混雑",
  RATE_LIMITED: "利用制限",
};
export function AccountPalette({ open, onClose, context }: { open: boolean; onClose: () => void; context: SavedWorkContext }) {
  const navigate = useNavigate();
  const location = useLocation();
  const generation = useRef(0);
  useEffect(() => { generation.current += 1; return () => { generation.current += 1; }; }, [open, location.key]);
  const [ai, setAi] = useState<PaletteAiAvailability>({ enabled: false, reason: "確認中" });
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setAi({ enabled: false, reason: "確認中" });
    void api<IntentNavigationStatus>("/navigation/intent", { signal: abort.signal }).then(status => { if (!abort.signal.aborted) setAi(status.enabled ? { enabled: true } : { enabled: false, reason: "未設定" }); }).catch(error => { if (!abort.signal.aborted) setAi({ enabled: false, reason: error.message }); });
    return () => abort.abort();
  }, [open]);
  const target = context ? { circleId: context.circleId, ...(context.workId ? { workId: context.workId } : {}) } : {};
  return <CommandPalette open={open} onClose={onClose} groups={groups} items={[]}
    onSearch={async (query, signal) => {
      const response = await api<PaletteSearchResponse>("/navigation/search", { method: "POST", signal, ...jsonBody({ query, context, limit: 50 }) });
      signal.throwIfAborted();
      return { services: response.services, hasMore: response.hasMore, items: response.results.map((result): PaletteItem => ({ ...result, icon: <ServiceGlyph icon={getService(result.service).icon} size={20} />, onSelect: () => {
        const url = new URL(result.href);
        const options = result.id.startsWith(`${result.service}:action:create-`) ? { state: { create: true } } : undefined;
        if (result.service === "account") navigate(url.pathname + url.search, result.id === "account:action:invite" ? { state: { invite: true } } : options);
        else if (result.service === "li1") navigate(`/app/links${url.search}`, options);
        else if (result.service === "banner") navigate(`/app/banners${url.search}`, options);
        else if (result.service === "logset") navigate(`/app/changelogs${url.search}`, options);
        else if (result.service === "clip") {
          const clipPath = url.pathname.startsWith("/app/projects/")
            ? `/app/clip${url.pathname.slice("/app".length)}`
            : "/app/clip";
          navigate(`${clipPath}${url.search}`);
        }
        else window.location.assign(url.href);
      } })) };
    }}
    aiAvailability={ai}
    onAiSearch={async (text, signal) => {
      let result: IntentNavigationResult;
      try {
        result = await api<IntentNavigationResult>("/navigation/intent", { method: "POST", signal, ...jsonBody({ text, ...target }) });
      } catch (error) {
        if (!signal.aborted && error instanceof ApiClientError && unavailableAiReasons[error.code]) setAi({ enabled: false, reason: unavailableAiReasons[error.code] });
        throw error;
      }
      signal.throwIfAborted();
      return { outcome: result.outcome, items: result.screenIds.map((screenId): PaletteItem => ({ id: `ai:${screenId}`, group: "screens", title: settingsScreen(screenId).label, onSelect: async () => {
        const requestGeneration = generation.current;
        const selected = await api<IntentNavigationSelection>(`/navigation/intent/${result.requestId}/select`, { method: "POST", ...jsonBody({ screenId, ...target }) });
        if (generation.current === requestGeneration) navigate(selected.path);
      } })) };
    }} />;
}
