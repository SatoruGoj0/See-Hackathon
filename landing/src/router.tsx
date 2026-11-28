import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { ApiError } from "./lib/api";

// Session expired or revoked while the app is open: go to sign-in instead of showing broken screens.
function onApiError(error: unknown) {
  if (typeof window === "undefined" || !(error instanceof ApiError) || error.status !== 401) return;
  if (!window.location.pathname.startsWith("/auth")) window.location.assign("/auth");
}

export const getRouter = () => {
  // A new client for every page request, so one visitor's data never shows up for another.
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError: onApiError }),
    mutationCache: new MutationCache({ onError: onApiError }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // Retry only network and server errors. A 4xx answer won't change on a retry.
        retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // React Query decides when data is stale; caching settings live on the QueryClient above.
    defaultPreloadStaleTime: 0,
  });

  return router;
};
