import { useState } from "react";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { IconButton } from "@service-arito/ui";

const PAGE_SIZE = 50;

export function useWorkPage<T>(works: readonly T[], circleId?: string) {
  const [position, setPosition] = useState({ circleId, index: 0 });
  const total = Math.ceil(works.length / PAGE_SIZE);
  const index = position.circleId === circleId ? Math.max(0, Math.min(position.index, total - 1)) : 0;
  if (index !== position.index || position.circleId !== circleId) setPosition({ circleId, index });

  return {
    items: works.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE),
    controls: total > 1 && (
      <nav className="row" aria-label="作品のページ">
        <IconButton label="前のページ" disabled={index === 0} onClick={() => setPosition({ circleId, index: index - 1 })}>
          <CaretLeft size={20} aria-hidden="true" />
        </IconButton>
        <span aria-current="page">{index + 1} / {total}</span>
        <IconButton label="次のページ" disabled={index + 1 === total} onClick={() => setPosition({ circleId, index: index + 1 })}>
          <CaretRight size={20} aria-hidden="true" />
        </IconButton>
      </nav>
    ),
  };
}
