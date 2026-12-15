import { getService, SERVICE_IDS, type ServiceId } from './index.js';
export type WorkContext = { circleId?: string; workId?: string; source?: ServiceId };
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
export function readWorkContext(service: ServiceId, url: URL): WorkContext {
  for (const key of ['circle', 'work', 'from']) if (url.searchParams.getAll(key).length > 1) throw new Error('作業対象を選び直してください。');
  const circleId = url.searchParams.get('circle') ?? undefined;
  const workId = url.searchParams.get('work') ?? undefined;
  const source = url.searchParams.get('from') ?? undefined;
  if ((circleId !== undefined && !idPattern.test(circleId)) || (workId !== undefined && !idPattern.test(workId)) || (source !== undefined && !SERVICE_IDS.includes(source as ServiceId))) throw new Error('作業対象を選び直してください。');
  const route = service === 'account' ? /^\/app\/circles\/([^/]+)(?:\/works\/([^/]+))?(?:\/|$)/.exec(url.pathname) : null;
  const project = service === 'clip' ? /^\/app\/projects\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1] : undefined;
  const comicWork = service === 'comic' ? /^\/app\/works\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1] : undefined;
  const routeCircle = route?.[1]; const routeWork = route?.[2] ?? project ?? comicWork;
  if ((routeCircle && circleId && circleId !== routeCircle) || (routeWork && workId && workId !== routeWork)) throw new Error('作業対象を選び直してください。');
  return { circleId: routeCircle ?? circleId, workId: routeWork ?? workId, source: source as ServiceId | undefined };
}
export function contextSearch(context: WorkContext, source: ServiceId): string {
  const query = new URLSearchParams();
  if (context.circleId) query.set('circle', context.circleId);
  if (context.workId) query.set('work', context.workId);
  query.set('from', source);
  return `?${query}`;
}
export function serviceHref(service: ServiceId, context: WorkContext, source: ServiceId): string {
  const url = new URL(getService(service).href);
  if (service === 'account' && context.circleId) url.pathname += `/circles/${encodeURIComponent(context.circleId)}${context.workId ? `/works/${encodeURIComponent(context.workId)}` : ''}`;
  // Clip's authorization resolves projects directly from circle.works by work.id.
  if (service === 'clip' && context.workId) url.pathname += `/projects/${encodeURIComponent(context.workId)}`;
  // Comic's authorization resolves works directly from circle.works by work.id.
  if (service === 'comic' && context.workId) url.pathname += `/works/${encodeURIComponent(context.workId)}`;
  url.search = contextSearch(context, source);
  return url.href;
}
/** Accept only catalogued management URLs and context query fields; never carry secrets. */
export function safeReturnUrl(value: string): string {
  if (value.length > 2048 || /[\\\x00-\x20\x7f]/u.test(value) || !value.startsWith('https://')) throw new Error('復帰先を確認してください。');
  const url = new URL(value);
  const service = SERVICE_IDS.find(id => new URL(getService(id).href).origin === url.origin);
  if (!service || url.username || url.password || url.hash || !/^\/app(?:\/[A-Za-z0-9_-]+)*\/?$/.test(url.pathname)) throw new Error('復帰先を確認してください。');
  const id = '[A-Za-z0-9_-]+';
  const accountPath = new RegExp(`^/app(?:/account(?:/(?:profile|security|integrations))?|/circles(?:/${id}(?:/(?:members|permissions|settings|integrations|works(?:/${id})?))?)?)?/?$`);
  const allowed = service === 'account' ? accountPath.test(url.pathname) : service === 'clip' ? new RegExp(`^/app(?:/projects/${id})?/?$`).test(url.pathname) : service === 'comic' ? new RegExp(`^/app(?:/works/${id})?/?$`).test(url.pathname) : /^\/app\/?$/.test(url.pathname);
  if (!allowed) throw new Error('復帰先を確認してください。');
  for (const key of url.searchParams.keys()) if (!['circle', 'work', 'from'].includes(key)) throw new Error('復帰先を確認してください。');
  readWorkContext(service, url);
  return url.href;
}
export function settingsHref(path: '/app/account' | '/app/account/profile' | '/app/account/security' | '/app/account/integrations' | '/app', context: WorkContext, source: ServiceId, returnTo: string): string {
  const url = new URL(path === '/app' ? serviceHref('account', context, source) : path, getService('account').href);
  url.search = contextSearch(context, source);
  url.searchParams.set('returnTo', safeReturnUrl(returnTo));
  return url.href;
}
export function resolveContextWork<T extends { id: string; circle: { id: string } }>(works: readonly T[], context: WorkContext): T | null {
  if (context.workId !== undefined) return works.find(work => work.id === context.workId && (context.circleId === undefined || work.circle.id === context.circleId)) ?? null;
  return works.find(work => context.circleId === undefined || work.circle.id === context.circleId) ?? null;
}
