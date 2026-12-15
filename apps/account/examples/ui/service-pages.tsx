import { Input } from '@service-arito/ui';
import { useState } from "react";
import {
  ArrowUpRight,
  ArrowBendDownRight,
  BracketsCurly,
  CalendarBlank,
  CheckCircle,
  Clock,
  Copy,
  GitMerge,
  Image,
  MagnifyingGlass,
  PencilSimple,
  Trash,
  Question,
  Prohibit,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  Button,
  IconButton,
  EmptyState,
  Segments,
  ServiceGlyph,
  Tabs,
  Tag,
} from "@service-arito/ui";
import type { SavedWorkContext } from "@service-arito/brand/contracts";
import {
  BANNERS,
  CLIPS,
  ENTRIES,
  LINKS,
  LOGSET_OUTPUTS,
  WORKS,
} from "./samples";
type Props = {
  service: "li1" | "banner" | "logset" | "clip";
  context: SavedWorkContext;
  onEdit: () => void;
  onDelete: () => void;
  onCopy: (text: string) => void;
  bannerSize?: "small" | "medium" | "large";
};
function PublicUrls({
  service,
  onCopy,
  work,
  onIssue,
}: {
  service: "banner" | "logset";
  onCopy: Props["onCopy"];
  work: (typeof WORKS)[number];
  onIssue: () => void;
}) {
  const [locale, setLocale] = useState("ja");
  const json =
    service === "banner"
      ? `banner.releasekit.example.com/public/v1/works/${work.pub}…/banners.json?locale=${locale}`
      : LOGSET_OUTPUTS[work.id][0];
  const code =
    service === "banner"
      ? work.id === "w1" && locale === "ja"
        ? "Bn7xQ2a"
        : ""
      : LOGSET_OUTPUTS[work.id][1];
  return (
    <div className="public-urls">
      <div className="public-urls__row">
        <span className="public-urls__label">
          <BracketsCurly size={17} />
          公開JSON
        </span>
        <code>{json}</code>
        {service === "banner" && (
          <Segments
            label="言語"
            value={locale}
            onChange={setLocale}
            options={work.detail.split(" · ").map((id) => ({ id, label: id }))}
          />
        )}
        <IconButton
          label="公開JSONをコピー"
          onClick={() => onCopy(`https://${json}`)}
        >
          <Copy size={16} />
        </IconButton>
        <IconButton label="公開JSONを開く" onClick={() => onCopy(json)}>
          <ArrowUpRight size={16} />
        </IconButton>
      </div>
      <div className="public-urls__row">
        <span className="public-urls__label">
          <ServiceGlyph icon="link" size={17} />
          li1
        </span>
        {code ? (
          <>
            <button
              type="button"
              className="fixed-link"
              onClick={() => onCopy(`https://links.releasekit.example.com/${code}`)}
            >
              links.releasekit.example.com/{code}
              <Copy size={14} />
            </button>
            <Button variant="ghost" onClick={onCopy.bind(null, code)}>
              固定リンク
              <ArrowUpRight size={14} />
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onIssue}>
            発行
          </Button>
        )}
      </div>
    </div>
  );
}
export function ServiceExample({
  service,
  context,
  onEdit,
  onDelete,
  onCopy,
  bannerSize = "medium",
}: Props) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("all");
  const work = WORKS.find((w) => w.id === context?.workId);
  if (service === "li1") {
    const links = LINKS.filter(
      (l) =>
        (context?.workId
          ? l.workId === context.workId
          : l.workId === null ||
            WORKS.some(
              (w) => w.id === l.workId && w.circleId === context?.circleId,
            )) &&
        (filter === "all" || l.source === filter) &&
        `${l.code} ${l.memo} ${l.destination}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
    return (
      <>
        <div className="link-filters">
          <label className="example-search">
            <MagnifyingGlass size={16} />
            <Input
              aria-label="固定リンクを検索"
              placeholder="コード・リンク先・メモで検索"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <Segments
            label="発行元"
            value={filter}
            onChange={setFilter}
            options={[
              { id: "all", label: "すべて" },
              { id: "manual", label: "手動" },
              { id: "banner", label: "banner" },
              { id: "logset", label: "logset" },
            ]}
          />
        </div>
        <div className="link-meta">
          {links.length}件{work && <Tag>{work.name}</Tag>}
        </div>
        <div className="link-list">
          {links.map((l) => (
            <article key={l.code} className="link-row">
              <div className="link-row__main">
                <div className="link-row__heading">
                  <h2>{l.memo || l.code}</h2>
                  {l.source !== "manual" && (
                    <Tag tone="accent">
                      <ServiceGlyph
                        icon={l.source === "banner" ? "banner" : "history"}
                        size={14}
                      />
                      {l.source}
                    </Tag>
                  )}
                  {l.query && <Tag>+クエリ</Tag>}
                  {l.suspended && <Tag tone="danger">運営者が停止中</Tag>}
                </div>
                <span className="destination">
                  <ArrowBendDownRight size={15} />
                  <span>{l.destination}</span>
                </span>
                <div className="example-row-actions">
                  <IconButton label={`${l.code}を開く`} onClick={onEdit}>
                    <ArrowUpRight size={16} />
                  </IconButton>
                  <IconButton label={`${l.code}を編集`} onClick={onEdit}>
                    <PencilSimple size={16} />
                  </IconButton>
                  <IconButton label={`${l.code}を削除`} onClick={onDelete}>
                    <Trash size={16} />
                  </IconButton>
                </div>
              </div>
              <button
                type="button"
                className="fixed-link"
                onClick={() => onCopy(`https://links.releasekit.example.com/${l.code}`)}
              >
                links.releasekit.example.com/{l.code}
                <Copy size={14} />
              </button>
            </article>
          ))}
        </div>
      </>
    );
  }
  if (service === "banner")
    return (
      <>
        {work && (
          <PublicUrls
            key={work.id}
            service="banner"
            work={work}
            onCopy={onCopy}
            onIssue={onEdit}
          />
        )}
        <div className={`banner-grid banner-grid--${bannerSize}`}>
          {BANNERS.filter(
            (b) =>
              b.workId === context?.workId &&
              (b.workId !== null || context?.circleId === "c1"),
          ).map((b) => (
            <article key={b.id} className="banner-card">
              <div
                className={`banner-card__media${b.status === "終了" ? " is-ended" : ""}`}
              >
                <Tag>
                  {b.status === "公開中" ? (
                    <CheckCircle size={13} />
                  ) : (
                    <Clock size={13} />
                  )}{" "}
                  {b.status === "公開予約" ? "予約" : b.status}
                </Tag>
                <Image size={30} aria-hidden="true" />
              </div>
              <div className="banner-card__body">
                <div className="banner-card__destination">
                  {b.destination}
                  <ArrowUpRight size={14} />
                </div>
                <div className="banner-card__locales">
                  {b.locales.map((l) => (
                    <Tag key={l}>{l}</Tag>
                  ))}
                  <span>P{b.priority}</span>
                </div>
                <div className="banner-card__footer">
                  <span>
                    <CalendarBlank size={14} />
                    {b.period}
                  </span>
                  <IconButton label={`${b.id}を編集`} onClick={onEdit}>
                    <PencilSimple size={16} />
                  </IconButton>
                  <IconButton label={`${b.id}を削除`} onClick={onDelete}>
                    <Trash size={16} />
                  </IconButton>
                </div>
              </div>
            </article>
          ))}
        </div>
      </>
    );
  if (service === "logset")
    return (
      <>
        {work && (
          <PublicUrls
            key={work.id}
            service="logset"
            work={work}
            onCopy={onCopy}
            onIssue={onEdit}
          />
        )}
        <div className="entries-list">
          {ENTRIES.filter((e) => e.workId === context?.workId).map((e) => (
            <article key={e.version} className="entry-row">
              <div className="entry-row__version">
                <b>{e.version}</b>
                <small>{e.date}</small>
                <div className="gallery-actions">
                  {e.scheduled && <Tag tone="outline">公開予約</Tag>}
                  <Tag tone={e.type === "機能追加" ? "accent" : "neutral"}>
                    {e.type}
                  </Tag>
                  {e.channel && <Tag>{e.channel}</Tag>}
                </div>
              </div>
              <div className="entry-row__body">
                {e.title && <h2>{e.title}</h2>}
                <p>{e.body}</p>
                <small>
                  {e.platforms} · {e.locales}
                </small>
                <div className="example-row-actions">
                  <IconButton label={`${e.version}を編集`} onClick={onEdit}>
                    <PencilSimple size={16} />
                  </IconButton>
                  <IconButton label={`${e.version}を削除`} onClick={onDelete}>
                    <Trash size={16} />
                  </IconButton>
                </div>
              </div>
            </article>
          ))}
        </div>
      </>
    );
  const clips = CLIPS.filter((c) => c.workId === context?.workId);
  const visible = clips.filter((c) => tab === "all" || c.kind === tab);
  return (
    <>
      <Tabs
        label="要確認"
        value={tab}
        onChange={setTab}
        options={[
          {
            id: "all",
            label: "すべて",
            count: clips.length,
            panelId: "attention-all",
          },
          ...[
            { id: "unclassified", label: "未分類" },
            { id: "aggregation", label: "集約先" },
            { id: "excluded", label: "スパム・対象外" },
            { id: "failure", label: "障害" },
          ].map((t) => ({
            ...t,
            count: clips.filter((c) => c.kind === t.id).length,
            panelId: `attention-${t.id}`,
          })),
        ]}
      />
      <div
        role="tabpanel"
        id={`attention-${tab}`}
        aria-labelledby={`attention-${tab}-tab`}
        className="clip-list"
      >
        {visible.map((c) => {
          const Icon = {
            unclassified: Question,
            aggregation: GitMerge,
            excluded: Prohibit,
            failure: WarningCircle,
          }[c.kind];
          return (
            <button
              type="button"
              key={`${c.source}:${c.date}`}
              className="clip-row"
              onClick={onEdit}
            >
              <Icon size={19} aria-hidden="true" />
              <span className="clip-row__content">
                <span className="clip-row__title">
                  {c.source} · {c.date}
                </span>
                <small>{c.detail}</small>
                <span className="clip-row__excerpt">{c.excerpt}</span>
              </span>
              <Tag tone={c.tone}>{c.state}</Tag>
            </button>
          );
        })}
        {!visible.length && <EmptyState icon={<CheckCircle size={30} />} />}
      </div>
    </>
  );
}
export function ClipHealth() {
  return (
    <div className="clip-health">
      {[
        { label: "受け取り", color: "var(--ok)" },
        { label: "送信", color: "var(--ok)" },
        { label: "自動整理", color: "var(--warn)" },
      ].map((h) => (
        <span key={h.label}>
          <i style={{ background: h.color }} aria-hidden="true" />
          {h.label}
        </span>
      ))}
    </div>
  );
}
