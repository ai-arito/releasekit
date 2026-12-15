import { MagnifyingGlass } from '@phosphor-icons/react';
import { AccountMenuSkeleton, AppShellSkeleton, IconButtonSkeleton, SidebarFooter } from '@service-arito/ui';
import { LISTED_SERVICES } from '@service-arito/brand';
import { WorkTabs } from './service-navigation';

export function AppShellLoading() {
  return <AppShellSkeleton service="logset" brandHref="/app" navigationLabel="更新履歴ナビゲーション" label="読み込んでいます" contentWidth="narrow"
    bodyVariant="list" rows={5}
    mobileEnd={<><IconButtonSkeleton icon={<MagnifyingGlass size={20} />} /><AccountMenuSkeleton variant="header" /></>}
    tabs={<WorkTabs variant="sidebar" services={LISTED_SERVICES} context={{}} />}
    mobileTabs={<WorkTabs variant="mobile" services={LISTED_SERVICES} context={{}} />}
    footer={<SidebarFooter accountMenu={<AccountMenuSkeleton />} />} />;
}
