import { useEffect, useState } from 'react';
import { ChangelogModal } from '@service-arito/ui';
import { z } from 'zod';
import { version as APP_VERSION } from '../../package.json';
import { formatDate } from '../lib/date';

const CHANGELOG_URL = 'https://logset.releasekit.example.com/o/sLg75UvseB-shMU6.json';
const schema = z.object({ primaryLocale: z.string(), entries: z.array(z.object({ version: z.string(), publishedAt: z.iso.datetime(), updateType: z.string().optional(), localizations: z.record(z.string(), z.object({ title: z.string().nullable().optional(), content: z.string() })) })) });
type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; changelog: z.infer<typeof schema> };
export function ChangelogDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController(); setState({ status: 'loading' });
    fetch(CHANGELOG_URL, { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Changelog unavailable');
      const changelog = schema.parse(await response.json());
      if (changelog.entries.some(entry => !entry.localizations[changelog.primaryLocale])) throw new Error('Missing primary localization');
      if (!abort.signal.aborted) setState({ status: 'ready', changelog });
    }).catch(() => { if (!abort.signal.aborted) setState({ status: 'error' }); });
    return () => abort.abort();
  }, [open, attempt]);
  const entries = state.status === 'ready' ? state.changelog.entries.map(entry => {
    const text = entry.localizations[state.changelog.primaryLocale]!;
    return { version: entry.version, date: formatDate(Date.parse(entry.publishedAt)), type: entry.updateType, title: text.title ?? undefined, body: <p className="changelog__content">{text.content}</p> };
  }) : [];
  return <ChangelogModal open={open} currentVersion={APP_VERSION} onClose={onClose} entries={entries} loading={state.status === 'loading'} error={state.status === 'error' ? '更新情報を読み込めませんでした。' : undefined} empty={state.status === 'ready' && entries.length === 0} onRetry={() => setAttempt(value => value + 1)} />;
}
