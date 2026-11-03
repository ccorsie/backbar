import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";

import { isTestProjectUrl } from "./rbac-fixtures";

// Opt-in read-only RLS checks against the back-bar-test project, as its admin. Supply a caller token externally; never persist it.
const url = process.env['BACK_BAR_TEST_URL'];
const key = process.env['BACK_BAR_TEST_PUBLISHABLE_KEY'];
const token = process.env['BACK_BAR_TEST_ACCESS_TOKEN'];
const userId = process.env['BACK_BAR_TEST_USER_ID'];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run these checks against anything but the back-bar-test project.");
describe.skipIf(!url || !key || !token || !userId)("live function grants and admin RLS", () => {
  const client = (authenticated: boolean) => {
    if (!url || !key || !token) throw new Error("Integration environment missing");
    return createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, storageKey: `phase1a-test-${crypto.randomUUID()}` },
      global: { headers: authenticated ? { Authorization: `Bearer ${token}` } : {} },
    });
  };
  it("preserves anonymous admin setup detection", async () => {
    const { data, error } = await client(false).rpc("admin_exists");
    expect(error).toBeNull();
    expect(data).toBe(true);
  });
  it.each(["has_role", "my_venue_id", "handle_new_user"])("denies anonymous execution of %s", async (name) => {
    const params = name === "has_role" ? { _user_id: userId, _role: "admin" } : {};
    const { error } = await client(false).rpc(name, params);
    expect(error).not.toBeNull();
  });
  it("preserves authenticated role checks and venue helper", async () => {
    const role = await client(true).rpc("has_role", { _user_id: userId, _role: "admin" });
    expect(role.error).toBeNull();
    expect(role.data).toBe(true);
    const venue = await client(true).rpc("my_venue_id");
    expect(venue.error).toBeNull();
  });
  it.each(["bar_state", "user_roles", "venues", "venue_members", "venue_requests"])("preserves admin RLS reads on %s", async (table) => {
    const { data, error } = await client(true).from(table).select("*").limit(1);
    expect(error).toBeNull();
    expect(Array.isArray(data)).toBe(true);
  });
  it("preserves admin image-storage policy checks", async () => {
    const { error } = await client(true).storage.from("cocktail-images").list("cocktails", { limit: 1 });
    expect(error).toBeNull();
  });
});