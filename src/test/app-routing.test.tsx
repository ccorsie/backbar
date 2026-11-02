import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { routeTree } from "@/routeTree.gen";
import { Route as IndexRoute } from "@/routes/index";

const getUser = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getUser: () => getUser() } } }));

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("matches /home", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    expect(router.matchRoutes("/home").at(-1)?.routeId).toBe("/_authenticated/home");
  });
});

describe("/ redirect", () => {
  beforeEach(() => getUser.mockReset());
  const target = async (): Promise<string | undefined> => {
    try { await (IndexRoute.options.beforeLoad as () => Promise<void>)(); } catch (e) { return (e as { options?: { to?: string } }).options?.to; }
    return undefined;
  };

  it("sends a signed-in user to /home", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    expect(await target()).toBe("/home");
  });

  it("sends a signed-out user to /auth", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect(await target()).toBe("/auth");
  });
});
