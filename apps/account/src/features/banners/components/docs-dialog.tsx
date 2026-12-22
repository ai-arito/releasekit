import { copyText as writeClipboard } from "../../shared/clipboard";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Modal, Skeleton, Tabs, type TabOption } from "@service-arito/ui";
import { ArrowSquareOut, Check, Copy, ShareNetwork } from "@phosphor-icons/react";
import { formatGuidanceText } from "./media-preview";
import { Notice } from "./notice";
import type { BannerTarget } from "../lib/banner-context";
import { displayUrl } from "../lib/format";

export const PUBLIC_JSON_DOC_PATH = "/docs/banners/public-json.md";
const PUBLIC_JSON_DOC_URL = "https://banner.releasekit.example.com/docs/public-json.md";

type DocsTab = "easy" | "spec";

const DOCS_TABS: readonly TabOption[] = [
  { id: "easy", label: "かんたん導入・共有", panelId: "banner-docs-easy" },
  { id: "spec", label: "技術仕様（開発者向け）", panelId: "banner-docs-spec" },
];

type Block =
  | { kind: "heading"; level: 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "table"; header: string[]; rows: string[][] };

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/u, "").replace(/\|$/u, "").split("|").map((cell) => cell.trim());
}

function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  function takeWhile(matches: (line: string) => boolean) {
    const start = index;
    while (index < lines.length && matches(lines[index]!)) index++;
    return lines.slice(start, index);
  }

  const fence = "```";
  while (index < lines.length) {
    const line = lines[index]!;
    const heading = /^(#{1,3})\s+(.*)$/u.exec(line);
    if (!line.trim()) {
      index++;
    } else if (line.startsWith(fence)) {
      index++;
      blocks.push({ kind: "code", text: takeWhile(row => !row.startsWith(fence)).join("\n") });
      index++;
    } else if (heading) {
      const level = heading[1]!.length;
      if (level > 1) blocks.push({ kind: "heading", level: level === 2 ? 2 : 3, text: heading[2]!.trim() });
      index++;
    } else if (line.startsWith("|")) {
      index += 2;
      const rows = takeWhile(row => row.startsWith("|")).map(tableCells);
      blocks.push({ kind: "table", header: tableCells(line), rows });
    } else if (line.startsWith("- ")) {
      const items = takeWhile(row => row.startsWith("- ")).map(row => row.slice(2));
      blocks.push({ kind: "list", items });
    } else {
      const text = takeWhile(row => !!row.trim() && !/^(```|#{1,3}\s|\||- )/u.test(row));
      blocks.push({ kind: "paragraph", text: text.join("\n") });
    }
  }
  return blocks;
}

function headingId(text: string): string {
  return `doc-${text}`;
}

function decodeAnchor(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function safeDocHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  if (["/", "./", "../", "#"].some(prefix => trimmed.startsWith(prefix))) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function DocAnchor({ id, text, onAnchor }: { id: string; text: string; onAnchor: (id: string) => void }) {
  return <a href={`#${id}`} onClick={event => { event.preventDefault(); onAnchor(id); }}>{text}</a>;
}

function Inline({ text, onAnchor }: { text: string; onAnchor: (id: string) => void }) {
  const parts: ReactNode[] = [];
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/gu;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [whole, code, label, href] = match;
    if (code !== undefined) parts.push(<code key={match.index}>{code}</code>);
    else {
      const safeHref = safeDocHref(href!);
      if (!safeHref) {
        parts.push(label);
      } else if (safeHref.startsWith("#")) {
        const id = headingId(decodeAnchor(safeHref.slice(1)));
        parts.push(<DocAnchor key={match.index} id={id} text={label!} onAnchor={onAnchor} />);
      } else {
        parts.push(<a key={match.index} href={safeHref} target="_blank" rel="noopener noreferrer">{label}</a>);
      }
    }
    last = match.index + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function buildShareTemplate(options: {
  workName?: string;
  locale?: string | null;
  deliveryUrl?: string | null;
  guidanceText?: string | null;
}): string {
  const lines = ["【バナー配信の組み込みお願い】"];
  if (options.workName) lines.push(`作品：${options.workName}`);
  if (options.deliveryUrl) {
    lines.push(`配信 URL${options.locale ? `（${options.locale}）` : ""}：${options.deliveryUrl}`);
  }
  lines.push(`推奨サイズ：${options.guidanceText ?? "管理画面で確認"}`);
  lines.push(`技術仕様（HTTP / サンプルコード）：${PUBLIC_JSON_DOC_URL}`);
  lines.push("");
  lines.push("※一度組み込んでいただければ、今後の画像差し替えやセール期間の設定はこちらの管理画面で行います。");
  return lines.join("\n");
}

const toolSteps = [
  { title: "RPGツクール MZ / MV", body: <p>タイトル画面やメニューからバナーを表示するには、JavaScript プラグインから上の配信 URL を読み込み、返ってきた画像とリンク先を表示します。そのまま使えるコード例は「技術仕様（開発者向け）」タブに用意しています。</p> },
  { title: "ティラノスクリプト／ティラノビルダー", body: <p><code>[iscript]</code> またはプラグイン内で上の配信 URL を取得し、返ってきた画像 URL を画面に表示します。通信に失敗したときは何も出さない（または前回の画像を残す）作りにすると安心です。</p> },
  { title: "Web サイト・ブラウザゲーム", body: <p>ブラウザから直接読み込んで表示できます。表示期間や並び順は管理画面の設定どおりに自動で反映されます。</p> },
];

export function DocsDialog({
  open,
  onClose,
  target,
  publicUrl,
  publicLocale,
  issuedFixedUrl,
}: {
  open: boolean;
  onClose: () => void;
  target?: BannerTarget | null;
  publicUrl?: string | null;
  publicLocale?: string | null;
  issuedFixedUrl?: string | null;
}) {
  const [tab, setTab] = useState<DocsTab>("easy");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [state, setState] = useState<{ status: "idle" } | { status: "loading" } | { status: "ready"; blocks: Block[] } | { status: "error" }>({ status: "idle" });
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setTab("easy");
      setCopiedKey(null);
      setCopyError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || tab !== "spec" || state.status === "ready") return;
    const controller = new AbortController();
    setState({ status: "loading" });
    fetch(PUBLIC_JSON_DOC_PATH, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        setState({ status: "ready", blocks: parseMarkdown(await response.text()) });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [open, tab, state.status]);

  const specHeadings = useMemo(
    () =>
      state.status === "ready"
        ? state.blocks
            .filter((block): block is Extract<Block, { kind: "heading" }> => block.kind === "heading" && block.level === 2)
            .map((block) => ({ id: headingId(block.text), text: block.text }))
        : [],
    [state],
  );

  const scrollTo = (id: string) => {
    const targetElement = bodyRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
    if (!(targetElement instanceof HTMLElement)) return;
    targetElement.scrollIntoView({ block: "start" });
    targetElement.focus({ preventScroll: true });
  };

  async function copyText(key: string, text: string) {
    setCopyError(null);
    if (await writeClipboard(text)) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1_800);
    } else {
      setCopyError("クリップボードへコピーできませんでした。");
    }
  }

  const guidanceText = target?.mediaGuidance ? formatGuidanceText(target.mediaGuidance) : null;
  const effectiveDeliveryUrl = issuedFixedUrl ?? publicUrl ?? null;
  const shareMessage = buildShareTemplate({
    workName: target?.scope === "work" ? target.name : undefined,
    locale: publicLocale,
    deliveryUrl: effectiveDeliveryUrl,
    guidanceText,
  });

  return (
    <Modal open={open} title="ゲームへの組み込み方" size="lg" tall onClose={onClose}>
      <div className="docs" ref={bodyRef}>
        <Tabs label="組み込み方の表示切り替え" options={DOCS_TABS} value={tab} onChange={(value) => setTab(value as DocsTab)} />
        {copyError && <Notice>{copyError}</Notice>}

        <div
          id="banner-docs-easy"
          role="tabpanel"
          aria-labelledby="banner-docs-easy-tab"
          className="docs__panel"
          hidden={tab !== "easy"}
        >
          <p className="docs__lead">最初の 1 回だけゲームへ組み込めば、そのあとのバナー差し替えや期間予約は管理画面だけで完結します。</p>

          {target?.scope === "work" && publicUrl && (
            <section className="docs__card" aria-labelledby="docs-delivery-url">
              <h3 id="docs-delivery-url">この作品の配信 URL</h3>
              <div className="docs__url-row">
                <span className="docs__url-label">
                  配信 URL{publicLocale ? `（${publicLocale}）` : ""}
                </span>
                <code title={publicUrl}>{displayUrl(publicUrl)}</code>
                <Button variant="secondary" size="sm" onClick={() => void copyText("delivery", publicUrl)}>
                  {copiedKey === "delivery" ? <><Check size={16} aria-hidden="true" />コピー済み</> : <><Copy size={16} aria-hidden="true" />コピー</>}
                </Button>
              </div>
              {issuedFixedUrl && (
                <div className="docs__url-row">
                  <span className="docs__url-label">配信 URL の固定リンク（li1）</span>
                  <code title={issuedFixedUrl}>{displayUrl(issuedFixedUrl)}</code>
                  <Button variant="secondary" size="sm" onClick={() => void copyText("fixed", issuedFixedUrl)}>
                    {copiedKey === "fixed" ? <><Check size={16} aria-hidden="true" />コピー済み</> : <><Copy size={16} aria-hidden="true" />コピー</>}
                  </Button>
                </div>
              )}
            </section>
          )}

          <section className="docs__card" aria-labelledby="docs-share-heading">
            <div className="docs__card-row">
              <div className="docs__card-copy">
                <h3 id="docs-share-heading">スクリプト・プログラム担当に共有する</h3>
                <p className="docs__hint">配信 URL・推奨サイズ・仕様書リンクをまとめた案内をコピーして、そのままチャット等で渡せます。</p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void copyText("share", shareMessage)}>
                {copiedKey === "share"
                  ? <><Check size={16} aria-hidden="true" />共有用の案内をコピーしました</>
                  : <><ShareNetwork size={16} aria-hidden="true" />共有用の案内をコピー</>}
              </Button>
            </div>
          </section>

          <section className="docs__section" aria-labelledby="docs-tools-heading">
            <h3 id="docs-tools-heading">ツール別の導入ポイント</h3>
            <ol className="docs__steps">
              {toolSteps.map(({ title, body }, index) => (
                <li key={title} className="docs__step-card">
                  <span className="docs__step-num num" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                  <div className="docs__step-body">
                    <h4>{title}</h4>
                    {body}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div
          id="banner-docs-spec"
          role="tabpanel"
          aria-labelledby="banner-docs-spec-tab"
          className="docs__panel docs__body"
          hidden={tab !== "spec"}
        >
          {state.status === "loading" && (
            <div className="docs__loading" role="status" aria-busy="true">
              <span className="vh">技術仕様を読み込んでいます</span>
              <Skeleton variant="heading" width="40%" />
              <Skeleton variant="text" width="90%" />
              <Skeleton variant="text" width="80%" />
              <Skeleton variant="block" height={96} />
            </div>
          )}
          {state.status === "error" && <Notice>仕様書を読み込めませんでした。</Notice>}
          {state.status === "ready" && specHeadings.length > 0 && (
            <details className="docs__toc">
              <summary>このページの目次</summary>
              <nav aria-label="技術仕様の目次">
                <ul className="docs__toc-list">
                  {specHeadings.map((item) => (
                    <li key={item.id}>
                      <DocAnchor id={item.id} text={item.text} onAnchor={scrollTo} />
                    </li>
                  ))}
                </ul>
              </nav>
            </details>
          )}
          {state.status === "ready" && state.blocks.map((block, index) => {
            switch (block.kind) {
              case "heading":
                return block.level === 2
                  ? <h3 key={index} id={headingId(block.text)} tabIndex={-1} className="docs__h2">{block.text}</h3>
                  : <h4 key={index} id={headingId(block.text)} tabIndex={-1} className="docs__h3">{block.text}</h4>;
              case "paragraph":
                return <p key={index}><Inline text={block.text} onAnchor={scrollTo} /></p>;
              case "list":
                return <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}><Inline text={item} onAnchor={scrollTo} /></li>)}</ul>;
              case "code":
                return <pre key={index} tabIndex={0} role="region" aria-label="コード例"><code>{block.text}</code></pre>;
              case "table":
                return (
                  <div key={index} className="docs__table">
                    <table>
                      <thead><tr>{block.header.map((cell, cellIndex) => <th key={cellIndex} scope="col"><Inline text={cell} onAnchor={scrollTo} /></th>)}</tr></thead>
                      <tbody>{block.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}><Inline text={cell} onAnchor={scrollTo} /></td>)}</tr>
                      ))}</tbody>
                    </table>
                  </div>
                );
            }
          })}
          {state.status !== "loading" && (
            <p className="docs__source">
              <a className="link" href={PUBLIC_JSON_DOC_PATH} target="_blank" rel="noopener noreferrer">Markdown のまま新しいタブで開く<ArrowSquareOut size={14} aria-hidden="true" /></a>
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
