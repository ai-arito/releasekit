import { useEffect, useRef, useState } from "react";

export type ApiProgressProps = {
  /** 進行中のリクエスト数を購読する関数（各サービスの subscribeToApiActivity をそのまま渡せる） */
  subscribe?: (listener: (activeCount: number) => void) => () => void;
  /** subscribe を使わず直接カウントまたは boolean を渡す場合 */
  active?: number | boolean;
  /** 表示開始までの遅延（ms）。既定 150。150ms 以内に終わる高速応答では表示しない。 */
  delayMs?: number;
  /** 一度表示した後の最小表示時間（ms）。既定 300。 */
  minVisibleMs?: number;
  /** 読み上げラベル。既定 "読み込み中" */
  label?: string;
};

/**
 * 画面最上端に出す、全5サイト共通の細い進行バー。
 * delayMs（既定 150ms）未満の高速応答では表示せず、表示後は合計 minVisibleMs（既定 300ms）以上維持してチラつきを防ぐ。
 */
export function ApiProgress({
  subscribe,
  active,
  delayMs = 150,
  minVisibleMs = 300,
  label = "読み込み中",
}: ApiProgressProps) {
  const [subscribedCount, setSubscribedCount] = useState(0);
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef<number | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!subscribe) {
      setSubscribedCount(0);
      return;
    }
    return subscribe(setSubscribedCount);
  }, [subscribe]);

  const propCount =
    typeof active === "boolean" ? (active ? 1 : 0) : (active ?? 0);
  const activeCount = subscribedCount + propCount;

  useEffect(() => {
    if (activeCount > 0) {
      if (hideTimerRef.current !== null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (!visible && showTimerRef.current === null) {
        showTimerRef.current = setTimeout(() => {
          showTimerRef.current = null;
          shownAtRef.current =
            typeof performance !== "undefined" ? performance.now() : Date.now();
          setVisible(true);
        }, delayMs);
      }
      return;
    }

    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }

    if (visible && hideTimerRef.current === null) {
      const now =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsed =
        shownAtRef.current !== null ? now - shownAtRef.current : minVisibleMs;
      const remaining = Math.max(0, minVisibleMs - elapsed);
      if (remaining === 0) {
        shownAtRef.current = null;
        setVisible(false);
      } else {
        hideTimerRef.current = setTimeout(() => {
          hideTimerRef.current = null;
          shownAtRef.current = null;
          setVisible(false);
        }, remaining);
      }
    }
  }, [activeCount, visible, delayMs, minVisibleMs]);

  useEffect(
    () => () => {
      if (showTimerRef.current !== null) clearTimeout(showTimerRef.current);
      if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current);
    },
    [],
  );

  if (!visible) return null;
  return (
    <div
      className="api-progress"
      role="progressbar"
      aria-label={label}
      aria-busy="true"
    >
      <span className="api-progress__bar" />
    </div>
  );
}
