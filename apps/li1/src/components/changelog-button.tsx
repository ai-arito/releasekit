import type { ChangelogEntry } from "@service-arito/ui";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { version as APP_VERSION } from "../../package.json";

const CHANGELOG_URL = "https://logset.releasekit.example.com/o/xR3-87ZOuKwtZQ5A.json";
const changelogSchema = z.object({ primaryLocale: z.string(), entries: z.array(z.object({
  version: z.string(), localizations: z.record(z.string(), z.object({ title: z.string().nullable().optional(), content: z.string() })),
  updateType: z.string().optional(), publishedAt: z.iso.datetime({ offset: true }),
})) });
const dateFormat = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Tokyo" });

export function useLi1Changelog() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function load() {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setOpen(true); setLoading(true); setError(undefined); setEntries([]);
    try {
      const response = await fetch(CHANGELOG_URL, { signal: controller.signal });
      if (!response.ok) throw new Error("更新履歴を読み込めませんでした");
      const data = changelogSchema.parse(await response.json());
      const values = data.entries.map(entry => {
        const text = entry.localizations[data.primaryLocale];
        if (!text) throw new Error("更新履歴の言語を確認できませんでした");
        return { version: entry.version, date: dateFormat.format(new Date(entry.publishedAt)), type: entry.updateType,
          title: text.title ?? undefined, body: <div className="li1-changelog-content">{text.content}</div> };
      });
      if (!controller.signal.aborted) setEntries(values);
    } catch {
      if (!controller.signal.aborted) setError("更新履歴を読み込めませんでした");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return { open, entries, loading, error, version: APP_VERSION, show: () => void load(),
    close: () => { request.current?.abort(); setOpen(false); }, retry: () => void load() };
}
