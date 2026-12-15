import { getService, pageTitle } from "@service-arito/brand";
import { Heading } from "@astryxdesign/core/Heading";
import { Tag } from "@service-arito/ui";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { LandingLayout } from "../../components/landing-layout";
import { NotFoundPage } from "../not-found";
import {
  ACCOUNT_PRIVACY_UPDATED,
  isLegalService,
  LEGAL_EFFECTIVE,
  LEGAL_SERVICES,
  LEGAL_UPDATED,
  legalServiceName,
  privacyDocument,
  termsDocument,
  type LegalService,
} from "./legal-documents";
import "../../styles/docs.css";

type LegalKind = "terms" | "privacy";

function legalPath(kind: LegalKind, service: LegalService): string {
  return service === "account" ? `/${kind}` : `/${kind}/${service}`;
}

export function LegalPage({ kind }: { kind: LegalKind }) {
  const params = useParams<{ service: string }>();
  const service = params.service ?? "account";
  if (!isLegalService(service)) return <NotFoundPage />;

  const title = kind === "privacy" ? "プライバシーポリシー" : "利用規約";
  const legal = kind === "privacy" ? privacyDocument(service) : termsDocument(service);
  const updated = kind === "privacy" && service === "account" ? ACCOUNT_PRIVACY_UPDATED : LEGAL_UPDATED;
  const sections = legal.sections.map((section, index) => ({
    ...section,
    id: `section-${index + 1}`,
  }));

  useEffect(() => {
    document.title = pageTitle(service, `${getService(service).name} ${title}`);
  }, [service, title]);

  const tocList = (
    <ol className="docs-toc__list">
      {sections.map((section) => (
        <li key={section.id}>
          <a
            href={`#${section.id}`}
            onClick={(event) => {
              event.preventDefault();
              const target = document.getElementById(section.id);
              target?.scrollIntoView({ behavior: "auto" });
              target?.focus({ preventScroll: true });
              window.history.replaceState(null, "", `#${section.id}`);
            }}
          >
            {section.heading}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <LandingLayout>
      <div className="docs-layout docs-layout--legal">
        <article className="docs-article">
          <div className="docs-legal-nav">
            <nav className="docs-tabs" aria-label="法務ドキュメントの種別">
              <Link to={legalPath("terms", service)} aria-current={kind === "terms" ? "page" : undefined}>
                利用規約
              </Link>
              <Link to={legalPath("privacy", service)} aria-current={kind === "privacy" ? "page" : undefined}>
                プライバシーポリシー
              </Link>
              <Link to="/tokushoho">特定商取引法に基づく表記</Link>
            </nav>
            <nav className="docs-subtabs" aria-label={`${title}の対象サービス`}>
              {LEGAL_SERVICES.map((item) => (
                <Link
                  key={item}
                  to={legalPath(kind, item)}
                  aria-current={item === service ? "page" : undefined}
                >
                  {legalServiceName(item)}
                </Link>
              ))}
            </nav>
          </div>

          <header className="docs-article__header">
            <Heading level={1}>{legalServiceName(service)} {title}</Heading>
            <div className="docs-article__meta">
              <Tag tone="outline">施行日：{LEGAL_EFFECTIVE}</Tag>
              <Tag tone="outline">最終更新日：{updated}</Tag>
            </div>
          </header>

          <details className="docs-toc-mobile">
            <summary>目次（{sections.length}項目）</summary>
            {tocList}
          </details>

          <div className="docs-body">
            <p className="docs-lead">{legal.lead}</p>
            {sections.map((section) => (
              <section key={section.id} className="docs-section">
                <Heading level={2} id={section.id} tabIndex={-1}>{section.heading}</Heading>
                {section.body}
              </section>
            ))}
          </div>

          <footer className="docs-article__footer">
            <Link className="link" to={legalPath(kind === "privacy" ? "terms" : "privacy", service)}>
              {legalServiceName(service)} の{kind === "privacy" ? "利用規約" : "プライバシーポリシー"}を読む
            </Link>
          </footer>
        </article>

        <aside className="docs-toc-rail">
          <nav className="docs-toc-rail__inner" aria-label="目次">
            <p className="docs-toc-rail__title">目次</p>
            {tocList}
          </nav>
        </aside>
      </div>
    </LandingLayout>
  );
}
