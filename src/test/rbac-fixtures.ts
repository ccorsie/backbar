import { createHash } from "node:crypto";

import type { Role } from "@/lib/permissions";

// Shared by scripts/seed-rbac-test.ts and the role integration tests. Made-up accounts only; passwords are derived from RBAC_TEST_PASSWORD_SEED, never stored.
// Allowlist, not a denylist: the only project these tests and the seed may touch is back-bar-test.
export const TEST_PROJECT_REF = "xyujoujlldsmnoavutep";
export const isTestProjectUrl = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase() === `${TEST_PROJECT_REF}.supabase.co`;
  } catch {
    return false;
  }
};
// "three" is deactivated: its staff must behave as if they had no venue.
export const venueNames = { one: "Test One", two: "Test Two", three: "Test Three (inactive)" } as const;
export type TestVenue = keyof typeof venueNames;
export type TestAccount = { key: string; email: string; role: Role; venue: TestVenue | null };

const staffRoles: Role[] = ["venue_manager", "supervisor", "bartender", "viewer"];
const prefix: Record<Role, string> = { admin: "admin", venue_manager: "manager", supervisor: "supervisor", bartender: "bartender", viewer: "viewer" };

export const testAccounts: TestAccount[] = [
  { key: "admin", email: "admin@backbar-test.invalid", role: "admin", venue: null },
  ...(["one", "two"] as const).flatMap((venue, n) =>
    staffRoles.map((role): TestAccount => ({ key: `${prefix[role]}${n + 1}`, email: `${prefix[role]}${n + 1}@backbar-test.invalid`, role, venue })),
  ),
  // A Venue Manager with no venue, and two accounts at the inactive venue.
  { key: "manager0", email: "manager0@backbar-test.invalid", role: "venue_manager", venue: null },
  { key: "manager3", email: "manager3@backbar-test.invalid", role: "venue_manager", venue: "three" },
  { key: "bartender3", email: "bartender3@backbar-test.invalid", role: "bartender", venue: "three" },
];
export const accountByKey = (key: string) => {
  const a = testAccounts.find((x) => x.key === key);
  if (!a) throw new Error(`Unknown test account ${key}`);
  return a;
};

export const testPassword = (seed: string, email: string) => `${createHash("sha256").update(`${seed}:${email}`).digest("hex").slice(0, 24)}Aa1!`;

export const TEST_INGREDIENT = { name: "Test Gin (made up)", category: "Spirit", abv: 40, price: 9.99, bottleMl: 700 };
