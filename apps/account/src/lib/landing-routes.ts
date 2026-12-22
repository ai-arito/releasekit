export const LANDING_SERVICES = ["li1", "banner", "logset", "clip"] as const;
export type LandingService = (typeof LANDING_SERVICES)[number];

export type AppToolPath = "/app/links" | "/app/banners" | "/app/changelogs" | "/app/clip";

export type InternalDocPath =
  | "/docs/links/embed-guide"
  | "/docs/links/embed-guide#response"
  | "/docs/changelogs/guide"
  | "/docs/changelogs/guide#developer"
  | "/docs/integrations"
  | "/docs/integrations/banner-public-json"
  | "/docs/integrations/codex-mcp"
  | "/docs/integrations/li1-mcp";

export const SERVICE_APP_PATHS: { readonly [S in LandingService]: AppToolPath } = {
  li1: "/app/links",
  banner: "/app/banners",
  logset: "/app/changelogs",
  clip: "/app/clip",
};

export function servicePath(service: LandingService, workId?: string | null) {
  const path = SERVICE_APP_PATHS[service];
  return service === "clip" && workId != null ? `${path}/projects/${workId}/issues` : path;
}

export function serviceRegisterPath(service: LandingService): string {
  return `/register?next=${encodeURIComponent(SERVICE_APP_PATHS[service])}`;
}

export function serviceLoginPath(service: LandingService): string {
  return `/login?next=${encodeURIComponent(SERVICE_APP_PATHS[service])}`;
}

export function serviceFromPathname(pathname: string): LandingService | null {
  for (const id of LANDING_SERVICES) {
    if (pathname === `/${id}`) return id;
  }
  return null;
}
