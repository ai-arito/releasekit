import type { CSSProperties } from "react";
import { Button } from "./primitives.js";

export type SkeletonProps = {
  variant?: "text" | "heading" | "block" | "row" | "card" | "media";
  width?: string | number;
  height?: string | number;
  className?: string;
};

/** 無彩色シマーブロック。`prefers-reduced-motion: reduce` では静止表現に切り替わる。 */
export function Skeleton({
  variant = "block",
  width,
  height,
  className,
}: SkeletonProps) {
  const style: CSSProperties | undefined =
    width !== undefined || height !== undefined
      ? {
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        }
      : undefined;
  return (
    <span
      className={`skel skel--${variant}${className ? ` ${className}` : ""}`}
      style={style}
      aria-hidden="true"
    />
  );
}

export type SavingIndicatorProps = {
  label?: string;
  className?: string;
};

/** 楽観的 UI のバックグラウンド同期中を示す控えめなインジケータ。 */
export function SavingIndicator({
  label = "保存中",
  className,
}: SavingIndicatorProps) {
  return (
    <span
      className={`saving-indicator${className ? ` ${className}` : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="saving-indicator__dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export type UploadProgressProps = {
  /** 処理ラベル（例: "画像をアップロード中"、"動画を最適化中"） */
  label: string;
  /** 0〜100 の確定進捗。省略時は不確定アニメーション。 */
  value?: number;
  /** 補助テキスト（例: "2.4 MB / 5.0 MB"）。任意。 */
  detail?: string;
  /** キャンセル操作（任意） */
  onCancel?: () => void;
  className?: string;
};

/** 画像・動画アップロードや ZIP 生成など、1 秒を超えうる処理の無彩色進捗バー。 */
export function UploadProgress({
  label,
  value,
  detail,
  onCancel,
  className,
}: UploadProgressProps) {
  const determinate = typeof value === "number" && Number.isFinite(value);
  const clamped = determinate
    ? Math.min(100, Math.max(0, Math.round(value)))
    : undefined;

  return (
    <div
      className={`upload-progress${className ? ` ${className}` : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? 100 : undefined}
      aria-valuenow={clamped}
    >
      <div className="upload-progress__head">
        <span className="upload-progress__label">{label}</span>
        {(detail || determinate || onCancel) && (
          <span className="upload-progress__meta">
            {detail && <span>{detail}</span>}
            {determinate && <span>{clamped}%</span>}
            {onCancel && (
              <Button variant="ghost" size="sm" onClick={onCancel}>
                キャンセル
              </Button>
            )}
          </span>
        )}
      </div>
      <div className="upload-progress__track" aria-hidden="true">
        <span
          className={`upload-progress__fill${determinate ? "" : " upload-progress__fill--indeterminate"}`}
          style={determinate ? { width: `${clamped}%` } : undefined}
        />
      </div>
    </div>
  );
}
