import { useState } from "react";
import {
  ArrowSquareOut,
  ArrowUpRight,
  CalendarBlank,
  CheckCircle,
  Clock,
  CopySimple,
  FilmStrip,
  LinkSimple,
  PauseCircle,
  Pause,
  PencilSimple,
  Play,
  StopCircle,
  Trash,
  Users,
} from "@phosphor-icons/react";
import { IconButton, SavingIndicator } from "@service-arito/ui";
import { MediaPreview } from "./media-preview";
import type { BannerDisplayState } from "../lib/banner-context";
import {
  displayUrl,
  formatFullPeriod,
  formatPeriod,
  localeLabel,
} from "../lib/format";
import type { ManagedBanner } from "../lib/types";

const stateLabels: Record<BannerDisplayState, string> = {
  active: "公開中",
  scheduled: "予約",
  paused: "停止中",
  ended: "終了",
};
const chipStateLabels: Record<BannerDisplayState, string> = {
  active: "配信中",
  scheduled: "予約",
  paused: "停止中",
  ended: "終了",
};
const stateIcons: Record<BannerDisplayState, typeof CheckCircle> = {
  active: CheckCircle,
  scheduled: Clock,
  paused: PauseCircle,
  ended: StopCircle,
};
const stateDotClass: Record<BannerDisplayState, string> = {
  active: "vdot--active",
  scheduled: "vdot--scheduled",
  paused: "vdot--paused",
  ended: "vdot--empty",
};

export type CardDelivery = {
  locale: string;
  position: number | null;
  upcoming: boolean;
};

