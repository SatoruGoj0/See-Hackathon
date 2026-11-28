import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it.each([
    ["/auth", "/auth"],
    ["/verify-email", "/verify-email"],
    ["/reset-password", "/reset-password"],
    ["/app/settings", "/_authenticated/app/settings"],
    ["/app/profile", "/_authenticated/app/profile"],
    ["/app/spaces/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", "/_authenticated/app/spaces/$spaceId"],
  ])("opens the right page for %s", (path, routeId) => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    expect(router.matchRoutes(path).at(-1)?.routeId).toBe(routeId);
  });
});
