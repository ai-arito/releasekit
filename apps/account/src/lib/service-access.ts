import type { Permission } from "../../shared/permissions";
import { LISTED_SERVICES, type ServiceCatalogItem, type ServiceId } from "@service-arito/brand";

const servicePermissions: Partial<Record<ServiceId, { view: Permission; abilities: readonly (readonly [permission: Permission, verb: string])[] }>> = {
  li1: { view: "link.view", abilities: [["link.create", "作る"], ["link.update", "編集する"], ["link.delete", "削除する"]] },
  banner: { view: "banner.view", abilities: [["banner.create", "作る"], ["banner.update", "編集する"], ["banner.delete", "削除する"]] },
  logset: { view: "logset.view", abilities: [["logset.create", "作る"], ["logset.update", "編集する"], ["logset.delete", "削除する"]] },
  clip: { view: "clip.view", abilities: [["clip.manage", "編集する"]] },
};

export type ServiceAccess = { service: ServiceCatalogItem; abilities: string[] };

export function accessibleServices(permissions: readonly string[]): ServiceAccess[] {
  return LISTED_SERVICES.flatMap((service) => {
    const required = servicePermissions[service.id];
    if (!required || !permissions.includes(required.view)) return [];
    return [{ service, abilities: ["見る", ...required.abilities.filter(([permission]) => permissions.includes(permission)).map(([, verb]) => verb)] }];
  });
}

export function unavailableServices(circleName: string, permissions: readonly string[]): Partial<Record<ServiceId, string>> {
  const usable = new Set(accessibleServices(permissions).map((access) => access.service.id));
  return Object.fromEntries(LISTED_SERVICES
    .filter((service) => servicePermissions[service.id] && !usable.has(service.id))
    .map((service) => [service.id, `「${circleName}」では${service.name}を使う権限がありません。使うには、サークルの管理者に権限を追加してもらってください。`]));
}
