import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { WorkTabs as SharedWorkTabs } from '@service-arito/ui';
import { LISTED_SERVICES, contextSearch, settingsHref, type WorkContext } from '@service-arito/brand';
import { useToast } from '../context/toast-context';

type AllowedServices = readonly { id: string }[];

function unavailableServices(services: AllowedServices) {
  return Object.fromEntries(LISTED_SERVICES.filter(service => !services.some(allowed => allowed.id === service.id)).map(service => [service.id, 'このサービスを開く権限がありません。']));
}

export function WorkTabs({ services, context, variant, inboxCount, subNavigation, hasActiveChild }: {
  services: AllowedServices;
  context: WorkContext;
  variant: 'bar' | 'mobile' | 'header' | 'menu' | 'sidebar';
  inboxCount?: number | null;
  subNavigation?: ReactNode;
  hasActiveChild?: boolean;
}) {
  const { showToast } = useToast();
  const path = `/app${contextSearch(context, 'logset')}`;
  const returnTo = `https://logset.releasekit.example.com${path}`;
  return <SharedWorkTabs current="logset" source="logset" context={context} variant={variant} inboxCount={inboxCount}
    subNavigation={subNavigation} hasActiveChild={hasActiveChild}
    unavailable={unavailableServices(services)} onUnavailableSelect={(_service, reason) => showToast(reason)}
    renderLink={(tab, { href, ...props }) => tab.id === 'overview'
      ? <a {...props} href={settingsHref('/app', context, 'logset', returnTo)} />
      : tab.id === 'logset' ? <Link {...props} to={path} /> : <a {...props} href={href} />} />;
}
