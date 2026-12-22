import { useLocation, useSearchParams } from "react-router-dom";

export function useListSearch() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const searchKey: string = location.state?.searchKey ?? location.key;

  function commit(next: URLSearchParams, typing = false) {
    setParams(next, typing
      ? { replace: true, state: { searchKey }, preventScrollReset: true }
      : { preventScrollReset: true });
  }

  return { params, searchKey, commit };
}
