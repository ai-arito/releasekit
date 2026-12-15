import { Text } from '@astryxdesign/core/Text';
import { Surface } from '@service-arito/ui';
import { CaretRight, Cube, Plus } from "@phosphor-icons/react";
import { useListPage } from "../../components/list-page";
import { useAccountNavigation } from "../../context/navigation-context";
import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { Avatar, Button, EmptyState, LoadErrorNotice, PageHeader, SkeletonCards } from "../../components/ui";
import { CreateWorkDialog } from "../../components/create-work-dialog";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import type { Work } from "../../lib/types";

export function CircleWorksPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const { href } = useAccountNavigation();
  const { items: works, controls, reload, error: loadError } = useListPage<Work>(`/circles/${circle.id}/works`);
  const [createOpen, setCreateOpen] = useState(false);
  const canCreate = circle.permissions.includes("work.create");
  const createButton = canCreate ? <Button onClick={() => setCreateOpen(true)} aria-label="作品を作成" title="作品を作成"><Plus size={16} aria-hidden="true" />作成</Button> : undefined;
  if (!works) return <><PageHeader title="作品" />{loadError ? <LoadErrorNotice message={loadError} onRetry={reload} /> : <SkeletonCards />}</>;
  return (
    <>
      <PageHeader title="作品" action={works.length > 0 ? createButton : undefined} />
      {works.length === 0 ? <EmptyState icon={<Cube size={24} />} label="作品はありません" action={createButton} /> : (
        <Surface padding={0} className="panel panel--clip">
          {works.map((work) => (
            <Link key={work.id} className="row" to={href(`/app/circles/${circle.id}/works/${work.id}`)}>
              <Avatar name={work.name} src={work.iconUrl} size="md" square />
              <span className="row__main"><Text as="span" type="body"><span className="row__title">{work.name}</span></Text>{work.languageSettings && work.languageSettings.locales.length > 1 && <Text as="span" type="supporting"><span className="row__sub">{work.languageSettings.locales.join("・")}</span></Text>}</span>
              <CaretRight size={16} className="row__caret" aria-hidden="true" />
            </Link>
          ))}
        </Surface>
      )}
      {controls}
      <CreateWorkDialog circleId={circle.id} open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}
