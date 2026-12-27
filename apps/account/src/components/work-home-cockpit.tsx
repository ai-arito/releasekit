import { LockSimple, Plus } from "@phosphor-icons/react";
import { contextSearch, getService } from "@service-arito/brand";
import { HUB_SERVICES, type HubServiceId, type LogsetSummary, type WorkSummary, type WorkServiceSummary } from "@service-arito/brand/contracts";
import { formatSummaryCount as count, ServiceGlyph, StatusDot, Tag } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAccount } from "../context/account-context";
import { useAccountNavigation } from "../context/navigation-context";
import { roleLabel } from "../lib/format";
import { servicePath } from "../lib/landing-routes";
import { accessibleServices } from "../lib/service-access";
import type { CircleDetail, Work } from "../lib/types";
import { MAX_WORK_LOCALES } from "../../shared/work-languages";
import { Button, Notice } from "./ui";
import { resolveWorkLocales, workLocaleDisplayName, WorkLocalesModal } from "./work-locales-modal";
import { isZeroCount } from "./work-summaries";

const tools = {
  li1: { permission: "link.create", action: "リンクを作る", purpose: "ストアや配布ページの URL を短縮してクリック数を計測" },
  banner: { permission: "banner.create", action: "バナーを作る", purpose: "ゲーム内や公式サイトに出す告知バナーを配信・公開予約" },
  logset: { permission: "logset.create", action: "更新履歴を書く", purpose: "体験版・製品版などのアップデート内容をバージョンごとに公開" },
  clip: { permission: "clip.view", action: "セットアップ →", purpose: "ゲームのクラッシュやプレイヤーの不具合報告を収集" },
} as const;

function isFresh({ li1, banner, logset, clip }: WorkServiceSummary) {
  return (li1.status === "not-used" || (li1.status === "ready" && isZeroCount(li1.value.links)))
    && (banner.status === "not-used" || (banner.status === "ready" && isZeroCount(banner.value.live) && isZeroCount(banner.value.scheduled)))
    && (clip.status === "not-used" || (clip.status === "ready" && isZeroCount(clip.value.unresolved) && isZeroCount(clip.value.attention)))
    && (logset.status === "not-used" || (logset.status === "ready" && !logset.value.latest && !logset.value.next
      && !logset.value.recent?.length && (!logset.value.publishedCount || isZeroCount(logset.value.publishedCount))
      && (!logset.value.scheduledCount || isZeroCount(logset.value.scheduledCount))));
}

function Releases({ data }: { data?: LogsetSummary }) {
  const entries = data?.recent ?? [
    ...(data?.next ? [{ ...data.next, state: "scheduled" }] : []),
    ...(data?.latest ? [{ ...data.latest, state: "published" }] : []),
  ];
  if (!entries.length) return <div className="home-row">{tools.logset.purpose}</div>;
  return entries.slice(0, 3).map((entry, index) => {
    const scheduled = entry.state === "scheduled";
    return <div className="home-row home-release" key={`${entry.publishedAt}-${index}`}>
      <span><StatusDot state={scheduled ? "scheduled" : "active"} size="sm" /> {scheduled ? "公開予約" : "公開中"}</span>
      <strong>{/^v/i.test(entry.version) ? entry.version : `v${entry.version}`}</strong>
      <span>{entry.title} {entry.updateType} {entry.channel && <Tag tone="outline">{entry.channel}</Tag>}</span>
      <time dateTime={new Date(entry.publishedAt).toISOString()}>{new Date(entry.publishedAt).toLocaleDateString("ja-JP")}</time>
    </div>;
  });
}