export function BannerCard({
  banner,
  state,
  languages,
  singleLanguage,
  isCircleScope,
  previewLocale,
  delivery,
  sharedFromCircle,
  canUpdate,
  canDelete,
  canDuplicate,
  pausing,
  onEdit,
  onDelete,
  onDuplicate,
  onTogglePause,
  onOpenCircle,
}: {
  banner: ManagedBanner;
  state: BannerDisplayState;
  languages: readonly { locale: string; isDefault: boolean }[];
  singleLanguage: boolean;
  isCircleScope: boolean;
  previewLocale: string | null;
  delivery: CardDelivery | null;
  sharedFromCircle: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  pausing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onTogglePause: () => void;
  onOpenCircle: (() => void) | null;
}) {
  const [duration, setDuration] = useState<{
    src: string;
    text: string | null;
  } | null>(null);
  const primary =
    previewLocale !== null
      ? banner.variants.find((item) => item.locale === previewLocale)
      : (languages
          .map((language) =>
            banner.variants.find((item) => item.locale === language.locale),
          )
          .find((item) => item !== undefined) ?? banner.variants[0]);
  const StateIcon = stateIcons[state];
  const defaultLocale = languages.find(
    (language) => language.isDefault,
  )?.locale;
  const extras = isCircleScope
    ? banner.variants.filter(
        (variant) =>
          !languages.some((language) => language.locale === variant.locale),
      )
    : [];
  const showLocaleChips = isCircleScope || !singleLanguage;
  const durationText =
    primary && duration?.src === primary.previewUrl ? duration.text : null;
  return (
    <article
      className={`banner-card is-${state}${sharedFromCircle ? " is-shared" : ""}${pausing ? " is-optimistic" : ""}`}
    >
      <div className="banner-card__media">
        {primary ? (
          <MediaPreview
            key={primary.previewUrl}
            src={primary.previewUrl}
            mediaType={primary.mediaType}
            controls={false}
            onDuration={
              primary.mediaType === "video"
                ? (text) => setDuration({ src: primary.previewUrl, text })
                : undefined
            }
          />
        ) : (
          <p className="banner-card__missing">
            {singleLanguage ? "未設定" : `${previewLocale} 未設定`}
          </p>
        )}
        <span
          className={`banner-card__pill banner-card__state banner-card__state--${state}`}
          data-banner-state={state}
          title={stateLabels[state]}
        >
          <span className={`vdot vdot--sm ${stateDotClass[state]}`} aria-hidden="true" />
          <StateIcon size={13} aria-hidden="true" />
          <span className="vh">{stateLabels[state]}</span>
        </span>
        {sharedFromCircle && (
          <span
            className="banner-card__pill banner-card__shared"
            title="サークル共通（この作品の配信対象）"
          >
            <Users size={14} aria-hidden="true" />
            <span className="vh">サークル共通</span>
          </span>
        )}
        {primary?.mediaType === "video" && (
          <span
            className="banner-card__pill banner-card__kind"
            title={durationText ? `動画（${durationText}）` : "動画"}
          >
            <FilmStrip size={14} aria-hidden="true" />
            {durationText && (
              <span className="banner-card__duration num">{durationText}</span>
            )}
            <span className="vh">動画</span>
          </span>
        )}
        {delivery && delivery.position !== null && (
          <span
            className="banner-card__pill banner-card__pos num"
            title={
              delivery.upcoming
                ? `${delivery.locale} 開始後 ${delivery.position}番目`
                : `${delivery.locale} 配信 ${delivery.position}番目`
            }
          >
            <span aria-hidden="true">#{delivery.position}</span>
            <span className="vh">
              {delivery.upcoming
                ? `${delivery.locale} 開始後 ${delivery.position}番目`
                : `${delivery.locale} 配信 ${delivery.position}番目`}
            </span>
          </span>
        )}
      </div>
      <div className="banner-card__body">
        {banner.name && (
          <h2 className="banner-card__name" title={banner.name}>
            {banner.name}
          </h2>
        )}
        {primary ? (
          <div className="banner-card__destination">
            <span title={primary.destinationUrl}>
              {displayUrl(primary.destinationUrl)}
            </span>
            <a
              className="icon-btn banner-card__open"
              href={primary.destinationUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="リンク先を新しいタブで開く"
              title="リンク先を新しいタブで開く"
            >
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        ) : (
          <p className="banner-card__delivery is-off">
            {singleLanguage ? "未設定" : `${previewLocale} 未設定`}
          </p>
        )}
        <div className="banner-card__meta">
          {showLocaleChips && (
            <ul className="locale-chips" aria-label="言語ごとの配信状態">
              {languages.map((language) => {
                const variant = banner.variants.find(
                  (item) => item.locale === language.locale,
                );
                const label = localeLabel(language.locale);
                if (!variant) {
                  const statusLabel = `${label}（${language.locale}）：未設定（配信されません）`;
                  return (
                    <li
                      key={language.locale}
                      className="locale-chip locale-chip--missing"
                      data-locale-status="missing"
                      title={statusLabel}
                    >
                      <span className="locale-chip__mark locale-chip__mark--missing" aria-hidden="true" />
                      <span aria-hidden="true">{language.locale}</span>
                      <span className="vh">{statusLabel}</span>
                    </li>
                  );
                }
                const chipState = chipStateLabels[state];
                const extraParts = [
                  language.isDefault ? "基準言語" : null,
                  variant.useDefaultContent
                    ? `${defaultLocale ? localeLabel(defaultLocale) : "基準言語"}と連動`
                    : null,
                ].filter(Boolean);
                const statusLabel = `${label}（${language.locale}）：${chipState}${extraParts.length > 0 ? `（${extraParts.join("・")}）` : ""}`;
                return (
                  <li
                    key={language.locale}
                    className={`locale-chip locale-chip--${state}${variant.useDefaultContent ? " is-linked" : ""}`}
                    data-locale-status={state}
                    title={statusLabel}
                  >
                    <span className={`locale-chip__mark locale-chip__mark--${state}`} aria-hidden="true" />
                    <span aria-hidden="true">{language.locale}</span>
                    <span className="vh">{statusLabel}</span>
                    {variant.useDefaultContent && (
                      <LinkSimple size={11} aria-hidden="true" />
                    )}
                  </li>
                );
              })}
              {extras.map((variant) => {
                const label = localeLabel(variant.locale);
                const statusLabel = `${label}（${variant.locale}）：対象外（配信されません）`;
                return (
                  <li
                    key={variant.locale}
                    className="locale-chip locale-chip--extra"
                    data-locale-status="extra"
                    title={statusLabel}
                  >
                    <span className="locale-chip__mark locale-chip__mark--missing" aria-hidden="true" />
                    <span aria-hidden="true">{variant.locale}</span>
                    <span className="vh">{statusLabel}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {banner.scope === "circle" && banner.excludedWorkIds.length > 0 && (
            <span
              className="stat-chip"
              title={`${banner.excludedWorkIds.length}作品を除外`}
            >
              <span className="stat-chip__val" aria-hidden="true">-{banner.excludedWorkIds.length}</span>
              <span className="vh">{banner.excludedWorkIds.length}作品を除外</span>
            </span>
          )}
          <span
            className="banner-card__priority num"
            title={`優先度 ${banner.priority}`}
          >
            <span aria-hidden="true">P{banner.priority}</span>
            <span className="vh">優先度 {banner.priority}</span>
          </span>
        </div>
        <div className="banner-card__footer">
          <CalendarBlank size={15} aria-hidden="true" />
          <span
            className="banner-card__period"
            title={formatFullPeriod(banner)}
          >
            {formatPeriod(banner)}
          </span>
          {pausing && <SavingIndicator label="更新中" />}
          <div className="banner-card__actions">
            {sharedFromCircle ? (
              onOpenCircle && (
                <IconButton
                  label="サークル共通で開く"
                  title="サークル共通で開く"
                  onClick={onOpenCircle}
                >
                  <ArrowSquareOut size={16} aria-hidden="true" />
                </IconButton>
              )
            ) : (
              <>
                {canUpdate &&
                  (banner.paused ? (
                    <IconButton
                      label="再開"
                      disabled={pausing}
                      onClick={onTogglePause}
                      title="表示期間を変えず、公開を再開します。"
                    >
                      <Play size={16} aria-hidden="true" />
                    </IconButton>
                  ) : (
                    <IconButton
                      label="一時停止"
                      disabled={pausing}
                      onClick={onTogglePause}
                      title="表示期間を変えず、公開から外します。"
                    >
                      <Pause size={16} aria-hidden="true" />
                    </IconButton>
                  ))}
                {canDuplicate && (
                  <IconButton label="複製" title="複製" onClick={onDuplicate}>
                    <CopySimple size={16} aria-hidden="true" />
                  </IconButton>
                )}
                {canUpdate && (
                  <IconButton label="編集" title="編集" onClick={onEdit}>
                    <PencilSimple size={16} aria-hidden="true" />
                  </IconButton>
                )}
                {canDelete && (
                  <IconButton label="削除" title="削除" onClick={onDelete}>
                    <Trash size={16} aria-hidden="true" />
                  </IconButton>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
