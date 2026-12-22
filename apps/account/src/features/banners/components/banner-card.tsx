import { useState } from "react";
import { ArrowSquareOut, ArrowUpRight, CalendarBlank, Clock, FilmStrip, PauseCircle, StopCircle, Users } from "@phosphor-icons/react";
import { IconButton, SavingIndicator } from "@service-arito/ui";
import { MediaPreview } from "./media-preview";
import { BannerActions, type BannerView, stateLabels } from "./banner-actions";
import { displayUrl, formatFullPeriod, formatPeriod, localeLabel } from "../lib/format";

const inactiveStates = {
  scheduled: { icon: Clock, dot: "vdot--scheduled" },
  paused: { icon: PauseCircle, dot: "vdot--paused" },
  ended: { icon: StopCircle, dot: "vdot--empty" },
};

function LocaleChip({ locale, extra = false }: { locale: string; extra?: boolean }) {
  const status = extra ? "対象外" : "未設定";
  const title = `${localeLabel(locale)}（${locale}）：${status}（配信されません）`;
  return (
    <li title={title} data-locale-status={extra ? "extra" : "missing"}
      className={extra ? "locale-chip locale-chip--extra" : "locale-chip locale-chip--missing locale-status-chip is-empty"}>
      {extra && <span className="locale-chip__mark locale-chip__mark--missing" aria-hidden="true" />}
      <span aria-hidden="true">{locale} {status}</span>
      <span className="vh">{title}</span>
    </li>
  );
}

export type CardDelivery = {
  locale: string;
  position: number | null;
  upcoming: boolean;
};

export function BannerCard(props: BannerView & {
  isCircleScope: boolean;
  previewLocale: string | null;
  delivery: CardDelivery | null;
  selected?: boolean;
  totalCount?: number;
  onSelect?: () => void;
  onOpenCircle: (() => void) | null;
}) {
  const { banner, state, languages, singleLanguage, isCircleScope, previewLocale, delivery,
    sharedFromCircle, selected, totalCount = 1, pausing, onSelect, onOpenCircle } = props;
  const [duration, setDuration] = useState<{
    src: string;
    text: string | null;
  } | null>(null);
  const byLocale = (locale: string) => banner.variants.find(item => item.locale === locale);
  const primary = previewLocale !== null ? byLocale(previewLocale)
    : languages.map(language => byLocale(language.locale)).find(Boolean) ?? banner.variants[0];
  const missingLabel = singleLanguage || previewLocale === null ? "未設定" : `${previewLocale} 未設定`;
  const badge = state !== "active" ? inactiveStates[state] : null;
  const StateIcon = badge?.icon;
  const extras = isCircleScope && languages.length > 1
    ? banner.variants.filter(variant => !languages.some(language => language.locale === variant.locale))
    : [];
  const position = delivery && delivery.position !== null && totalCount > 1
    ? `${delivery.locale} ${delivery.upcoming ? "開始後" : "配信"} ${delivery.position}番目` : null;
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
            {missingLabel}
          </p>
        )}
        {badge && StateIcon && (
          <span
            className={`banner-card__pill banner-card__state banner-card__state--${state}`}
            data-banner-state={state}
            title={stateLabels[state]}
          >
            <span className={`vdot vdot--sm ${badge.dot}`} aria-hidden="true" />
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
        {position && (
          <span className="banner-card__pill banner-card__pos num" title={position}>
            <span aria-hidden="true">#{delivery?.position}</span>
            <span className="vh">{position}</span>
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
            {missingLabel}
          </p>
        )}
        {hasMeta && (
          <div className="banner-card__meta">
            {showLocaleChips && (
              <ul className="locale-chips" aria-label="未設定の言語">
                {missingLanguages.map(({ locale }) => <LocaleChip key={locale} locale={locale} />)}
                {extras.map(({ locale }) => <LocaleChip key={locale} locale={locale} extra />)}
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
            ) : <BannerActions compact view={props} />}
          </div>
        </div>
      </div>
    </article>
  );
}
