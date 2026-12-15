import { Notice as SharedNotice } from "@service-arito/ui";
import type { ReactNode } from "react";
export function Notice({ children, tone = "danger" }: { children: ReactNode; tone?: "danger" | "info" | "success" }) {
  return <SharedNotice tone={tone} announce>{children}</SharedNotice>;
}
