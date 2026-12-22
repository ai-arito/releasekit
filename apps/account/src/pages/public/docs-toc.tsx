import type { ReactNode } from "react";

type Section = { id: string; heading: string };

export function DocsToc({ sections }: { sections: readonly Section[] }) {
  return (
    <ol className="docs-toc__list">
      {sections.map(({ id, heading }) => (
        <li key={id}>
          <a
            href={`#${id}`}
            onClick={(event) => {
              event.preventDefault();
              const target = document.getElementById(id);
              target?.scrollIntoView({ behavior: "auto" });
              target?.focus({ preventScroll: true });
              window.history.replaceState(null, "", `#${id}`);
            }}
          >
            {heading}
          </a>
        </li>
      ))}
    </ol>
  );
}

export function DocsTocRail({ title = "このページの目次", children }: { title?: string; children: ReactNode }) {
  return (
    <aside className="docs-toc-rail">
      <nav className="docs-toc-rail__inner" aria-label={title}>
        <p className="docs-toc-rail__title">{title}</p>
        {children}
      </nav>
    </aside>
  );
}
