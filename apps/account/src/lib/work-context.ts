import { ACCOUNT_ORIGIN } from "../../shared/services";
import { readWorkContext, type WorkContext } from '@service-arito/brand';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiClientError, errorMessage } from './api';
import type { SavedWorkContext, WorkContextSnapshot } from '@service-arito/brand/contracts';
import { remainingLabel } from './format';
import type { AccountBootstrap, AccountSnapshot, Work } from './types';

type WorkContextProblem =
  | { kind: 'invalid'; message: string }
  | { kind: 'deletion-requested'; message: string }
  | { kind: 'not-member'; message: string }
  | { kind: 'work-unavailable'; message: string; circleId: string }
  | { kind: 'failed'; message: string };

export function parseWorkContext(path: string): WorkContext | null {
  try { return readWorkContext('account', new URL(path, ACCOUNT_ORIGIN)); } catch { return null; }
}

function circleProblem(snapshot: AccountSnapshot, circleId: string): WorkContextProblem {
  const deleting = snapshot.deletionRequestedCircles.find(circle => circle.id === circleId);
  if (deleting) return { kind: 'deletion-requested', message: `「${deleting.name}」は削除予定のサークルです（${remainingLabel(deleting.deletesAt)}で削除）。削除されるまでは、サークル一覧から元に戻せます。` };
  return { kind: 'not-member', message: 'このサークルのメンバーではないため開けません。サークルから外された場合は、サークルの管理者にもう一度招待してもらってください。' };
}

function workProblem(error: unknown, circleId: string): WorkContextProblem {
  if (error instanceof ApiClientError && error.status === 404) return { kind: 'work-unavailable', circleId, message: 'この作品は見つかりません。削除されたか、URLが間違っている可能性があります。' };
  if (error instanceof ApiClientError && error.status === 403) return { kind: 'work-unavailable', circleId, message: 'この作品を見る権限がありません。サークルの管理者に権限を追加してもらってください。' };
  return { kind: 'failed', message: errorMessage(error) };
}

type ResolvedWorkContext = {
  key: string;
  context: WorkContext;
  work: Work | null;
  error: WorkContextProblem | null;
};

function resolveFromBootstrap(
  key: string,
  parsed: WorkContext | null,
  bootstrap: AccountBootstrap,
  stored: WorkContextSnapshot,
): ResolvedWorkContext | null {
  if (!parsed || (parsed.workId && !parsed.circleId)) {
    return { key, context: {}, work: null, error: { kind: 'invalid', message: '作業対象を選び直してください。' } };
  }
  let context = parsed;
  if (!parsed.circleId) {
    if (stored.context) {
      context = { ...parsed, circleId: stored.context.circleId, workId: stored.context.workId ?? undefined };
    } else if (bootstrap.circles.length === 1 && bootstrap.circles[0]) {
      context = { ...parsed, circleId: bootstrap.circles[0].id };
    }
  }
  if (!context.circleId) return { key, context, work: null, error: null };
  if (!bootstrap.circles.some(circle => circle.id === context.circleId)) {
    return { key, context: {}, work: null, error: circleProblem(bootstrap, context.circleId) };
  }
  if (!context.workId) return { key, context, work: null, error: null };
  const selected = bootstrap.selectedCircle;
  if (selected?.id === context.circleId && selected.selectedWork?.id === context.workId) {
    return { key, context, work: selected.selectedWork, error: null };
  }
  if (bootstrap.selectedCircle?.id === context.circleId && bootstrap.selectedCircle.works) {
    const matched = bootstrap.selectedCircle.works.find(item => item.id === context.workId);
    if (matched) return { key, context, work: matched, error: null };
  }
  return null;
}

export function useAuthorizedWorkContext(bootstrap: AccountBootstrap) {
  const location = useLocation();
  const parsedKey = JSON.stringify(parseWorkContext(location.pathname + location.search));
  const parsed = useMemo(() => JSON.parse(parsedKey) as WorkContext | null, [parsedKey]);
  const key = JSON.stringify([location.pathname, parsed, bootstrap.user.id]);
  const [savedState, setSavedState] = useState<WorkContextSnapshot>(bootstrap.workContext);
  const effectiveSaved = bootstrap.workContext.revision >= savedState.revision
    ? bootstrap.workContext
    : savedState;
  const savedRef = useRef<WorkContextSnapshot>(effectiveSaved);
  savedRef.current = effectiveSaved;

  const immediate = useMemo(
    () => resolveFromBootstrap(key, parsed, bootstrap, effectiveSaved),
    [key, parsed, bootstrap, effectiveSaved],
  );
  const [result, setResult] = useState<ResolvedWorkContext | null>(immediate);

  useEffect(() => {
    if (immediate) return;
    const controller = new AbortController();
    const fail = (error: WorkContextProblem) => { if (!controller.signal.aborted) setResult({ key, context: {}, work: null, error }); };
    async function load() {
      if (!parsed || (parsed.workId && !parsed.circleId)) return fail({ kind: 'invalid', message: '作業対象を選び直してください。' });
      let context = parsed;
      if (!parsed.circleId) {
        if (effectiveSaved.context) {
          context = { ...parsed, circleId: effectiveSaved.context.circleId, workId: effectiveSaved.context.workId ?? undefined };
        } else if (bootstrap.circles.length === 1 && bootstrap.circles[0]) {
          context = { ...parsed, circleId: bootstrap.circles[0].id };
        }
      }
      let work: Work | null = null;
      if (context.circleId) {
        if (!bootstrap.circles.some(circle => circle.id === context.circleId)) return fail(circleProblem(bootstrap, context.circleId));
        if (context.workId) {
          try { work = await api<Work>(`/circles/${context.circleId}/works/${context.workId}`, { signal: controller.signal }); }
          catch (error) { return fail(workProblem(error, context.circleId)); }
        }
      }
      if (!controller.signal.aborted) setResult({ key, context, work, error: null });
    }
    void load(); return () => controller.abort();
  }, [key, parsed, bootstrap, effectiveSaved, immediate]);

  const save = useCallback(async (context: SavedWorkContext) => {
    try {
      const next = await api<WorkContextSnapshot>('/account/work-context', { method: 'PUT', body: JSON.stringify({ context, expectedRevision: savedRef.current.revision }) });
      savedRef.current = next;
      setSavedState(next);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'CONTEXT_CONFLICT') {
        const latest = error.details as WorkContextSnapshot;
        savedRef.current = latest;
        const retried = await api<WorkContextSnapshot>('/account/work-context', { method: 'PUT', body: JSON.stringify({ context, expectedRevision: latest.revision }) });
        savedRef.current = retried;
        setSavedState(retried);
        return;
      }
      throw error;
    }
  }, []);

  const resolved = immediate ?? (result?.key === key ? result : null);
  return useMemo(() => resolved ? { ...resolved, save } : null, [resolved, save]);
}
