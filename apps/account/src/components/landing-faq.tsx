import { Heading } from "@astryxdesign/core/Heading";
import { useId } from "react";
import { Link } from "react-router-dom";
import { STATUS_PAGE_URL } from "../pages/public/legal-documents";
import type { FaqEntry, FaqSegment } from "../lib/creator-stories";

function renderFaqSegment(segment: FaqSegment, index: number) {
  if (typeof segment === "string") return segment;
  if (segment.kind === "status") {
    return <a key={index} className="link" href={STATUS_PAGE_URL}>{segment.label}</a>;
  }
  return <Link key={index} className="link" to={segment.to}>{segment.label}</Link>;
}

export function LandingFaqList({ items }: { items: readonly FaqEntry[] }) {
  return (
    <div className="lp-faq">
      {items.map((item) => (
        <details key={item.question}>
          <summary>{item.question}</summary>
          <p>
            {typeof item.answer === "string"
              ? item.answer
              : item.answer.map((segment, index) => renderFaqSegment(segment, index))}
          </p>
        </details>
      ))}
    </div>
  );
}

export function LandingFaq({
  items,
  title = "よくある質問",
}: {
  items: readonly FaqEntry[];
  title?: string;
}) {
  const headingId = useId();
  return (
    <section className="lp-section" aria-labelledby={headingId}>
      <Heading level={2} id={headingId} className="lp-section__title">{title}</Heading>
      <LandingFaqList items={items} />
    </section>
  );
}
