import {
  PERMISSION_GROUPS,
  PERMISSION_GROUP_PRESETS,
  PERMISSION_IMPLICATIONS,
  isPermission,
  isIntegrationPermission,
  isVisiblePermission,
  type Permission,
  type PermissionSectionId,
  type IntegrationPermission,
} from "../../shared/permissions";

export type PermissionOption = readonly [key: Permission, label: string];
export type PermissionSection = { id: PermissionSectionId; title: string; items: readonly PermissionOption[] };

const sectionTitles = {
  "circle": "サークル",
  "member": "メンバー",
  "work": "作品",
  "link": "リンク",
  "banner": "バナー",
  "logset": "更新履歴",
  "clip": "クリップ",
  "comic": "漫画",
  "integration": "外部連携"
} satisfies Record<PermissionSectionId, string>;
const permissionLabels = {
  "clip.view": "エラー・プラグインの閲覧",
  "clip.manage": "エラー・プラグインの管理",
  "clip.project.settings.manage": "作品ごとのクリップ設定",
  "clip.circle.settings.manage": "サークル共通のクリップ設定",
  "clip.raw.view": "エラー詳細の閲覧",
  "clip.connector.manage": "受け取り設定の管理",
  "clip.delivery.manage": "通知の管理",
  "comic.view": "閲覧",
  "comic.edit": "編集",
  "comic.generate": "生成",
  "comic.publish": "公開",
  "comic.sales.manage": "販売設定",
  "circle.view": "閲覧",
  "circle.manage": "設定の変更",
  "circle.delete": "削除",
  "member.view": "メンバーの閲覧",
  "member.invite": "招待",
  "member.manage": "役割の変更・削除",
  "permission.manage": "権限グループの管理",
  "work.view": "作品の閲覧",
  "work.create": "作品の作成",
  "work.update": "作品の編集",
  "work.delete": "作品の削除",
  "link.view": "リンクの閲覧",
  "link.create": "リンクの作成",
  "link.update": "リンク先の編集",
  "link.delete": "リンクの削除",
  "banner.view": "バナーの閲覧",
  "banner.create": "バナーの作成",
  "banner.update": "バナーの編集",
  "banner.delete": "バナーの削除",
  "logset.view": "更新履歴の閲覧",
  "logset.create": "更新履歴の作成",
  "logset.update": "更新履歴の編集",
  "logset.delete": "更新履歴の削除",
  "integration.manage": "API 連携の管理"
} satisfies Record<Permission, string>;
const integrationLabels = {
  ...permissionLabels,
  "circle.view": "サークル情報の閲覧",
  "circle.manage": "サークル設定の変更",
  "circle.delete": "サークルの削除",
  "link.update": "リンク先・メモの編集",
} satisfies Record<IntegrationPermission, string>;

const uiPermissionOrder = Object.keys(permissionLabels).filter(isPermission);

export const permissionSections: readonly PermissionSection[] = Object.entries(PERMISSION_GROUPS).flatMap(([id, permissions]) => {
  const items = uiPermissionOrder
    .filter((permission) => permissions.some((key) => key === permission) && isVisiblePermission(permission))
    .map((permission) => [permission, permissionLabels[permission]] as const);
  return items.length ? [{ id: id as PermissionSectionId, title: sectionTitles[id as PermissionSectionId], items }] : [];
});
export const integrationPermissionSections: readonly PermissionSection[] = Object.entries(PERMISSION_GROUPS).flatMap(([id, permissions]) => {
  const items = uiPermissionOrder
    .filter((permission) => permissions.some((key) => key === permission) && isIntegrationPermission(permission) && isVisiblePermission(permission))
    .map((permission) => [permission, integrationLabels[permission]] as const);
  return items.length ? [{ id: id as PermissionSectionId, title: sectionTitles[id as PermissionSectionId], items }] : [];
});
export const permissionKeys = permissionSections.flatMap((section) => section.items.map(([key]) => key));

const permissionDescriptions = {
  "circle.view": "サークルの基本情報を表示できます。",
  "circle.manage": "名前やアイコンなどの設定を変更できます。",
  "circle.delete": "サークルと関連データを削除できます。",
  "member.view": "参加メンバーと割り当てを確認できます。",
  "member.invite": "新しいメンバーを招待できます。",
  "member.manage": "メンバーの役割変更や削除ができます。",
  "permission.manage": "権限グループの作成と変更ができます。",
  "work.view": "サークル内の作品を表示できます。",
  "work.create": "新しい作品を作成できます。",
  "work.update": "作品の名前や設定を変更できます。",
  "work.delete": "作品と関連データを削除できます。",
  "link.view": "リンクとリンク先を表示できます。",
  "link.create": "新しいリンクを作成できます。",
  "link.update": "リンクのリンク先を変更できます。",
  "link.delete": "リンクを削除できます。",
  "banner.view": "作品のバナーを表示できます。",
  "banner.create": "新しいバナーを作成できます。",
  "banner.update": "バナーの内容や設定を変更できます。",
  "banner.delete": "バナーを削除できます。",
  "logset.view": "作品の更新履歴を表示できます。",
  "logset.create": "新しい更新履歴を作成できます。",
  "logset.update": "更新履歴の内容を変更できます。",
  "logset.delete": "更新履歴を削除できます。",
  "clip.view": "収集したエラーの一覧・詳細と、導入プラグインを確認できます。",
  "clip.manage": "エラーの対応状況の変更やプラグイン設定を管理できます。",
  "clip.project.settings.manage": "作品ごとのクリップ設定を変更できます。",
  "clip.circle.settings.manage": "サークル内の作品に共通するクリップ設定を変更できます。",
  "clip.raw.view": "受け取った連絡の原文を表示できます。",
  "clip.connector.manage": "原文の受け取り元を設定できます。",
  "clip.delivery.manage": "案件情報の送信先と送信を管理できます。",
  "comic.view": "漫画の作品とページを表示できます。",
  "comic.edit": "漫画の内容やページ構成を編集できます。",
  "comic.generate": "漫画の生成を実行できます。",
  "comic.publish": "漫画を公開できます。",
  "comic.sales.manage": "漫画の販売設定を変更できます。",
  "integration.manage": "サークルの API 連携を管理できます。",
} satisfies Record<Permission, string>;

function knownPermission(permission: string): Permission {
  if (!isPermission(permission)) throw new Error(`不明な権限です: ${permission}`);
  return permission;
}

export function permissionDescription(permission: string): string {
  return permissionDescriptions[knownPermission(permission)];
}

export function requiredPermissionsFor(permission: string): readonly string[] {
  return PERMISSION_IMPLICATIONS[knownPermission(permission)];
}

export function expandPermissionSelection(selected: readonly string[]): Permission[] {
  const permissions = selected.map(knownPermission);
  const expanded = new Set(permissions);
  for (const permission of permissions) {
    for (const required of PERMISSION_IMPLICATIONS[permission]) expanded.add(required);
  }
  return uiPermissionOrder.filter((permission) => expanded.has(permission));
}

export function permissionLabel(permission: string): string {
  return permissionLabels[knownPermission(permission)];
}

export function integrationPermissionLabel(permission: string): string {
  const known = knownPermission(permission);
  if (!isIntegrationPermission(known)) throw new Error(`外部連携に指定できない権限です: ${permission}`);
  return integrationLabels[known];
}

export type PermissionGroupPreset = { key: string; label: string; permissions: readonly string[] };

export const permissionGroupPresets: readonly PermissionGroupPreset[] = PERMISSION_GROUP_PRESETS;
