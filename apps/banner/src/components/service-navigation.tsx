import type { ReactNode } from 'react';
import { LISTED_SERVICES, settingsHref, contextSearch, type WorkContext } from '@service-arito/brand';
import { WorkTabs as SharedWorkTabs } from '@service-arito/ui';
import { Link } from 'react-router-dom';
import type { ServiceCatalogItem } from '../../shared/services';
import { useToast } from '../context/toast-context';

function unavailableServices(services: Readonly<ServiceCatalogItem[]>) {
  return Object.fromEntries(LISTED_SERVICES.filter(service => !services.some(allowed => allowed.id === service.id)).map(service => [service.id, 'このサービスを利用する権限がありません']));
}

export function WorkTabs({ services, context, variant, inboxCount, subNavigation, hasActiveChild }: {
  services: Readonly<ServiceCatalogItem[]>;
  context: WorkContext;
  variant: 'bar' | 'mobile' | 'header' | 'menu' | 'sidebar';
  inboxCount?: number | null;
  subNavigation?: ReactNode;
  hasActiveChild?: boolean;
}) {
  const { showToast } = useToast();
  const path = `/app${contextSearch(context, 'banner')}`;
  const returnTo = `https://banner.releasekit.example.com${path}`;
  return <SharedWorkTabs current="banner" source="banner" context={context} variant={variant} inboxCount={inboxCount}
    subNavigation={subNavigation} hasActiveChild={hasActiveChild}
    unavailable={unavailableServices(services)} onUnavailableSelect={(_service, reason) => showToast(reason, 'info')}
    renderLink={(tab, { href, ...props }) => tab.id === 'overview'
      ? <a {...props} href={settingsHref('/app', context, 'banner', returnTo)} />
      : tab.id === 'banner' ? <Link {...props} to={path} /> : <a {...props} href={href} />} />;
}
