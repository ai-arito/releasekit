import { useRef, useState } from "react";
import {
  ChangelogModal,
  type ChangelogEntry,
} from "@service-arito/ui";
import { z } from "zod";
import { version } from "../../package.json";
const schema = z.object({
  primaryLocale: z.string(),
  entries: z.array(
    z.object({
      version: z.string(),
      localizations: z.record(
        z.string(),
        z.object({
          title: z.string().nullable().optional(),
          content: z.string(),
        }),
      ),
      updateType: z.string().optional(),
      publishedAt: z.string().datetime({ offset: true }),
    }),
  ),
});
const date = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "Asia/Tokyo",
});
export function useChangelog() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  async function show() {
    setOpen(true);
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        "https://logset.releasekit.example.com/o/4vz-C28VAUtpUT87.json",
      );
      if (!response.ok) throw new Error("更新履歴を読み込めませんでした。");
      const data = schema.parse(await response.json());
      const next = data.entries.map((entry) => {
        const text = entry.localizations[data.primaryLocale];
        if (!text) throw new Error("更新履歴の応答を確認できませんでした。");
        return {
          version: entry.version,
          date: date.format(new Date(entry.publishedAt)),
          type: entry.updateType,
          title: text.title ?? undefined,
          body: <span className="release-body">{text.content}</span>,
        };
      });
      setEntries(next);
    } catch {
      setError("更新履歴を読み込めませんでした。");
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }
  return {
    show,
    dialog: (
      <ChangelogModal
        open={open}
        currentVersion={version}
        entries={entries}
        loading={loading}
        error={error}
        empty={entries.length === 0}
        onRetry={() => void show()}
        onClose={() => setOpen(false)}
      />
    ),
  };
}
