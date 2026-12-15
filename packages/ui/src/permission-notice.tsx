import { ArrowSquareOut, LockSimple } from "@phosphor-icons/react";

export type PermissionNoticeProps = {
  /** 権限が足りないため行えない操作（短く具体的に。例: "リンクの作成・編集"、"バナーの編集・削除"） */
  missingAction: string;
  /** 対象サークル名（必要な場合のみ） */
  circleName?: string;
  /** 現在の役割ラベル（例: "メンバー"）。任意。 */
  roleLabel?: string;
  /** account.releasekit.example.com の権限確認・管理画面 URL（settingsHref 経由で returnTo 付きを推奨） */
  manageHref?: string;
  /** リンクラベル。既定: "権限を確認"（管理権限がある場合は "メンバーと権限を管理" 等を上書き可） */
  manageLabel?: string;
  /**
   * banner: ページ見出し直下や操作バー直上に控えめに置く1行バー（既定）
   * inline: パネル内・セクション見出し直下など局所的なロック理由表示
   */
  variant?: "banner" | "inline";
  /** 任意の補足文（既定文言を上書きしたい場合のみ使用。通常は未指定で統一文言を使う） */
  message?: string;
  className?: string;
};

/**
 * 権限不足で操作できない場合のみ控えめに表示する全5サイト共通通知。
 * 必要な権限がすべて揃っている状態では描画しないこと。
 */
export function PermissionNotice({
  missingAction,
  circleName,
  roleLabel,
  manageHref,
  manageLabel = "権限を確認",
  variant = "banner",
  message,
  className,
}: PermissionNoticeProps) {
  const resolvedMessage =
    message ??
    `${missingAction}の権限がありません。${circleName ? `（${circleName}${roleLabel ? `・${roleLabel}` : ""}）` : ""}`;

  return (
    <div
      className={`perm-notice perm-notice--${variant}${className ? ` ${className}` : ""}`}
      role="note"
    >
      <LockSimple size={16} className="perm-notice__icon" aria-hidden="true" />
      <span className="perm-notice__text">{resolvedMessage}</span>
      {manageHref && (
        <a className="perm-notice__link" href={manageHref}>
          {manageLabel}
          <ArrowSquareOut size={14} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}
