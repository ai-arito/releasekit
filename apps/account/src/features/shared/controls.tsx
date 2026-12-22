import type { ReactNode } from "react";

export function DetailRow({ label, className, children }: {
  label: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return <div><dt>{label}</dt><dd className={className}>{children}</dd></div>;
}
