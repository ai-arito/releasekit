import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { isSensitiveAuthPath } from "../../shared/tracking";
import { isOutsideAppPath, parseAuthReturnPath } from "../../shared/auth-return-path";

export function authReturnPath(value: string | null): string {
  if (value === null) return "/app";
  const path = parseAuthReturnPath(value);
  if (path === null) throw new Error("戻り先のアドレスが正しくありません。");
  return path;
}

export function useContinueTo(): (path: string) => void {
  const navigate = useNavigate();
  return useCallback((path: string) => {
    if (isOutsideAppPath(path)) window.location.assign(path);
    else if (isSensitiveAuthPath(location.pathname) && !isSensitiveAuthPath(new URL(path, location.origin).pathname)) {
      window.location.replace(path);
    } else navigate(path, { replace: true });
  }, [navigate]);
}
