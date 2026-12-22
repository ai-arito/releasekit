import type { ManagedBanner, ManagedCircle, ManagedWork, Session } from "./types";

export type BannerContext = { circleId?: string; workId?: string };
export type BannerTarget = ManagedWork & {
  scope: "circle" | "work";
  linkPermissions: Session["circles"][number]["linkPermissions"];
  languages: ManagedCircle["languages"];
};
export type TargetResolution =
  | { status: "ready"; target: BannerTarget; selection: string }
  | { status: "empty" | "invalid"; target: null; selection: ""; message: string };

export function resolveBannerTarget(
  { circleId, workId }: BannerContext,
  { works, circles, session }: { works: ManagedWork[]; circles: ManagedCircle[]; session: Session },
): TargetResolution {
  const invalid: TargetResolution = {
    status: "invalid", target: null, selection: "",
    message: "指定された表示範囲を利用できません。表示範囲を選び直すか、権限を確認してください。",
  };
  function membershipFor(circle: ManagedCircle) {
    const member = session.circles.find(item => item.id === circle.id);
    return circle.permissions.includes("banner.view") && member?.permissions.includes("banner.view") ? member : null;
  }

  let work = works.find(item => item.id === workId && (circleId === undefined || item.circle.id === circleId));
  if (workId !== undefined && !work) return invalid;
  if (work) circleId = work.circle.id;
  if (circleId === undefined) {
    const available = circles.filter(membershipFor);
    if (available.length !== 1) return { status: "empty", target: null, selection: "", message: "" };
    circleId = available[0]!.id;
    const visible = works.filter(item => item.circle.id === circleId && item.permissions.includes("banner.view"));
    if (visible.length === 1) work = visible[0];
  }

  const circle = circles.find(item => item.id === circleId);
  if (!circle) return invalid;
  const member = membershipFor(circle);
  if (!member || (work && (!member.works.some(item => item.id === work?.id) || !work.permissions.includes("banner.view")))) {
    return invalid;
  }
  const { id, name, permissions } = work ?? circle;
  const scope = work ? "work" : "circle";
  const publicUrls = work ? work.publicUrls.length ? work.publicUrls : [{
    locale: "ja", isDefault: true, li1Link: null,
    url: `https://banner.releasekit.example.com/public/v1/works/${encodeURIComponent(id)}/banners.json?locale=ja`,
  }] : [];
  const languages = work ? publicUrls.map(({ locale, isDefault }) => ({ locale, isDefault })) : circle.languages;
  return {
    status: "ready",
    selection: `${scope}:${id}`,
    target: {
      scope, id, name, publicUrls,
      circle: work?.circle ?? { id, name },
      mediaGuidance: work?.mediaGuidance ?? null,
      permissions: permissions.filter(permission => member.permissions.includes(permission)),
      linkPermissions: member.linkPermissions,
      languages: languages.length ? languages : [{ locale: "ja", isDefault: true }],
    },
  };
}

export function targetContext(
  target: BannerTarget,
): BannerContext {
  return {
    circleId: target.circle.id,
    ...(target.scope === "work" ? { workId: target.id } : {}),
  };
}
export function targetContains(
  target: BannerTarget,
  banner: ManagedBanner,
): boolean {
  return (
    banner.circle.id === target.circle.id &&
    banner.scope === target.scope &&
    (target.scope === "circle"
      ? banner.work === null
      : banner.work?.id === target.id)
  );
}

export function targetDelivers(
  target: BannerTarget,
  banner: ManagedBanner,
): boolean {
  if (target.scope === "circle") return targetContains(target, banner);
  return (
    banner.circle.id === target.circle.id &&
    (banner.scope === "circle"
      ? banner.work === null && !banner.excludedWorkIds.includes(target.id)
      : banner.work?.id === target.id)
  );
}

export function comparePublicOrder(
  left: ManagedBanner,
  right: ManagedBanner,
): number {
  if (left.priority !== right.priority) return left.priority - right.priority;
  if (left.createdAt !== right.createdAt)
    return right.createdAt - left.createdAt;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

export type BannerDisplayState = "active" | "scheduled" | "paused" | "ended";

export function displayState(
  banner: Pick<ManagedBanner, "paused" | "startsAt" | "endsAt">,
  current: number,
): BannerDisplayState {
  if (banner.paused) return "paused";
  if (banner.startsAt !== null && banner.startsAt > current) return "scheduled";
  if (banner.endsAt !== null && banner.endsAt <= current) return "ended";
  return "active";
}

export function nextStateChange(
  banners: readonly Pick<ManagedBanner, "startsAt" | "endsAt">[],
  current: number,
): number | null {
  let next: number | null = null;
  for (const banner of banners) {
    for (const boundary of [banner.startsAt, banner.endsAt]) {
      if (boundary !== null && boundary > current && (next === null || boundary < next)) next = boundary;
    }
  }
  return next;
}

export function deliveredIn(
  banner: ManagedBanner,
  locale: string,
  current: number,
): boolean {
  return (
    displayState(banner, current) === "active" &&
    banner.variants.some((variant) => variant.locale === locale)
  );
}

export function orderedLanguages<
  T extends { locale: string; isDefault: boolean },
>(languages: readonly T[]): T[] {
  return [
    ...languages.filter((language) => language.isDefault),
    ...languages.filter((language) => !language.isDefault),
  ];
}
