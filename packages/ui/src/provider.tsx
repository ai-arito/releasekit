import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import jaJP from '@astryxdesign/core/locales/ja-JP.generated.js';
import { Card } from '@astryxdesign/core/Card';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Theme, type ThemeMode } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

function readTheme(): ThemeMode {
  // Astryx removes data-theme in system mode. Keep the existing HTML/cookie
  // setting as the source of truth, including changes made by account menus.
  return (document.documentElement.dataset.theme ?? "system") as ThemeMode;
}

/**
 * Every button carries its own `role="status"` live region for the loading
 * announcement. At 30-51 per page those drown out the toast region, so demote
 * them to off: the spinner still shows progress and toasts keep announcing.
 * The pass lives here because Astryx draws some of those buttons (menu rows,
 * popover close) itself, outside the shared Button wrapper.
 */
function useQuietButtonLiveRegions() {
  useEffect(() => {
    const quiet = () => {
      for (const region of document.querySelectorAll<HTMLElement>('button [role="status"][aria-live="polite"], a [role="status"][aria-live="polite"]')) {
        region.setAttribute("aria-live", "off");
      }
    };
    quiet();
    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        quiet();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
}

/** Apply neutral to the app and its portals without changing theme persistence. */
export function UIProvider({ children }: { children: ReactNode }) {
  const mode = useSyncExternalStore(subscribe, readTheme, () => "dark" as const);
  useQuietButtonLiveRegions();
  return <InternationalizationProvider locale="ja-JP" messages={{ "ja-JP": jaJP }}><Theme theme={neutralTheme} mode={mode}><Card variant="muted" padding={0} style={{ minHeight: "100dvh" }}><Text as="div">{children}</Text></Card></Theme></InternationalizationProvider>;
}
