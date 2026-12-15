import { useState } from "react";
import {
  ArrowSquareOut,
  ArrowUpRight,
  CalendarBlank,
  CheckCircle,
  Clock,
  CopySimple,
  FilmStrip,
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
  selected = false,
  totalCount = 1,
  canUpdate,
  canDelete,
  canDuplicate,
  pausing,
  onSelect,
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
  selected?: boolean;
  totalCount?: number;
  canUpdate: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  pausing: boolean;
  onSelect?: () => void;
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
  const extras = isCircleScope && languages.length > 1
    ? banner.variants.filter(
        (variant) =>
          !languages.some((language) => language.locale === variant.locale),
      )
    : [];
  const missingLanguages = languages.length > 1
    ? languages.filter(language => banner.missingLocales.includes(language.locale))
    : [];
  const showLocaleChips = missingLanguages.length > 0 || extras.length > 0;
  const hasSchedule = banner.startsAt !== null || banner.endsAt !== null;
  const hasMeta = showLocaleChips || (banner.scope === "circle" && banner.excludedWorkIds.length > 0) || banner.priority !== 100;
  const durationText =
    primary && duration?.src === primary.previewUrl ? duration.text : null;
  return (
    <article tabIndex={-1}
      className={`banner-card is-${state}${selected ? " is-selected" : ""}${sharedFromCircle ? " is-shared" : ""}${pausing ? " is-optimistic" : ""}`}
      onClick={(event) => {
        if (!onSelect || (event.target as HTMLElement).closest("a, button")) return;
        onSelect();
      }}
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
        {state !== "active" && (
          <span
            className={`banner-card__pill banner-card__state banner-card__state--${state}`}
            data-banner-state={state}
            title={stateLabels[state]}
          >
            <span className={`vdot vdot--sm ${stateDotClass[state]}`} aria-hidden="true" />
            <StateIcon size={13} aria-hidden="true" />
            <span>{stateLabels[state]}</span>
          </span>
        )}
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
        {delivery && delivery.position !== null && totalCount > 1 && (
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
        {hasMeta && (
          <div className="banner-card__meta">
            {showLocaleChips && (
              <ul className="locale-chips" aria-label="未設定の言語">
                {missingLanguages.map((language) => {
                  const label = localeLabel(language.locale);
                  const statusLabel = `${label}（${language.locale}）：未設定（配信されません）`;
                  return (
                    <li
                      key={language.locale}
                      className="locale-chip locale-chip--missing locale-status-chip is-empty"
                      data-locale-status="missing"
                      title={statusLabel}
                    >
                      <span aria-hidden="true">{`${language.locale} 未設定`}</span>
                      <span className="vh">{statusLabel}</span>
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
                      <span aria-hidden="true">{`${variant.locale} 対象外`}</span>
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
            {banner.priority !== 100 && (
              <span
                className="banner-card__priority num"
                title={`優先度 ${banner.priority}`}
              >
                <span aria-hidden="true">P{banner.priority}</span>
                <span className="vh">優先度 {banner.priority}</span>
              </span>
            )}
          </div>
        )}
        <div className="banner-card__footer">
          {hasSchedule && (
            <>
              <CalendarBlank size={15} aria-hidden="true" />
              <span
                className="banner-card__period"
                title={formatFullPeriod(banner)}
              >
                {formatPeriod(banner)}
              </span>
            </>
          )}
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
