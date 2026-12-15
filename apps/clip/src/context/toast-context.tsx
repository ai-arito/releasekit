import { ToastProvider as SharedToastProvider } from "@service-arito/ui";
import { useEffect, type ReactNode } from "react";
export { useToast } from "@service-arito/ui";

export function ToastProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    const control = (target: EventTarget | null): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null => (
      target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
        ? target
        : null
    );
    const sync = (event: Event) => {
      const target = control(event.target);
      if (!target) return;
      if (!target.validity.valid) target.setAttribute("aria-invalid", "true");
      else target.removeAttribute("aria-invalid");
    };
    const clearWhenCorrected = (event: Event) => {
      const target = control(event.target);
      if (target?.getAttribute("aria-invalid") === "true" && target.validity.valid) {
        target.removeAttribute("aria-invalid");
      }
    };
    document.addEventListener("blur", sync, true);
    document.addEventListener("invalid", sync, true);
    document.addEventListener("input", clearWhenCorrected);
    return () => {
      document.removeEventListener("blur", sync, true);
      document.removeEventListener("invalid", sync, true);
      document.removeEventListener("input", clearWhenCorrected);
    };
  }, []);
  return <SharedToastProvider>{children}</SharedToastProvider>;
}
