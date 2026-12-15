import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { EmptyState as AstryxEmptyState } from '@astryxdesign/core/EmptyState';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { type ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { ArrowLeft, ArrowUpRight, WarningCircle, LockSimple } from "@phosphor-icons/react";
import { getService } from "@service-arito/brand";
import type {
  HubServiceId,
  SummaryCount,
  SummaryState,
  SummaryValueMap,
  WorkServiceSummary,
} from "@service-arito/brand/contracts";
import { Button, ServiceGlyph } from "./primitives.js";

export type TagTone =
  | "accent"
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "outline";
/** Classification (role, plan, origin). States use text with an icon, never colour alone. */
export function Tag({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: TagTone;
  className?: string;
}) {
  const variant = { accent: "neutral", neutral: "neutral", success: "success", warning: "warning", danger: "error", outline: "neutral" } as const;
  return <Badge className={className} variant={variant[tone]} label={children} />;
}
export function PageBack({ href, label }: { href: string; label: string }) {
  return <a className="page-back" href={href}><ArrowLeft size={16} aria-hidden="true" />{label}へ戻る</a>;
}
export function PageHeading({
  title,
  scope,
  actions,
  back,
}: {
  title: string;
  scope?: string;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <div className="page-head-group">
      {back && <PageBack href={back.href} label={back.label} />}
      <div className="page-head">
        <div className="page-head__title">
          {scope && <p className="page-head__scope">{scope}</p>}
          <Heading level={1}>{title}</Heading>
        </div>
        {actions && <div className="page-head__actions">{actions}</div>}
      </div>
    </div>
  );
}
export function EmptyState({
  icon,
  actions,
  title,
  headingLevel = 2,
}: {
  icon: ReactNode;
  actions?: ReactNode;
  title?: string;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
}) {
  return <AstryxEmptyState title={title ?? ''} icon={icon} actions={actions} headingLevel={headingLevel} />;
}

export type SegmentOption = {
  id: string;
  label: string;
  icon?: ReactNode;
  count?: number | string;
  disabled?: boolean;
};
export type SegmentsProps = {
  label: string;
  options: readonly SegmentOption[];
  value: string;
  onChange: (id: string) => void;
  /** Full width with equal options (e.g. inside a menu or a narrow form). */
  block?: boolean;
  disabled?: boolean;
};
/** Up to four options of up to six characters each; use a select for more. The selected option is filled. */
export function Segments({
  label,
  options,
  value,
  onChange,
  block = false,
  disabled = false,
}: SegmentsProps) {
  return (
    <SegmentedControl
      className={`seg${block ? " seg--block" : ""}`}
      label={label}
      value={value}
      onChange={onChange}
      layout={block ? "fill" : "hug"}
      isDisabled={disabled}
    >
      {options.map((o) => (
        <SegmentedControlItem
          key={o.id}
          value={o.id}
          label={o.count === undefined ? o.label : `${o.label} ${o.count}`}
          icon={o.icon}
          isDisabled={o.disabled}
        />
      ))}
    </SegmentedControl>
  );
}
export type TabOption = SegmentOption & { panelId: string };
export type TabsProps = {
  label: string;
  options: readonly TabOption[];
  value: string;
  onChange: (id: string) => void;
};
export function Tabs({ label, options, value, onChange }: TabsProps) {
  return <TabList role="tablist" aria-label={label} value={value} onChange={onChange}>
    {options.map(o => (
      <Tab
        key={o.id}
        value={o.id}
        label={o.label}
        icon={o.icon}
        endContent={o.count !== undefined ? <Tag>{o.count}</Tag> : undefined}
        aria-disabled={o.disabled}
        id={`${o.panelId}-tab`}
        panelId={o.panelId}
      />
    ))}
  </TabList>;
}

export type StatusDotState = "active" | "ok" | "empty" | "scheduled" | "paused" | "warn" | "danger" | "neutral";
export type StatusDotProps = {
  state: StatusDotState;
  /** Accessible description and hover tooltip. Omit only when paired with adjacent visible text. */
  label?: string;
  size?: "sm" | "md";
  className?: string;
};
/** Shape-differentiated status indicator meeting WCAG 1.4.1 and 1.4.11 in light & dark themes. */
export function StatusDot({ state, label, size = "md", className }: StatusDotProps) {
  const classes = `vdot vdot--${state}${size === "sm" ? " vdot--sm" : ""}${className ? ` ${className}` : ""}`;
  return label ? (
    <span className={classes} role="img" aria-label={label} title={label} />
  ) : (
    <span className={classes} aria-hidden="true" />
  );
}

export type StatChipProps = {
  icon: ReactNode;
  value: ReactNode;
  /** Full screen-reader label & tooltip (e.g. "メンバー 3人"). */
  label: string;
  className?: string;
};
/** Compact icon + tabular count chip without redundant text labels. */
export function StatChip({ icon, value, label, className }: StatChipProps) {
  return (
    <span className={`stat-chip${className ? ` ${className}` : ""}`} title={label}>
      <span className="stat-chip__icon" aria-hidden="true">{icon}</span>
      <span className="stat-chip__val num" aria-hidden="true">{value}</span>
      <span className="vh">{label}</span>
    </span>
  );
}

export function formatSummaryCount(count: SummaryCount): string {
  return `${count.value}${count.precision === "at-least" ? "+" : ""}`;
}
type SummaryContent = {
  primary: string;
  secondary?: string;
  dot: StatusDotState;
  label: string;
  warning?: boolean;
  /** The value says there is nothing (公開中なし・公開なし・要確認なし). */
  none?: boolean;
};
function isZero(count: SummaryCount): boolean {
  return count.value === 0 && count.precision === "exact";
}
function summaryContent<S extends HubServiceId>(
  service: S,
  value: SummaryValueMap[S],
): SummaryContent {
  if (service === "li1") {
    const links = (value as SummaryValueMap["li1"]).links;
    const count = formatSummaryCount(links);
    return {
      primary: isZero(links) ? "—" : count,
      dot: isZero(links) ? "empty" : "active",
      none: isZero(links),
      label: `リンク ${count}件`,
    };
  }
  if (service === "banner") {
    const v = value as SummaryValueMap["banner"];
    const liveZero = isZero(v.live);
    const scheduled = !isZero(v.scheduled);
    if (!liveZero) {
      const live = formatSummaryCount(v.live);
      const sched = formatSummaryCount(v.scheduled);
      return {
        primary: live,
        dot: "active",
        ...(scheduled ? { secondary: `+${sched}` } : {}),
        label: scheduled ? `公開中 ${live}・予約 ${sched}` : `公開中 ${live}`,
      };
    }
    if (scheduled) {
      const sched = formatSummaryCount(v.scheduled);
      return {
        primary: sched,
        dot: "scheduled",
        label: `予約 ${sched}`,
      };
    }
    return {
      primary: "—",
      dot: "empty",
      none: true,
      label: "公開中なし",
    };
  }
  if (service === "logset") {
    const v = value as SummaryValueMap["logset"];
    if (v.latest) {
      return {
        primary: `v${v.latest.version}`,
        dot: "active",
        ...(v.next ? { secondary: `→ v${v.next.version}` } : {}),
        label: v.next ? `公開中 v${v.latest.version}・予約 v${v.next.version}` : `公開中 v${v.latest.version}`,
      };
    }
    if (v.next) {
      return {
        primary: `v${v.next.version}`,
        dot: "scheduled",
        label: `公開予約 v${v.next.version}`,
      };
    }
    return {
      primary: "—",
      dot: "empty",
      none: true,
      label: "公開なし",
    };
  }
  const v = value as SummaryValueMap["clip"];
  const attn = formatSummaryCount(v.attention);
  const unres = formatSummaryCount(v.unresolved);
  if (v.attention.value > 0) {
    return {
      primary: attn,
      secondary: v.unresolved.value > 0 ? `/ ${unres}` : undefined,
      dot: "warn",
      warning: true,
      label: `要確認 ${attn}・未解決 ${unres}`,
    };
  }
  if (v.unresolved.value > 0) {
    return {
      primary: unres,
      dot: "neutral",
      label: `未解決 ${unres}`,
    };
  }
  return {
    primary: "0",
    dot: "ok",
    label: "未解決 0件",
  };
}
export type SummaryCellProps<S extends HubServiceId = HubServiceId> = {
  service: S;
  summary: SummaryState<SummaryValueMap[S]>;
  href?: string;
  onRetry?: () => void;
  variant?: "cell" | "card";
  label?: string;
  layout?: "stack" | "columns";
};
export function SummaryCell<S extends HubServiceId>({
  service,
  summary,
  href,
  onRetry,
  variant = "cell",
  label,
  layout = "stack",
}: SummaryCellProps<S>) {
  const heading = (variant === "card" || label) && <span className="summary-cell__label"><ServiceGlyph icon={getService(service).icon} size={16} />{label ?? getService(service).name}</span>;
  if (summary.status !== "ready") return (
      <div className="summary-cell">
        {heading}
        {summary.status === "forbidden" && (
          <span className="status" title="権限なし">
            <LockSimple size={14} aria-hidden="true" />
            <span className="cell__none" aria-hidden="true">—</span>
            <span className="vh">権限なし</span>
          </span>
        )}
        {summary.status === "not-used" && (
          <span className="summary-cell__metric cell__none" title="未利用">
            <StatusDot state="empty" size="sm" />
            <Text as="span" type="supporting" aria-hidden="true">—</Text>
            <span className="vh">未利用</span>
          </span>
        )}
        {summary.status === "failed" && (
          <span className="summary-cell__state">
            <span className="status status--danger" title="取得失敗"><WarningCircle size={16} aria-hidden="true" />取得失敗</span>
            {summary.retryable && onRetry && (
              <Button variant="ghost" size="sm" onClick={onRetry}>
                再試行
              </Button>
            )}
          </span>
        )}
      </div>
    );
  const v = summaryContent(service, summary.value);
  const content = (
    <>
      {heading}
      {layout === "columns" && (service === "logset" || service === "clip") ? <span className="summary-cell__columns">
        {service === "logset" ? <>
          <span><small>公開</small><b>{(summary.value as SummaryValueMap["logset"]).latest ? `v${(summary.value as SummaryValueMap["logset"]).latest!.version}` : "—"}</b></span>
          <span><small>予約</small><b>{(summary.value as SummaryValueMap["logset"]).next ? `v${(summary.value as SummaryValueMap["logset"]).next!.version}` : "—"}</b></span>
        </> : <>
          <span><small>要確認</small><b className={v.warning ? "is-warn" : undefined}>{formatSummaryCount((summary.value as SummaryValueMap["clip"]).attention)}</b></span>
          <span><small>未解決</small><b>{formatSummaryCount((summary.value as SummaryValueMap["clip"]).unresolved)}</b></span>
        </>}
      </span> : (
        <span className="summary-cell__metric" title={v.label}>
          <StatusDot state={v.dot} size="sm" />
          <span className={v.none ? "cell__none num" : v.warning ? "cell__main is-warn num" : "cell__main num"} aria-hidden="true">{v.primary}</span>
          {v.secondary && <span className="cell__sub num" aria-hidden="true"><Text as="span" type="supporting">{v.secondary}</Text></span>}
          <span className="vh">{v.label}</span>
        </span>
      )}
    </>
  );
  return href ? (
    <a className="summary-cell" href={href} title={v.label}>
      {content}
    </a>
  ) : (
    <div className="summary-cell">{content}</div>
  );
}
export type RelatedPanelProps = {
  title?: string;
  summaries: WorkServiceSummary;
  services: readonly HubServiceId[];
  hrefs: Partial<Record<HubServiceId, string>>;
  onRetry?: (service: HubServiceId) => void;
  layout?: "rows" | "cards";
};
export function RelatedPanel({
  summaries,
  services,
  hrefs,
  onRetry,
  title = "関連",
  layout = "rows",
}: RelatedPanelProps) {
  return (
    <aside className={`related-panel related-panel--${layout}`} aria-label={title}>
      <Heading level={2} className="related-panel__title">{title}</Heading>
      <div className={layout === "rows" ? "related-panel__list panel panel--clip" : "related-panel__list"}>
        {services.map((s) => (
          <div key={s} className="related-panel__row">
            {layout === "rows" && <ServiceGlyph icon={getService(s).icon} size={20} />}
            <div className="related-panel__value">
              {layout === "rows" && <span className="related-panel__label">{getService(s).name}</span>}
              <SummaryCell
                service={s}
                summary={summaries[s]}
                href={hrefs[s]}
                onRetry={onRetry ? () => onRetry(s) : undefined}
                variant={layout === "cards" ? "card" : "cell"}
                layout={layout === "cards" ? "columns" : "stack"}
              />
            </div>
            {summaries[s].status === "ready" && hrefs[s] && (
              <ArrowUpRight size={16} aria-hidden="true" />
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
