import { createContext, useContext } from "react";
import type { AccountNavigation } from "../lib/account-navigation";
import type { CircleDetail, Work } from "../lib/types";

export const AccountNavigationContext = createContext<AccountNavigation | null>(null);
export const PaletteContext = createContext<(() => void) | null>(null);
export function useOpenPalette() {
  const open = useContext(PaletteContext);
  if (!open) throw new Error("PaletteContext is required");
  return open;
}

export function useAccountNavigation(): AccountNavigation {
  const navigation = useContext(AccountNavigationContext);
  if (!navigation) throw new Error("AccountNavigationContext is required");
  return navigation;
}

export type CircleNavigation = { known: CircleDetail | null; work: Work | null };
export const CircleNavigationContext = createContext<CircleNavigation | null>(null);

export function useCircleNavigation(): CircleNavigation {
  const navigation = useContext(CircleNavigationContext);
  if (!navigation) throw new Error("CircleNavigationContext is required");
  return navigation;
}
