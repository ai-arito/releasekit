import { servicePath, type LandingService } from "../lib/landing-routes";
import type { ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { WorkTabs as SharedWorkTabs } from '@service-arito/ui';
import { contextSearch } from '@service-arito/brand';
import { EXPLICIT_OVERVIEW_PATH } from '../../shared/account-types';

type SharedProps = ComponentProps<typeof SharedWorkTabs>;
type Props = Omit<SharedProps, 'source' | 'renderLink' | 'current' | 'context' | 'onPrefetch'>
  & { onPrefetch?: (path: string) => void }
  & Partial<Pick<SharedProps, 'current' | 'context'>>;

export function WorkTabs({ current = 'account', context = {}, onPrefetch, ...props }: Props) {
  const overview = context.circleId
    ? `/app/circles/${context.circleId}${context.workId ? `/works/${context.workId}` : ''}`
    : EXPLICIT_OVERVIEW_PATH;
  const search = contextSearch(context, 'account');
  const route = (id: 'overview' | LandingService) => id === 'overview'
    ? overview
    : servicePath(id, context.workId || undefined) + search;
  return (
    <SharedWorkTabs
      {...props}
      current={current}
      onPrefetch={tab => onPrefetch?.(route(tab.id))}
      context={context}
      source="account"
      renderLink={(tab, { href, ...link }) => <Link {...link} to={route(tab.id)} />}
    />
  );
}
