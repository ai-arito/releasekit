import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppShell, Button, ExtraNavigation, SidebarFooter, SidebarSwitchButton, UIProvider, WorkTabs, type ExtraNavSection } from "@service-arito/ui";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";

function NavigationFixture() {
  const extraNavMode = params.get("extraNav");
  const footerSwitchMode = params.get("footerSwitch");
  const defaultCollapsed = params.get("defaultCollapsed") === "1";
  const [autoCollapseSidebar, setAutoCollapseSidebar] = useState(
    params.get("autoCollapseSidebar") === "1",
  );
  const showAutoCollapseControl = params.get("autoCollapseDemo") === "1";
  const productLabel = params.get("productLabel") || undefined;
  const extraSections: ExtraNavSection[] | undefined = extraNavMode
    ? [
        {
          id: "extra-primary",
          label: "Extra",
          items: [
            { id: "ex-workspace", label: "Workspace", href: "/extra/workspace", icon: "workspace" },
            {
              id: "ex-tasks",
              label: "Tasks",
              href: "/extra/tasks",
              icon: "issue",
              active: extraNavMode === "1" || extraNavMode === "parent",
              children: [
                { id: "ex-tasks-all", label: "All Tasks", href: "/extra/tasks/all", active: false },
                { id: "ex-tasks-recurring", label: "Recurring", href: "/extra/tasks/recurring", active: extraNavMode === "child" },
              ],
            },
            { id: "ex-timer", label: "Timer", href: "https://example.com/timer", icon: "timer" },
            { id: "ex-library", label: "Library", href: "https://example.com/library", icon: "library" },
            { id: "ex-unsafe-http", label: "Unsafe HTTP", href: "http://example.com/insecure", icon: "tool" },
            { id: "ex-unsafe-js", label: "Unsafe Script", href: "javascript:alert(1)", icon: "tool" },
            { id: "ex-unsafe-proto", label: "Unsafe Protocol", href: "//evil.example/x", icon: "grid" },
          ],
        },
        {
          id: "extra-secondary",
          label: "Section Two",
          items: [
            { id: "ex-chart", label: "Analytics", href: "/extra/analytics", icon: "chart" },
            {
              id: "ex-tools",
              label: "Tools",
              href: "/extra/tools",
              icon: "tool",
              children: [{ id: "ex-tools-sub", label: "Sub Tool", href: "/extra/tools/sub" }],
            },
            { id: "ex-grid", label: "Overview", href: "/extra/overview", icon: "grid" },
          ],
        },
        {
          id: "extra-blocked",
          label: "Blocked Only",
          items: [{ id: "ex-unsafe-data", label: "Unsafe Data", href: "data:text/html,xss" }],
        },
      ]
    : undefined;
  const footer = (
    <SidebarFooter
      accountMenu={<button className="me">Account</button>}
      switchAction={
        footerSwitchMode === "account" ? (
          <SidebarSwitchButton
            href="https://releasekit.app/"
            label="ReleaseKit"
            icon="account"
          />
        ) : footerSwitchMode ? (
          <SidebarSwitchButton
            href="https://example.com/workspace"
            label="Workspace へ切替"
            icon="workspace"
          />
        ) : undefined
      }
    />
  );
  return (
    <AppShell
      service="account"
      title="Navigation"
      productLabel={productLabel}
      defaultCollapsed={defaultCollapsed}
      autoCollapseSidebar={autoCollapseSidebar}
      headerEnd={showAutoCollapseControl && (
        <Button data-testid="toggle-auto-collapse" onClick={() => setAutoCollapseSidebar(value => !value)}>切替</Button>
      )}
      extraNav={extraSections && <ExtraNavigation sections={extraSections} />}
      footer={footer}
      tabs={<WorkTabs context={{}} current="account" source="account" variant="sidebar" />}
      mobileTabs={<WorkTabs context={{}} current="account" source="account" variant="mobile" />}
      navigation={null}
    >
      <main>Navigation</main>
    </AppShell>
  );
}

createRoot(document.getElementById("root")!).render(<UIProvider><NavigationFixture /></UIProvider>);
