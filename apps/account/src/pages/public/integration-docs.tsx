import { pageTitle } from "@service-arito/brand";
import { ActionLink, Button, Notice } from "../../components/ui";
import { FileText } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation, useParams } from "react-router-dom";
import { LandingLayout } from "../../components/landing-layout";
import { MarkdownBlocks, parseMarkdown, type Block } from "../../lib/markdown";
import { NotFoundPage } from "../not-found";
import "../../styles/docs.css";

const INTEGRATION_DOCS = [
  { slug: null, file: "setup", label: "外部連携の手順" },
  { slug: "banner-public-json", file: "banner-public-json", label: "バナーの公開 JSON" },
  { slug: "codex-mcp", file: "codex-mcp", label: "Codex 向け（AI に渡す指示）" },
  { slug: "li1-mcp", file: "li1-mcp", label: "リンクの埋め込みと MCP" },
] as const;

type IntegrationDoc = (typeof INTEGRATION_DOCS)[number];

function docPath(doc: IntegrationDoc): string {
  return doc.slug === null ? "/docs/integrations" : `/docs/integrations/${doc.slug}`;
}

function docHref(file: string): string | null {
  const doc = INTEGRATION_DOCS.find((item) => item.file === file);
  return doc ? docPath(doc) : `/docs/integrations/${file}.md`;
}

export function IntegrationDocsPage() {
  const { doc: slug } = useParams();
  const doc = INTEGRATION_DOCS.find((item) => item.slug === (slug ?? null));
  if (!doc) return <NotFoundPage />;
  return <IntegrationDoc key={doc.file} doc={doc} />;
}

function IntegrationDoc({ doc }: { doc: IntegrationDoc }) {
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const markdownUrl = `/docs/integrations/${doc.file}.md`;

  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetch(markdownUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setSource(await response.text());
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [markdownUrl, attempt]);

  const blocks = useMemo<Block[] | null>(() => source === null ? null : parseMarkdown(source), [source]);
  const title = blocks?.find((block) => block.kind === "heading" && block.level === 1);
  const sections = blocks?.filter((block): block is Extract<Block, { kind: "heading" }> => block.kind === "heading" && block.level === 2) ?? [];

  useEffect(() => {
    if (title?.kind === "heading") document.title = pageTitle("account", title.text);
  }, [title]);

  useEffect(() => {
    if (!blocks || location.hash === "") return;
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    target?.scrollIntoView();
    target?.focus({ preventScroll: true });
  }, [blocks, location.hash]);

  const tocList = sections.length > 0 ? (
    <ol className="docs-toc__list">
      {sections.map((section) => (
        <li key={section.id}>
          <Link
            to={{ hash: section.id }}
            onClick={() => {
              const target = document.getElementById(section.id);
              target?.scrollIntoView();
              target?.focus({ preventScroll: true });
            }}
          >
            {section.text.replace(/`/gu, "")}
          </Link>
        </li>
      ))}
    </ol>
  ) : null;

  const hasToc = Boolean(blocks && tocList && sections.length > 1);

  return (
    <LandingLayout>
      <div className="docs-layout docs-layout--three">
        <aside className="docs-nav-rail" aria-label="手順書ナビゲーション">
          <p className="docs-nav-rail__title">開発者向けドキュメント</p>
          <nav className="docs-nav" aria-label="手順書">
            {INTEGRATION_DOCS.map((item) => (
              <NavLink key={item.file} to={docPath(item)} end>{item.label}</NavLink>
            ))}
          </nav>
        </aside>

        <article className="docs-article">
          <div className="docs-article__bar">
            <span className="docs-article__crumb">{doc.label}</span>
            <ActionLink variant="secondary" size="sm" href={markdownUrl} target="_blank" rel="noreferrer">
              <FileText size={16} aria-hidden="true" />Markdown（AI に渡す用）<span className="vh">（新しいタブで開く）</span>
            </ActionLink>
          </div>

          {error && (
            <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={() => setAttempt((current) => current + 1)}>再試行</Button>}>
              手順書を読み込めませんでした。
            </Notice>
          )}
          {!error && !blocks && <p className="docs-loading" role="status">読み込んでいます…</p>}

          {hasToc && (
            <details className="docs-toc-mobile">
              <summary>このページの目次（{sections.length}項目）</summary>
              {tocList}
            </details>
          )}

          {blocks && (
            <div className="docs-body">
              <MarkdownBlocks blocks={blocks} docHref={docHref} />
            </div>
          )}
        </article>

        {hasToc && (
          <aside className="docs-toc-rail">
            <nav className="docs-toc-rail__inner" aria-label="このページの目次">
              <p className="docs-toc-rail__title">このページの目次</p>
              {tocList}
            </nav>
          </aside>
        )}
      </div>
    </LandingLayout>
  );
}
