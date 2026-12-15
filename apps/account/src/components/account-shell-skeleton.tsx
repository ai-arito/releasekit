import { MagnifyingGlass } from "@phosphor-icons/react";
import { AccountMenuSkeleton, AppShellSkeleton, IconButtonSkeleton } from "@service-arito/ui";
import { WorkTabs } from "./service-navigation";

export function AccountShellSkeleton({ label }: { label: string }) {
  return <AppShellSkeleton service="account" title={null} label={label} contentWidth="narrow"
    tabs={<WorkTabs variant="sidebar" />} mobileTabs={<WorkTabs variant="mobile" />}
    mobileEnd={<><IconButtonSkeleton icon={<MagnifyingGlass size={20} />} /><AccountMenuSkeleton variant="header" /></>} />;
}
