import { NOTE_BODY_MAX_LENGTH } from "@service-arito/banner-core/browser";
import type { BannerTarget } from "./banner-context";

export { NOTE_BODY_MAX_LENGTH };

export type NoteTarget = {
  scope: "circle" | "work";
  id: string;
  name: string;
};

export function noteTarget(
  target: Pick<BannerTarget, "scope" | "id" | "name">,
): NoteTarget {
  return { scope: target.scope, id: target.id, name: target.name };
}

export function notePath(target: Pick<NoteTarget, "scope" | "id">): string {
  return target.scope === "work"
    ? `/works/${encodeURIComponent(target.id)}/note`
    : `/circles/${encodeURIComponent(target.id)}/note`;
}
