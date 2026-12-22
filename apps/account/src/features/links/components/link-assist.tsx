import { copyText } from "../../shared/clipboard";
import { displayUrl } from "../lib/display-url";
import { Button, IconButton, Skeleton } from "@service-arito/ui";
import { Check, Copy, Info, Sparkle, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { errorMessage, jsonBody } from "../../../lib/api";
import type { AssistResult, ManagedLink } from "../lib/types";
import { ManualCopy } from "./manual-copy";
import { Notice } from "./notice";

const LOADING_STAGES = [
  "候補を確認しています…",
  "メモと URL の意味を照合しています…",
  "関連度の高い順に並べています…",
] as const;

export function LinkAssist({ circleId, workId, query, onShowInList, onAuthenticationFailed }: {
  circleId: string; workId: string | null; query: string; onShowInList: (code: string) => void; onAuthenticationFailed: (error: unknown) => void;
}) {
  const noticeId = useId();
  const detailId = useId();
  const [state, setState] = useState<{ query: string; result: AssistResult } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { controller.current?.abort(); setBusy(false); setStage(0); setError(null); }, [query]);
  useEffect(() => {
    if (!busy) { setStage(0); return; }
    const t1 = setTimeout(() => setStage(1), 900);
    const t2 = setTimeout(() => setStage(2), 2_500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [busy]);

  async function ask() {
    if (!query || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true); setStage(0); setError(null); setState(null);
    try {
      const result = await api<AssistResult>("/links/assist", { method: "POST", signal: abort.signal, ...jsonBody({ circleId, ...(workId ? { workId } : {}), query }) });
      if (!abort.signal.aborted) setState({ query, result });
    } catch (caught) {
      if (abort.signal.aborted) return;
      setError(errorMessage(caught)); onAuthenticationFailed(caught);
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  function cancel() {
    controller.current?.abort();
    setBusy(false);
    setStage(0);
  }

  const current = state?.query === query ? state.result : null;
  if (!query) return null;
  if (busy) {
    return <section className="assist assist--loading" aria-labelledby="assist-loading-title" aria-busy="true">
      <div className="assist__head">
        <Sparkle size={16} className="assist__icon" aria-hidden="true" />
        <h2 id="assist-loading-title">AI で探しています</h2>
        <Button variant="ghost" size="sm" onClick={cancel}>キャンセル</Button>
      </div>
      <p className="assist__stage" role="status" aria-live="polite">{LOADING_STAGES[stage]}</p>
      <div className="assist__skeletons" aria-hidden="true">
        {[0, 1, 2].map(index => <div key={index} className="assist__skeleton-row">
          <Skeleton variant="text" width={index === 1 ? "34%" : "42%"} height={14} />
          <Skeleton variant="text" width={index === 2 ? "62%" : "76%"} height={12} />
        </div>)}
      </div>
    </section>;
  }
  if (!current) return <div className="assist-trigger">
    {error && <Notice>{error}</Notice>}
    <div className="assist-trigger__lead">
      <p id={noticeId} className="assist-trigger__notice">メモと URL から AI が候補を探します</p>
      <IconButton label="送信内容の詳細" title="送信内容の詳細" aria-expanded={detailOpen} aria-controls={detailId}
        onClick={() => setDetailOpen(open => !open)}><Info size={16} aria-hidden="true" /></IconButton>
    </div>
    <Button variant="secondary" size="sm" aria-describedby={noticeId} onClick={() => void ask()}><Sparkle size={16} aria-hidden="true" />AI で探す</Button>
    {detailOpen && <p id={detailId} className="assist-trigger__detail">検索語と候補リンクのメモ・リンク先のドメインとパスのみを AI へ送信します。URL のパラメータやフラグメントは送信しません。個人情報や秘密の文字列は入力しないでください。</p>}
  </div>;
  return <section className="assist" aria-labelledby="assist-title" role="status">
    <div className="assist__head">
      <Sparkle size={16} className="assist__icon" aria-hidden="true" />
      <h2 id="assist-title">AI の候補</h2>
      <IconButton label="AI の候補を閉じる" title="閉じる" onClick={() => setState(null)}><X size={20} aria-hidden="true" /></IconButton>
    </div>
    {current.outcome === "ranked" && current.links.length > 0
      ? <ol className="assist__list" aria-label={`${current.candidates}件の候補から AI が選んだリンク`}>{current.links.map(link => <AssistItem key={link.id} link={link} onShowInList={onShowInList} />)}</ol>
      : <p className="assist__note">{current.outcome === "no_candidates"
        ? "候補なし"
        : "判断できませんでした"}</p>}
  </section>;
}

function AssistItem({ link, onShowInList }: { link: ManagedLink; onShowInList: (code: string) => void }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    attempt.current++;
    window.clearTimeout(timer.current);
  }, []);

  async function copy() {
    const current = ++attempt.current;
    window.clearTimeout(timer.current);
    setFeedback(null);
    if (!await copyText(link.fixedUrl)) {
      if (current === attempt.current) setFeedback("failed");
      return;
    }
    if (current !== attempt.current) return;
    setFeedback("copied");
    timer.current = window.setTimeout(() => setFeedback(null), 1_600);
  }
  const copied = feedback === "copied";
  const failed = feedback === "failed";
  return <li className="assist__item">
    <div className="assist__item-body">
      <b>{link.memo || displayUrl(link.fixedUrl)}</b>
      <span><span className="assist__fixed">{displayUrl(link.fixedUrl)}</span> → <a href={link.destinationUrl} target="_blank" rel="noreferrer">{displayUrl(link.destinationUrl)}</a></span>
      {failed && <><small className="copy-error">コピーできませんでした。</small><ManualCopy url={link.fixedUrl} /></>}
    </div>
    <div className="assist__item-actions">
      <Button variant="ghost" size="sm" onClick={() => void copy()}>{copied ? <><Check size={16} aria-hidden="true" />コピーしました</> : <><Copy size={16} aria-hidden="true" />コピー</>}</Button>
      <Button variant="ghost" size="sm" onClick={() => onShowInList(link.code)}>一覧で表示</Button>
    </div>
  </li>;
}
