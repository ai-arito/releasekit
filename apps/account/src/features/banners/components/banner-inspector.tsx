import { Button, IconButton, Segments, Surface, Tag } from "@service-arito/ui";
import {
  ArrowUpRight,
  CalendarBlank,
  CopySimple,
  Pause,
  PencilSimple,
  Play,
  Translate,
  Trash,
  X,
} from "@phosphor-icons/react";
import type { BannerDisplayState } from "../lib/banner-context";
import { displayUrl, formatPeriod, localeLabel } from "../lib/format";
import type { ManagedBanner } from "../lib/types";
import { MediaPreview } from "./media-preview";

const stateLabels: Record<BannerDisplayState, string> = {
  active: "公開中",
  scheduled: "予約",
  paused: "停止中",
  ended: "終了",
};

export function BannerInspector({
  banner,
  state,
  languages,
  singleLanguage,
  activeLocale,
  onLocaleChange,
  sharedFromCircle,
  canUpdate,
  canDelete,
  canDuplicate,
  pausing,
  onClose,
  onEdit,
  onDelete,
  onDuplicate,
  onTogglePause,
  onManageLocales,
}: {
  banner: ManagedBanner;
  state: BannerDisplayState;
  languages: readonly { locale: string; isDefault: boolean }[];
  singleLanguage: boolean;
  activeLocale: string | null;
  onLocaleChange: (locale: string) => void;
  sharedFromCircle: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  pausing: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onTogglePause: () => void;
  onManageLocales: (() => void) | null;
}) {
  const effectiveLocale = activeLocale ?? languages[0]?.locale ?? banner.variants[0]?.locale ?? null;
  const variant = effectiveLocale
    ? banner.variants.find((item) => item.locale === effectiveLocale)
    : banner.variants[0];
  const hasSchedule = banner.startsAt !== null || banner.endsAt !== null;

  return (
    <Surface padding={0} className="panel banner-inspector" aria-label="バナー詳細">
      <div className="banner-inspector__head">
        <div className="banner-inspector__title-wrap">
          <h2 className="banner-inspector__title">{banner.name || "名称未設定"}</h2>
          {(state !== "active" || sharedFromCircle || banner.priority !== 100) && (
            <div className="tags">
              {state !== "active" && (
                <Tag tone={state === "paused" ? "warning" : "outline"}>{stateLabels[state]}</Tag>
              )}
              {sharedFromCircle && <Tag tone="outline">サークル共通</Tag>}
              {banner.priority !== 100 && <Tag tone="outline">{`P${banner.priority}`}</Tag>}
            </div>
          )}
        </div>
        <IconButton label="バナー詳細を閉じる" title="閉じる" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>

      {!singleLanguage && languages.length > 1 && (
        <div className="banner-inspector__locales">
          {languages.length <= 4 ? (
            <Segments
              label="プレビュー言語"
              block
              value={effectiveLocale ?? languages[0]!.locale}
              onChange={onLocaleChange}
              options={languages.map((item) => ({
                id: item.locale,
                label: item.locale.toUpperCase(),
              }))}
            />
          ) : (
            <select
              className="input"
              aria-label="プレビュー言語"
              value={effectiveLocale ?? languages[0]!.locale}
              onChange={(event) => onLocaleChange(event.target.value)}
            >
              {languages.map((item) => (
                <option key={item.locale} value={item.locale}>
                  {`${localeLabel(item.locale)} (${item.locale})`}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      <div className="banner-inspector__body">
        <div className="banner-inspector__preview">
          {variant ? (
            <MediaPreview
              key={variant.previewUrl}
              src={variant.previewUrl}
              mediaType={variant.mediaType}
              controls={variant.mediaType === "video"}
            />
          ) : (
            <div className="banner-inspector__missing">
              <p>{effectiveLocale ? `${localeLabel(effectiveLocale)}は未設定です` : "未設定"}</p>
              {canUpdate && (
                <Button variant="secondary" size="sm" onClick={onEdit}>
                  <PencilSimple size={15} aria-hidden="true" />画像を設定
                </Button>
              )}
            </div>
          )}
        </div>

        {variant && (
          <div className="banner-inspector__dest">
            <a
              className="link"
              href={variant.destinationUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={variant.destinationUrl}
            >
              <span>{displayUrl(variant.destinationUrl)}</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </div>
        )}

        {hasSchedule && (
          <div className="banner-inspector__period">
            <CalendarBlank size={15} aria-hidden="true" />
            <span>{formatPeriod(banner)}</span>
          </div>
        )}

        {!singleLanguage && languages.length > 1 && (
          <ul className="banner-inspector__lang-list" aria-label="言語別の設定状況">
            {languages.map((lang) => {
              const langVariant = banner.variants.find((item) => item.locale === lang.locale);
              return (
                <li key={lang.locale} className="banner-inspector__lang-row">
                  <span>{localeLabel(lang.locale)}</span>
                  {!langVariant ? (
                    <Tag tone="warning">未設定</Tag>
                  ) : langVariant.useDefaultContent && !lang.isDefault ? (
                    <span className="banner-inspector__lang-note">基準と共通</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {onManageLocales && (
          <Button variant="ghost" size="sm" onClick={onManageLocales}>
            <Translate size={15} aria-hidden="true" />対応言語を編集
          </Button>
        )}

        {!sharedFromCircle && (canUpdate || canDuplicate || canDelete) && (
          <div className="banner-inspector__actions">
            {canUpdate && (
              <Button size="sm" onClick={onEdit}>
                <PencilSimple size={15} aria-hidden="true" />編集
              </Button>
            )}
            {canUpdate && (
              <Button variant="secondary" size="sm" disabled={pausing} onClick={onTogglePause}>
                {banner.paused ? (
                  <><Play size={15} aria-hidden="true" />再開</>
                ) : (
                  <><Pause size={15} aria-hidden="true" />一時停止</>
                )}
              </Button>
            )}
            {canDuplicate && (
              <Button variant="ghost" size="sm" onClick={onDuplicate}>
                <CopySimple size={15} aria-hidden="true" />複製
              </Button>
            )}
            {canDelete && (
              <Button variant="danger" size="sm" onClick={onDelete}>
                <Trash size={15} aria-hidden="true" />削除
              </Button>
            )}
          </div>
        )}
      </div>
    </Surface>
  );
}