export function WorkHomeCockpit({ circle, work, summary, error }: {
  circle: CircleDetail; work: Work; summary?: WorkSummary | null; error?: string | null;
}) {
  const { refresh } = useAccount();
  const { returnTo } = useAccountNavigation();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Work["languageSettings"]>();
  useEffect(() => {
    setOpen(location.hash === "#languages" || returnTo?.service === "logset");
  }, [location.key, returnTo?.service]);
  const canUpdate = circle.permissions.includes("work.update");
  const settings = saved ?? work.languageSettings;
  const { locales, primaryLocale } = resolveWorkLocales(settings);
  const usable = new Set(accessibleServices(circle.permissions).map(item => item.service.id));
  const search = contextSearch({ circleId: circle.id, workId: work.id }, "account");
  const path = (id: HubServiceId) => servicePath(id, work.id) + search;
  const services = summary?.services;
  const fresh = services && !error && isFresh(services) && HUB_SERVICES.every(id => usable.has(id));
  const log = services?.logset.status === "ready" ? services.logset.value : undefined;
  const clip = services?.clip.status === "ready" ? services.clip.value : undefined;
  const urgent = clip && clip.attention.value > 0;
  function unavailable(id: HubServiceId) {
    if (!usable.has(id) || services?.[id].status === "forbidden") return <span><LockSimple /> 閲覧権限なし</span>;
    if (error || services?.[id].status === "failed") return <span>取得失敗</span>;
    return null;
  }
  function name(id: HubServiceId) {
    const info = getService(id);
    return <strong className="home-name"><ServiceGlyph icon={info.icon} size={18} />{info.name}</strong>;
  }
  function actions(id: HubServiceId) {
    const tool = tools[id];
    const create = circle.permissions.includes(tool.permission);
    if (id === "clip") return <Link className="btn btn--secondary" to={`/app/clip/projects/${work.id}/setup${search}`}>{tool.action}</Link>;
    return <>
      {create && <Link className="btn btn--secondary" state={{ create: true }} to={path(id)}><Plus />{tool.action}</Link>}
      {(!fresh || !create) && <Link className="btn btn--ghost" to={path(id)}>一覧 →</Link>}
    </>;
  }
  const links = services?.li1;
  const banner = services?.banner;
  const blocked = unavailable("clip");
  return <div className="home-stack" aria-busy={!services && !error}>
    {!services && !error ? <div className="skel home-loading" /> : fresh ? <>
      <h2>使いたいツールから始める</h2>
      <div className="panel home-start">{HUB_SERVICES.map(id =>
        <div className="home-row" key={id}><div>{name(id)}{tools[id].purpose}</div>{actions(id)}</div>)}</div>
    </> : <>
      <div className={`panel home-row home-health${!blocked && urgent ? " home-alert" : ""}`}>
        {name("clip")}
        {blocked ?? (!clip ? <>未導入{actions("clip")}</> : <>
          <span><StatusDot state={urgent ? "warn" : isZeroCount(clip.unresolved) ? "ok" : "neutral"} size="sm" />
            {urgent ? ` 要確認 ${count(clip.attention)}件 · ` : isZeroCount(clip.unresolved) ? " 異常なし · " : " "}
            未解決 {count(clip.unresolved)}件</span>
          <Link className={urgent ? "btn btn--primary" : "btn btn--ghost"} to={path("clip")}>{urgent ? "エラーを確認" : "開く →"}</Link>
        </>)}
      </div>
      <div className="home-pair">{(["li1", "banner"] as const).map(id =>
        <div className="panel home-card" key={id}>
          {name(id)}
          {unavailable(id) ?? <>
            <div>{id === "li1" ? <><b>{links?.status === "ready" ? count(links.value.links) : 0}</b> 件の短縮リンク</>
              : banner?.status === "ready" ? <><b>{count(banner.value.live)}</b> 件公開中　<Tag tone={isZeroCount(banner.value.scheduled) ? "outline" : "warning"}>予約 {count(banner.value.scheduled)}件</Tag></> : "未利用"}</div>
            <div className="home-actions">{actions(id)}</div>
          </>}
        </div>)}</div>
      <div className="panel home-log">
        <div className="home-row">{name("logset")}
          {unavailable("logset") ?? <>
            {log?.publishedCount && log.scheduledCount && <span>公開 {count(log.publishedCount)}件 · 予約 {count(log.scheduledCount)}件</span>}
            <div className="home-actions">{actions("logset")}</div>
          </>}
        </div>
        {!unavailable("logset") && <Releases data={log} />}
      </div>
    </>}
    {(services || error) && <div className="panel home-row home-languages">
      <strong>対応言語 {locales.length} / {MAX_WORK_LOCALES}</strong>
      <Tag tone="outline">{workLocaleDisplayName(primaryLocale)} 基準</Tag>
      {locales.filter(locale => locale !== primaryLocale).slice(0, 4).map(locale =>
        <Tag key={locale} tone="outline">{workLocaleDisplayName(locale)}</Tag>)}
      {locales.length > 5 && <span>ほか{locales.length - 5}件</span>}
      {fresh && <span>多言語で公開するときに追加</span>}
      <Button variant="secondary" onClick={() => setOpen(true)}>{!canUpdate ? "一覧を確認" : fresh ? "＋ 言語を追加" : "言語を変更"}</Button>
    </div>}
    {saved && returnTo && <Notice tone="success">言語設定を保存しました。<a className="link" href={returnTo.href}>{returnTo.name}（{returnTo.productName}）へ戻る</a></Notice>}
    <WorkLocalesModal open={open} onClose={() => setOpen(false)} circleId={circle.id} workId={work.id}
      workName={work.name} circleName={circle.name} roleLabelText={roleLabel(circle.role)}
      initialSettings={settings} canUpdate={canUpdate} canManagePermissions={circle.permissions.includes("permission.manage")}
      onSaved={async value => { setSaved(value); await refresh(); }} />
  </div>;
}
