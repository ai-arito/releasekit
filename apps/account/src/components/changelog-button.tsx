import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChangelogModal, type ChangelogEntry } from "@service-arito/ui";
import { version as APP_VERSION } from "../../package.json";

const CHANGELOG_URL = "https://logset.releasekit.example.com/o/3HYeQHwMPjebtZEk.json";
type Changelog = { primaryLocale: string; entries: { version: string; localizations: Record<string, { title?: string | null; content: string }>; updateType?: string; publishedAt: string }[] };
let cached: Changelog | undefined;
async function loadChangelog() {
  if (cached) return cached;
  const response = await fetch(CHANGELOG_URL, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("更新履歴を読み込めませんでした。");
  return await response.json() as Changelog;
}
const dateFormat = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Tokyo" });
export function useChangelog() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const pending = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function show() {
    if (pending.current) return;
    pending.current = true;
    setOpen(true); setLoading(true); setError(null);
    try {
      const changelog = await loadChangelog();
      setEntries([...changelog.entries].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).map(entry => {
        const text = entry.localizations[changelog.primaryLocale];
        if (!text) throw new Error("更新履歴を確認できませんでした。");
        return { version: entry.version, date: dateFormat.format(new Date(entry.publishedAt)), type: entry.updateType, title: text.title ?? undefined, body: <p className="changelog__content">{text.content}</p> };
      }));
      cached = changelog;
    } catch (error) { setError(error instanceof Error ? error.message : "更新履歴を読み込めませんでした。"); }
    finally { pending.current = false; setLoading(false); }
  }
  return { version: APP_VERSION, show: () => void show(), dialog: createPortal(<ChangelogModal open={open} onClose={() => setOpen(false)} currentVersion={APP_VERSION} entries={entries} loading={loading} error={error} onRetry={() => void show()} />, document.body) };
}
export function ChangelogButton() {
  const changelog = useChangelog();
  return <><button type="button" className="feedback-link" onClick={changelog.show} aria-label={`バージョン ${APP_VERSION}・更新履歴を開く`}>v{APP_VERSION} 更新履歴</button>{changelog.dialog}</>;
}
