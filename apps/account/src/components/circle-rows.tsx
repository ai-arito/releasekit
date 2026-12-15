import { Text } from '@astryxdesign/core/Text';
import { StatChip, Surface, Tag } from '@service-arito/ui';
import { CaretRight, Cube, UsersThree } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { useAccountNavigation } from "../context/navigation-context";
import { roleLabel, roleTagTone } from "../lib/format";
import type { CircleSummary } from "../lib/types";
import { Avatar } from "./ui";

export function CircleRows({ circles, currentId }: { circles: readonly CircleSummary[]; currentId?: string }) {
  const { href } = useAccountNavigation();
  return <Surface padding={0} className="panel panel--clip">{circles.map((circle) => (
    <Link to={href(`/app/circles/${circle.id}`)} key={circle.id} className="row" aria-current={circle.id === currentId ? "true" : undefined}>
      <Avatar name={circle.name} src={circle.iconUrl} size="md" square />
      <span className="row__main">
        <span className="row__title">
          <Text as="span" type="body">{circle.name}</Text>
          {circle.role !== "member" && <Tag tone={roleTagTone(circle.role)}>{roleLabel(circle.role)}</Tag>}
        </span>
        <span className="row__sub">
          {circle.memberCount !== null && (
            <StatChip icon={<UsersThree size={13} aria-hidden="true" />} value={circle.memberCount} label={`メンバー ${circle.memberCount}人`} />
          )}
          {circle.workCount !== null && (
            <StatChip icon={<Cube size={13} aria-hidden="true" />} value={circle.workCount} label={`作品 ${circle.workCount}件`} />
          )}
        </span>
      </span>
      <CaretRight size={16} className="row__caret" aria-hidden="true" />
    </Link>
  ))}</Surface>;
}
