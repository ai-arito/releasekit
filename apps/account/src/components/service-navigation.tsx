import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { WorkTabs as SharedWorkTabs, type UnavailableServiceHandler, type UnavailableServices } from '@service-arito/ui';
import { contextSearch, serviceHref, type ServiceId, type WorkContext } from '@service-arito/brand';

type Props = {
  current?: ServiceId;
  context?: WorkContext;
  unavailable?: UnavailableServices;
  onUnavailableSelect?: UnavailableServiceHandler;
  subNavigation?: ReactNode;
  hasActiveChild?: boolean;
};

export function WorkTabs({ current = 'account', context = {}, variant, unavailable, onUnavailableSelect, subNavigation, hasActiveChild }: Props & { variant: 'bar' | 'mobile' | 'header' | 'menu' | 'sidebar' }) {
  const overview = new URL(serviceHref('account', context, 'account'));
  const linksTo = `/app/links${contextSearch(context, 'account')}`;
  const bannersTo = `/app/banners${contextSearch(context, 'account')}`;
  const changelogsTo = `/app/changelogs${contextSearch(context, 'account')}`;
  const clipTo = context.workId
    ? `/app/clip/projects/${context.workId}/issues${contextSearch(context, 'account')}`
    : `/app/clip${contextSearch(context, 'account')}`;
  return <SharedWorkTabs current={current} source="account" context={context} variant={variant} unavailable={unavailable} onUnavailableSelect={onUnavailableSelect}
    subNavigation={subNavigation} hasActiveChild={hasActiveChild}
    renderLink={(tab, { href, ...props }) => tab.id === 'overview'
      ? <Link {...props} to={overview.pathname + overview.search} />
      : tab.id === 'li1'
        ? <Link {...props} to={linksTo} />
        : tab.id === 'banner'
          ? <Link {...props} to={bannersTo} />
          : tab.id === 'logset'
            ? <Link {...props} to={changelogsTo} />
            : tab.id === 'clip'
              ? <Link {...props} to={clipTo} />
              : <a {...props} href={href} />} />;
}
