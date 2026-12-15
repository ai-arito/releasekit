import { ChangelogModal, buttonClass, type ChangelogEntry } from "@service-arito/ui";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { version } from "../../package.json";

const CHANGELOG_URL = "https://logset.releasekit.example.com/o/Y4kqpfxaa9x-lECb.json";
const entrySchema = z.object({ version: z.string(), localizations: z.record(z.string(), z.object({ title: z.string().nullable().optional(), content: z.string() })),
  updateType: z.string().optional(), publishedAt: z.string().refine(value => Number.isFinite(Date.parse(value))) });
const schema = z.object({ primaryLocale: z.string(), entries: z.array(entrySchema) }).refine(value => value.entries.every(entry => entry.localizations[value.primaryLocale]));
const dateFormat = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Tokyo" });
export function useChangelog() {
  const [open, setOpen] = useState(false), [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loading, setLoading] = useState(false), [error, setError] = useState<string>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  async function load() {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(undefined); setEntries([]);
    try {
      const response = await fetch(CHANGELOG_URL, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      if (!response.ok) throw new Error();
      const data = schema.parse(await response.json());
      if (request.current !== controller) return;
      setEntries(data.entries.map(entry => { const text = entry.localizations[data.primaryLocale]!; return {
        version: entry.version, date: dateFormat.format(new Date(entry.publishedAt)), type: entry.updateType, title: text.title ?? undefined,
        body: <p className="clip-changelog-content">{text.content}</p>,
      }; }));
    } catch { if (request.current === controller) setError("更新履歴を取得できませんでした。"); }
    finally { if (request.current === controller) { request.current = null; setLoading(false); } }
  }
  function close() { setOpen(false); request.current?.abort(); request.current = null; setLoading(false); }
  return { open: () => { setOpen(true); void load(); }, dialog: <ChangelogModal open={open} onClose={close} currentVersion={version}
    entries={entries} loading={loading} error={error} empty={!loading && !error && entries.length === 0} onRetry={() => void load()} /> };
}
export function ChangelogButton() {
  const changelog = useChangelog();
  return <><button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={changelog.open}
    aria-label={`更新履歴 v${version}`}>v{version} 更新履歴</button>{changelog.dialog}</>;
}
