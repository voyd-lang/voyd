import { useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

const subscribe = () => () => {};

// A static host serves one prerendered HTML file for every query string.
// Reuse that snapshot during hydration, then follow the router's live params.
export function usePageQuery() {
  const [params, setParams] = useSearchParams();
  const current = useSyncExternalStore(
    subscribe,
    () => params,
    () => null,
  );
  return [current, setParams] as const;
}
