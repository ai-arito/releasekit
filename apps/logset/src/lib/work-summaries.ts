import { useEffect, useState } from 'react';
import type { WorkSummary, WorkTarget } from '@service-arito/brand/contracts';
import { workSummaryResponseSchema, summaryMatchesTargets } from '../../shared/cross-service';
import { sharedApi } from './shared-api';
import { jsonBody } from './api';

const SUMMARY_STALE_MS = 30_000;
const summaryCache = new Map<string, { works: readonly WorkSummary[]; at: number }>();

export function useWorkSummaries(targets: readonly WorkTarget[], refreshKey = '') {
  const key = JSON.stringify(targets);
  const cached = summaryCache.get(key);
  const [works, setWorks] = useState<readonly WorkSummary[]>(() => cached?.works ?? []);
  const [loading, setLoading] = useState(() => targets.length > 0 && !cached);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setError(null);
    if (targets.length === 0) {
      setWorks([]);
      setLoading(false);
      return;
    }
    const entry = summaryCache.get(key);
    if (entry) {
      setWorks(entry.works);
      setLoading(false);
      if (attempt === 0 && !refreshKey && Date.now() - entry.at < SUMMARY_STALE_MS) {
        return;
      }
    } else {
      setWorks([]);
      setLoading(true);
    }
    void (async () => {
      const results: WorkSummary[] = [];
      for (let index = 0; index < targets.length; index += 100) {
        const batch = targets.slice(index, index + 100);
        const response = await sharedApi('/work-summary', workSummaryResponseSchema, {
          method: 'POST',
          signal: abort.signal,
          ...jsonBody({ targets: batch }),
        });
        if (!summaryMatchesTargets(response, batch)) throw new Error('作品の応答を確認できませんでした。');
        results.push(...response.works);
      }
      if (!abort.signal.aborted) {
        summaryCache.set(key, { works: results, at: Date.now() });
        setWorks(results);
      }
    })().catch(caught => {
      if (!abort.signal.aborted) setError(caught);
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [key, attempt, refreshKey]);

  return { works, loading, error, retry: () => setAttempt(value => value + 1) };
}
