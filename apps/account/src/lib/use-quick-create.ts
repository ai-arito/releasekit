import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export function useQuickCreate(enabled: boolean, open: () => void) {
  const location = useLocation();
  const navigate = useNavigate();
  const consumedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || location.state?.create !== true || consumedKey.current === location.key) return;
    consumedKey.current = location.key;
    navigate(location, { replace: true, state: null });
    open();
  }, [enabled, location, navigate, open]);
}
