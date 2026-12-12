import { QueryClientContext, QueryObserver } from "@tanstack/react-query";
import { useContext, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { modelPolicyOwnerFor } from "@/features/model-policy/model-policy";

const subscribeToNoPolicy = () => () => {};
const readNoPolicy = () => null;

/** Observes the Profile policy where a plain catalog is mounted, including standalone surfaces. */
export function useObservedModelPolicy(enabled = true) {
  const queryClient = useContext(QueryClientContext);
  const owner = queryClient && enabled ? modelPolicyOwnerFor(queryClient) : null;
  const snapshot = useSyncExternalStore(
    owner?.subscribe ?? subscribeToNoPolicy,
    owner?.getSnapshot ?? readNoPolicy,
    owner?.getSnapshot ?? readNoPolicy,
  );
  // Observe the same query as useModelPolicy, including invalidations from other windows.
  // The owner publishes the canonical value through its snapshot subscription above.
  useEffect(() => {
    if (!queryClient || !owner) return;
    const observer = new QueryObserver(queryClient, {
      queryKey: ["settings", "modelPolicy"],
      queryFn: owner.readCanonical,
      retry: false,
      staleTime: 0,
      refetchOnMount: "always",
    });
    return observer.subscribe(() => {});
  }, [queryClient, owner]);
  useLayoutEffect(() => {
    if (snapshot?.renderToken != null) owner?.markRendered(snapshot.renderToken);
  }, [owner, snapshot?.renderToken]);

  return snapshot?.value;
}
