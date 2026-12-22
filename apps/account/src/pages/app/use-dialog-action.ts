import { useState } from "react";
import { errorMessage } from "../../lib/api";

export function useDialogAction() {
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  async function runDialog(action: () => Promise<void>, formatError = errorMessage) {
    setBusy(true);
    setDialogError(null);
    try {
      await action();
    } catch (caught) {
      setDialogError(formatError(caught));
    } finally {
      setBusy(false);
    }
  }

  return { busy, setBusy, dialogError, setDialogError, runDialog };
}
