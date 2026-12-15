import type {
  BannerPermission,
  IssuedLi1Link,
  LinkPermission,
  ManagedBanner,
  ManagedCircle,
  ManagedWork,
  MediaGuidance,
  Session,
} from "./types";

export type BannerContext = {
  circleId?: string;
  workId?: string;
  source?: string;
};
export type BannerTarget = {
  mediaGuidance: MediaGuidance | null;
  scope: "circle" | "work";
  id: string;
  circle: { id: string; name: string };
  name: string;
  permissions: BannerPermission[];
  linkPermissions: LinkPermission[];
  languages: Array<{ locale: string; isDefault: boolean }>;
  publicUrls: Array<{
    locale: string;
    url: string;
    isDefault: boolean;
    li1Link: IssuedLi1Link | null;
  }>;
};
export type TargetResolution =
  | { status: "ready"; target: BannerTarget; selection: string }
  | {
      status: "empty" | "invalid";
      target: null;
      selection: "";
      message: string;
    };

const DEFAULT_LANGUAGES: Array<{ locale: string; isDefault: boolean }> = [
  { locale: "ja", isDefault: true },
];

function defaultWorkPublicUrls(workId: string): BannerTarget["publicUrls"] {
  return [
    {
      locale: "ja",
      url: `https://banner.releasekit.example.com/public/v1/works/${encodeURIComponent(workId)}/banners.json?locale=ja`,
      isDefault: true,
      li1Link: null,
    },
  ];
}

export function resolveBannerTarget(
  context: BannerContext,
  works: readonly ManagedWork[],
  circles: readonly ManagedCircle[],
  session: Session,
): TargetResolution {
  const invalid = (): TargetResolution => ({
    status: "invalid",
    target: null,
    selection: "",
    message:
      "指定された表示範囲を利用できません。表示範囲を選び直すか、権限を確認してください。",
  });
  const circleTarget = (circle: ManagedCircle): TargetResolution => {
    const membership = session.circles.find((item) => item.id === circle.id);
    if (
      !membership ||
      !circle.permissions.includes("banner.view") ||
      !membership.permissions.includes("banner.view")
    )
      return invalid();
    return {
      status: "ready",
      selection: `circle:${circle.id}`,
      target: {
        scope: "circle",
        id: circle.id,
        circle: { id: circle.id, name: circle.name },
        name: circle.name,
        mediaGuidance: null,
        permissions: circle.permissions.filter((permission) =>
          membership.permissions.includes(permission),
        ),
        linkPermissions: membership.linkPermissions,
        languages: circle.languages.length > 0 ? circle.languages : DEFAULT_LANGUAGES,
        publicUrls: [],
      },
    };
  };
  const workTarget = (work: ManagedWork): TargetResolution => {
    const circle = circles.find((item) => item.id === work.circle.id);
    const membership = session.circles.find(
      (item) => item.id === work.circle.id,
    );
    if (
      !circle ||
      !membership ||
      !membership.works.some((item) => item.id === work.id) ||
      !work.permissions.includes("banner.view") ||
      !circle.permissions.includes("banner.view") ||
      !membership.permissions.includes("banner.view")
    )
      return invalid();
    const publicUrls =
      work.publicUrls.length > 0 ? work.publicUrls : defaultWorkPublicUrls(work.id);
    return {
      status: "ready",
      selection: `work:${work.id}`,
      target: {
        scope: "work",
        id: work.id,
        circle: work.circle,
        name: work.name,
        mediaGuidance: work.mediaGuidance,
        permissions: work.permissions.filter((permission) =>
          membership.permissions.includes(permission),
        ),
        linkPermissions: membership.linkPermissions,
        languages: publicUrls.map(({ locale, isDefault }) => ({
          locale,
          isDefault,
        })),
        publicUrls,
      },
    };
  };
  const circleId = context.circleId;
  const workId = context.workId;
  if (workId !== undefined) {
    const work = works.find(
      (item) =>
        item.id === workId &&
        (circleId === undefined || item.circle.id === circleId),
    );
    return work ? workTarget(work) : invalid();
  }
  if (circleId !== undefined) {
    const circle = circles.find((item) => item.id === circleId);
    return circle ? circleTarget(circle) : invalid();
  }
  const viewableCircles = circles.filter((circle) => {
    const membership = session.circles.find((item) => item.id === circle.id);
    return Boolean(
      membership &&
        circle.permissions.includes("banner.view") &&
        membership.permissions.includes("banner.view"),
    );
  });
  if (viewableCircles.length === 1) {
    const onlyCircle = viewableCircles[0]!;
    const circleWorks = works.filter(
      (work) =>
        work.circle.id === onlyCircle.id &&
        work.permissions.includes("banner.view"),
    );
    if (circleWorks.length === 1) {
      return workTarget(circleWorks[0]!);
    }
    return circleTarget(onlyCircle);
  }
  return {
    status: "empty",
    target: null,
    selection: "",
    message: "",
  };
}

export function targetContext(
  target: BannerTarget,
): Pick<BannerContext, "circleId" | "workId"> {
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
      if (
        boundary !== null &&
        boundary > current &&
        (next === null || boundary < next)
      )
        next = boundary;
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

export function bannerReturnPath(url: URL): string {
  if (!/^\/app\/?$/.test(url.pathname))
    throw new Error("管理画面からログインし直してください。");
  const query = new URLSearchParams();
  for (const key of ["circle", "work", "from"])
    for (const value of url.searchParams.getAll(key)) query.append(key, value);
  const path = url.pathname + (query.size ? `?${query}` : "");
  if (path.length > 2048)
    throw new Error(
      "作業対象の URL が長すぎます。表示範囲を選び直してください。",
    );
  return path;
}
export function bannerLoginHref(url: URL): string {
  return `/api/v1/auth/start?${new URLSearchParams({ next: bannerReturnPath(url) })}`;
}

export function draftFingerprint(
  name: string,
  priority: string,
  startsAt: string,
  endsAt: string,
  variants: readonly {
    locale: string;
    useDefaultContent: boolean;
    destinationUrl: string;
  }[],
): string {
  return JSON.stringify([
    name,
    priority,
    startsAt,
    endsAt,
    variants.map(({ locale, useDefaultContent, destinationUrl }) => [
      locale,
      useDefaultContent,
      destinationUrl,
    ]),
  ]);
}
