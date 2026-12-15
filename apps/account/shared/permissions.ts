const CLIP_DOMAIN_PERMISSIONS = [
  "clip.view",
  "clip.manage",
  "clip.raw.view",
  "clip.connector.manage",
  "clip.delivery.manage",
  "clip.project.settings.manage",
  "clip.circle.settings.manage",
] as const;

export const PERMISSION_GROUPS = {
  circle: ["circle.view", "circle.manage", "circle.delete"] as const,
  member: ["member.view", "member.invite", "member.manage", "permission.manage"] as const,
  work: ["work.view", "work.create", "work.update", "work.delete"] as const,
  link: ["link.view", "link.create", "link.update", "link.delete"] as const,
  banner: ["banner.view", "banner.create", "banner.update", "banner.delete"] as const,
  logset: ["logset.view", "logset.create", "logset.update", "logset.delete"] as const,
  clip: CLIP_DOMAIN_PERMISSIONS,
  comic: ["comic.view", "comic.edit", "comic.generate", "comic.publish", "comic.sales.manage"] as const,
  integration: ["integration.manage"] as const,
};

export type PermissionSectionId = keyof typeof PERMISSION_GROUPS;
export const PERMISSIONS = Object.values(PERMISSION_GROUPS).flat();
export type Permission = (typeof PERMISSIONS)[number];
export const CLIP_PERMISSIONS = PERMISSION_GROUPS.clip;
export const ACTIVE_CLIP_PERMISSIONS = ["clip.view", "clip.manage"] as const satisfies readonly Permission[];
export const LEGACY_CLIP_PERMISSIONS = [
  "clip.raw.view",
  "clip.connector.manage",
  "clip.delivery.manage",
  "clip.project.settings.manage",
  "clip.circle.settings.manage",
] as const satisfies readonly Permission[];
export const COMIC_PERMISSIONS = PERMISSION_GROUPS.comic;
export const HIDDEN_PERMISSION_SECTIONS = ["comic"] as const satisfies readonly PermissionSectionId[];
export const CLIP_SERVICE_PERMISSIONS = [...CLIP_PERMISSIONS] as const;
export const SERVICE_PERMISSIONS = {
  li1: PERMISSION_GROUPS.link,
  banner: PERMISSION_GROUPS.banner,
  logset: PERMISSION_GROUPS.logset,
  clip: CLIP_SERVICE_PERMISSIONS,
} as const;

export const DEFAULT_MEMBER_PERMISSIONS = ["circle.view", "member.view", "work.view"] as const satisfies readonly Permission[];
export const ADMIN_DEFAULT_PERMISSIONS = PERMISSIONS.filter((permission) => permission !== "circle.delete");
export type IntegrationPermission = Exclude<Permission, (typeof COMIC_PERMISSIONS)[number]>;
export function isIntegrationPermission(permission: Permission): permission is IntegrationPermission {
  return !PERMISSION_GROUPS.comic.some((comicPermission) => comicPermission === permission);
}
export const CIRCLE_INTEGRATION_PERMISSIONS = PERMISSIONS.filter(isIntegrationPermission);

const hiddenPermissionSet: ReadonlySet<Permission> = new Set<Permission>([
  ...LEGACY_CLIP_PERMISSIONS,
  ...COMIC_PERMISSIONS,
]);
export function isVisiblePermission(permission: Permission): boolean {
  return !hiddenPermissionSet.has(permission);
}

export type SharedPermissionGroupPreset = {
  key: string;
  label: string;
  permissions: readonly Permission[];
};

export const PERMISSION_GROUP_PRESETS: readonly SharedPermissionGroupPreset[] = [
  {
    key: "announcement",
    label: "告知担当（バナー・更新履歴）",
    permissions: [
      "work.view",
      "banner.view", "banner.create", "banner.update", "banner.delete",
      "logset.view", "logset.create", "logset.update", "logset.delete",
    ],
  },
  {
    key: "banner",
    label: "バナー担当",
    permissions: ["work.view", "banner.view", "banner.create", "banner.update", "banner.delete"],
  },
  {
    key: "link",
    label: "リンク担当",
    permissions: ["link.view", "link.create", "link.update", "link.delete"],
  },
  {
    key: "work",
    label: "作品担当",
    permissions: ["work.view", "work.create", "work.update"],
  },
  {
    key: "tester",
    label: "テスター（エラー閲覧）",
    permissions: ["work.view", "clip.view"],
  },
  {
    key: "clip.manager",
    label: "クリップ管理者",
    permissions: ["work.view", "clip.view", "clip.manage"],
  },
];

export const PERMISSION_IMPLICATIONS = {
  "circle.view": [],
  "circle.manage": ["circle.view"],
  "circle.delete": ["circle.view", "circle.manage"],
  "member.view": [],
  "member.invite": ["member.view"],
  "member.manage": ["member.view"],
  "permission.manage": ["member.view"],
  "work.view": [],
  "work.create": ["work.view"],
  "work.update": ["work.view"],
  "work.delete": ["work.view"],
  "link.view": [],
  "link.create": ["link.view"],
  "link.update": ["link.view"],
  "link.delete": ["link.view"],
  "banner.view": [],
  "banner.create": ["banner.view", "work.view"],
  "banner.update": ["banner.view", "work.view"],
  "banner.delete": ["banner.view", "work.view"],
  "logset.view": [],
  "logset.create": ["logset.view", "work.view"],
  "logset.update": ["logset.view", "work.view"],
  "logset.delete": ["logset.view", "work.view"],
  "clip.view": ["work.view"],
  "clip.manage": ["work.view", "clip.view"],
  "clip.project.settings.manage": ["work.view", "clip.view"],
  "clip.circle.settings.manage": ["work.view", "clip.view"],
  "clip.raw.view": ["work.view"],
  "clip.connector.manage": ["work.view"],
  "clip.delivery.manage": ["work.view"],
  "comic.view": ["work.view"],
  "comic.edit": ["work.view", "comic.view"],
  "comic.generate": ["work.view", "comic.view"],
  "comic.publish": ["work.view", "comic.view"],
  "comic.sales.manage": ["work.view", "comic.view"],
  "integration.manage": ["circle.view"],
} satisfies Record<Permission, readonly Permission[]>;

const permissionSet: ReadonlySet<string> = new Set(PERMISSIONS);
export function isPermission(value: string): value is Permission {
  return permissionSet.has(value);
}
