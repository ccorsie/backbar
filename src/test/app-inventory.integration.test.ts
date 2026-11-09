// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { LIBRARY_ORGANISATION } from "@/lib/inventory";
import { addLibraryIngredientsAs, addVenueIngredientAs, getIngredientsAs, importLibraryAs, removeVenueIngredientAs, renameImpactAs, renameIngredientAs, restoreVenueIngredientAs, updateIngredientAs, updateVenueIngredientAs } from "@/lib/inventory.server";
import { costOf, initialState } from "@/lib/store";
import type { AuthContext } from "@/lib/users.server";
import { addVenueAs, listOrganisationsAs, removeVenueAs, venueBarFor } from "@/lib/venues.server";
import { isTestProjectUrl, TEST_INGREDIENT, TEST_MENU, TEST_ONE_ITEM, TEST_TWO_ITEM, TEST_TWO_WINE, testAccounts, testPassword, venueNames, type TestVenue } from "./rbac-fixtures";

// Opt-in: the app reading the inventory records (Plan B1 Task 5), against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run app inventory tests against anything but the back-bar-test project.");
// venueBarFor reads bar_state with the server client, which reads these. Without this overwrite `bun run` would point them at the live project. This test process only.
if (url && key && secret) {
  process.env["SUPABASE_URL"] = url;
  process.env["SUPABASE_PUBLISHABLE_KEY"] = key;
  process.env["SUPABASE_SERVICE_ROLE_KEY"] = secret;
}

const run = Date.now().toString(36);
// Anything made here is named "req ..." so the other inventory tests ignore it.
const nm = (s: string) => `req app ${run} ${s}`;

describe.skipIf(!url || !key || !seed || !secret)("the app on the inventory records", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const venueId = {} as Record<TestVenue, string>;
  let libraryOrg = "";
  let orgA = "";
  let originalDoc: unknown;
  const made: string[] = []; // definitions to delete afterwards (held by no venue, so they have no history)
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await clients.get(k)!.auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  const doc = async () => (await service().from("bar_state").select("data").eq("id", 1).single()).data!.data as Record<string, any>;
  const setDoc = async (d: unknown) => { const { error } = await service().from("bar_state").update({ data: d }).eq("id", 1); if (error) throw new Error(error.message); };
  const fails = async (p: Promise<unknown>, message: string | RegExp) => {
    const e = await p.then(() => null, (x: unknown) => x as Error);
    expect(e, "expected a rejection").not.toBeNull();
    typeof message === "string" ? expect(e!.message).toBe(message) : expect(e!.message).toMatch(message);
  };

  beforeAll(async () => {
    if (!isTestProjectUrl(String((supabaseAdmin as unknown as { supabaseUrl: unknown }).supabaseUrl))) throw new Error("Refusing to run: the server client isn't on the back-bar-test project.");
    for (const a of testAccounts) {
      const c = anon();
      const { error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
    }
    for (const v of ["one", "two", "three"] as const) {
      const { data, error } = await service().from("venues").select("id, organisation_id").eq("name", venueNames[v]).single();
      if (error) throw new Error(error.message);
      venueId[v] = data.id;
      if (v === "one") orgA = data.organisation_id;
    }
    libraryOrg = (await service().from("organisations").select("id").eq("name", LIBRARY_ORGANISATION).single()).data!.id;
    originalDoc = await doc();
  });
  afterAll(async () => {
    if (originalDoc) await setDoc(originalDoc);
    if (made.length) await service().from("ingredients").delete().in("id", made);
  });

  describe("admin library", () => {
    it("is Six by Nico's definitions with reference prices, and a venue price edit doesn't change a drink's cost", async () => {
      const admin = await as("admin");
      const lib = await getIngredientsAs(admin);
      const defs = (await service().from("ingredients").select("id, name, ingredient_costs(reference_price)").eq("organisation_id", libraryOrg)).data as any[];
      expect(lib.length).toBe(defs.length);
      expect(new Set(lib.map((i) => i.id))).toEqual(new Set(defs.map((d) => d.id)));
      // A Six by Nico venue row with a reference-priced, sized ingredient.
      const priced = defs.find((d) => d.ingredient_costs?.reference_price != null && lib.find((i) => i.id === d.id)?.bottleMl)!;
      const ing = lib.find((i) => i.id === priced.id)!;
      expect(ing.price).toBe(Number(priced.ingredient_costs.reference_price));
      const held = (await service().from("venue_ingredients").select("id, venue_ingredient_costs(price)").eq("ingredient_id", ing.id).is("removed_at", null).limit(1).single()).data as any;
      const drink = { ...initialState.cocktails[0]!, ingredients: [{ name: ing.name, amount: 50, unit: "ml" as const }] };
      const before = costOf(drink, { ...initialState, ingredients: lib });
      const old = held.venue_ingredient_costs?.price ?? null;
      try {
        await updateVenueIngredientAs(admin, { venueIngredientId: held.id, fields: { price: (old ?? 1) + 7.5 } });
        const after = await getIngredientsAs(admin);
        expect(after.find((i) => i.id === ing.id)?.price).toBe(ing.price);
        expect(costOf(drink, { ...initialState, ingredients: after })).toBeCloseTo(before, 6);
      } finally {
        await updateVenueIngredientAs(admin, { venueIngredientId: held.id, fields: { price: old } });
      }
    });
    it("staff get their own venue's ingredients, never the library", async () => {
      const lib = await getIngredientsAs(await as("bartender1"));
      expect(lib.find((i) => i.name === TEST_INGREDIENT.name)?.price).toBeNull();
      expect(lib.some((i) => i.name === TEST_TWO_ITEM.name)).toBe(false);
      expect(JSON.stringify(lib)).not.toMatch(/9\.99|11\.11|Test Supplier|TST-/);
      expect(await getIngredientsAs(await as("manager0"))).toEqual([]);
    });
  });

  describe("venue views", () => {
    it.each(["manager1", "supervisor1"])("%s gets the venue price, else the reference price", async (k) => {
      const b = await venueBarFor(await as(k));
      const rows = b.state!.venueStock!.rows;
      expect(rows.find((r) => r.name === TEST_INGREDIENT.name)?.price).toBe(TEST_INGREDIENT.price); // venue price
      expect(rows.find((r) => r.name === TEST_ONE_ITEM.name)?.price).toBe(TEST_ONE_ITEM.price); // no venue price: reference
      expect(b.state!.ingredients.find((i) => i.name === TEST_INGREDIENT.name)?.price).toBe(TEST_INGREDIENT.price);
    });
    it.each(["bartender1", "viewer1"])("%s gets no price", async (k) => {
      const b = await venueBarFor(await as(k));
      expect(b.state!.venueStock!.rows.every((r) => r.price === undefined)).toBe(true);
      expect(b.state!.ingredients.every((i) => i.price === null)).toBe(true);
    });
    it("a stock wine shows only while its item is active at that venue", async () => {
      const admin = await as("admin");
      const vi = (await service().from("venue_ingredients").select("id, ingredients!inner(name)").eq("venue_id", venueId.two).eq("ingredients.name", TEST_TWO_ITEM.name).single()).data!.id as string;
      const wines = async () => (await venueBarFor(await as("bartender2"))).state!.wines.map((w) => w.id);
      expect(await wines()).toContain(TEST_TWO_WINE.id);
      await removeVenueIngredientAs(admin, { venueIngredientId: vi });
      try {
        expect(await wines()).not.toContain(TEST_TWO_WINE.id);
      } finally {
        await restoreVenueIngredientAs(admin, { venueIngredientId: vi });
      }
      expect(await wines()).toContain(TEST_TWO_WINE.id);
      expect((await venueBarFor(await as("bartender1"))).state!.wines.map((w) => w.id)).not.toContain(TEST_TWO_WINE.id);
    });
  });

  describe("bar_state saves", () => {
    it("never write ingredients or stock, and keep the old document's own copy untouched", async () => {
      const before = await doc();
      const admin = await as("admin");
      const { error } = await admin.supabase.rpc("save_bar_state", { _data: { ...before, ingredients: [{ name: "junk" }], stock: [{ venueId: "junk" }], venueStock: { rows: [] }, appSave: run } });
      expect(error).toBeNull();
      const after = await doc();
      expect(after["appSave"]).toBe(run);
      expect(after["ingredients"]).toEqual(before["ingredients"]);
      expect(after["stock"]).toEqual(before["stock"]);
      expect(after).not.toHaveProperty("venueStock");
      await setDoc(before);
    });
    it.each(["manager1", "supervisor1", "bartender1"])("%s cannot save the bar", async (k) => {
      const before = await doc();
      const { error } = await (await as(k)).supabase.rpc("save_bar_state", { _data: { hacked: true } });
      expect(error?.code).toBe("42501");
      expect(await doc()).toEqual(before);
    });
  });

  describe("recipe editor and renames", () => {
    it("creates missing names as Six by Nico definitions, linking a case or spacing variant instead of duplicating", async () => {
      const admin = await as("admin");
      const name = nm("Yuzu");
      const created = await addLibraryIngredientsAs(admin, { names: [name, `  ${name.toUpperCase()} `] });
      expect(created).toEqual([name]);
      const rows = (await service().from("ingredients").select("id, name, organisation_id").ilike("name", name)).data!;
      made.push(...rows.map((r) => r.id));
      expect(rows).toEqual([expect.objectContaining({ name, organisation_id: libraryOrg })]);
      expect(await addLibraryIngredientsAs(admin, { names: [name.toLowerCase()] })).toEqual([]);
      await fails(addLibraryIngredientsAs(await as("manager1"), { names: [nm("Nope")] }), "You can't do that at this venue.");
    });
    it("renaming a library definition updates every recipe line, wine link, shelf and shopping entry in the same step", async () => {
      const admin = await as("admin");
      const from = nm("Old Bitter"), to = nm("New Bitter");
      const [created] = await addLibraryIngredientsAs(admin, { names: [from] });
      const id = (await service().from("ingredients").select("id").eq("organisation_id", libraryOrg).eq("name", created!).single()).data!.id as string;
      made.push(id);
      const before = await doc();
      const line = { name: from, amount: 10, unit: "ml" };
      await setDoc({ ...before, cocktails: [...before["cocktails"], { ...initialState.cocktails[0], id: `rn-${run}-1`, ingredients: [line] }, { ...initialState.cocktails[0], id: `rn-${run}-2`, ingredients: [line, { name: "Gin", amount: 5, unit: "ml" }] }], wines: [...before["wines"], { ...TEST_TWO_WINE, id: `rn-${run}`, stockItem: from }], shelf: [from, to], shopping: [from] });
      expect(await renameIngredientAs(admin, { ingredientId: id, name: to })).toBe(2);
      const d = await doc();
      expect(JSON.stringify(d)).not.toContain(`"${from}"`);
      expect(d["cocktails"].filter((c: any) => c.id.startsWith(`rn-${run}`)).map((c: any) => c.ingredients.map((r: any) => r.name))).toEqual([[to], [to, "Gin"]]);
      expect(d["wines"].find((w: any) => w.id === `rn-${run}`).stockItem).toBe(to);
      expect(d["shelf"]).toEqual([to]);
      expect(d["shopping"]).toEqual([to]);
      expect(d["ingredients"]).toEqual(before["ingredients"]); // the old document's own copy is untouched
      expect((await service().from("ingredients").select("name").eq("id", id).single()).data!.name).toBe(to);
      await setDoc(before);
    });
    const def = async (org: string, name: string) => {
      const { data, error } = await (await as("admin")).supabase.rpc("add_ingredient_definition", { _org: org, _name: name });
      if (error) throw new Error(error.message);
      made.push(data as string);
      return data as string;
    };
    const nameOf = async (id: string) => (await service().from("ingredients").select("name").eq("id", id).single()).data!.name as string;
    it("a rename covers every organisation holding the name, so their venues keep the ingredient in recipes", async () => {
      const admin = await as("admin");
      const from = nm("Shared Syrup"), to = nm("House Syrup");
      const sbn = await def(libraryOrg, from);
      const a = await def(orgA, `  ${from.toUpperCase()} `); // same name in Org A, spelt differently
      expect(await renameImpactAs(admin, { ingredientId: sbn })).toEqual([LIBRARY_ORGANISATION, "Test Org A"].sort());
      const before = await doc();
      await setDoc({ ...before, cocktails: [...before["cocktails"], { ...initialState.cocktails[0], id: `rn-${run}-x`, section: TEST_MENU, ingredients: [{ name: from, amount: 10, unit: "ml" }] }] });
      try {
        expect(await renameIngredientAs(admin, { ingredientId: sbn, name: to })).toBe(1);
        expect([await nameOf(sbn), await nameOf(a)]).toEqual([to, to]);
        // A Test One (Org A) view still finds the recipe's ingredient under its new name.
        expect((await venueBarFor(await as("manager1"))).state!.ingredients.map((i) => i.name)).toContain(to);
      } finally {
        await setDoc(before);
      }
    });
    it("a rename is refused as a whole when the new name exists in any organisation involved, naming it", async () => {
      const admin = await as("admin");
      const from = nm("Clash From"), to = nm("Clash To");
      const sbn = await def(libraryOrg, from);
      const a = await def(orgA, from);
      await def(orgA, to);
      await fails(renameIngredientAs(admin, { ingredientId: sbn, name: to }), `An ingredient named ${to} already exists in Test Org A`);
      expect([await nameOf(sbn), await nameOf(a)]).toEqual([from, from]);
      await fails(renameImpactAs(await as("manager1"), { ingredientId: sbn }), "You can't do that at this venue.");
    });
    it("a rename can't take a name already in use, and only the Super Admin can rename", async () => {
      const admin = await as("admin");
      const [a, b] = await addLibraryIngredientsAs(admin, { names: [nm("Dup A"), nm("Dup B")] });
      const ids = (await service().from("ingredients").select("id, name").eq("organisation_id", libraryOrg).in("name", [a!, b!])).data!;
      made.push(...ids.map((r) => r.id));
      const idA = ids.find((r) => r.name === a)!.id;
      await fails(renameIngredientAs(admin, { ingredientId: idA, name: b!.toLowerCase() }), `An ingredient named ${b!.toLowerCase()} already exists in ${LIBRARY_ORGANISATION}`);
      await fails(renameIngredientAs(await as("manager1"), { ingredientId: idA, name: nm("Hijack") }), "You can't do that at this venue.");
      // A rename never goes through the plain definition edit, which can't update recipes.
      await fails(updateIngredientAs(admin, { ingredientId: idA, fields: { name: nm("Sneaky") } }), /Rename/);
    });
  });

  describe("bulk import", () => {
    it("adds new names and updates existing ones in the Six by Nico library, leaving blanks unknown", async () => {
      const admin = await as("admin");
      const name = nm("Import");
      expect(await importLibraryAs(admin, { rows: [{ name, category: "Syrups", abv: null, price: 4.2, bottleMl: 500 }] })).toEqual({ added: 1, updated: 0 });
      const row = (await service().from("ingredients").select("id, category, abv, bottle_ml, ingredient_costs(reference_price)").eq("organisation_id", libraryOrg).eq("name", name).single()).data as any;
      made.push(row.id);
      expect(row).toMatchObject({ category: "Syrups", abv: null, bottle_ml: 500, ingredient_costs: { reference_price: 4.2 } });
      expect(await importLibraryAs(admin, { rows: [{ name: name.toUpperCase(), category: "Syrups", abv: 0, price: 4.5, bottleMl: 500 }] })).toEqual({ added: 0, updated: 1 });
      expect((await service().from("ingredient_costs").select("reference_price").eq("ingredient_id", row.id).single()).data!.reference_price).toBe(4.5);
      await fails(importLibraryAs(await as("manager1"), { rows: [{ name: nm("x"), category: "Other", abv: null, price: null, bottleMl: null }] }), "You can't do that at this venue.");
    });
  });

  describe("venue removal", () => {
    const tmpVenue = async (label: string) => {
      const { data, error } = await service().from("venues").insert({ name: nm(label), menus: [], active: true, organisation_id: orgA }).select("id").single();
      if (error) throw new Error(error.message);
      return data.id as string;
    };
    it("a venue holding inventory is archived, never deleted, and its staff are unlinked after", async () => {
      const v = await tmpVenue("Held");
      const admin = await as("admin");
      const ing = (await service().from("ingredients").select("id").eq("organisation_id", orgA).eq("name", TEST_ONE_ITEM.name).single()).data!.id;
      expect((await service().from("venue_ingredients").insert({ venue_id: v, ingredient_id: ing }).select("id")).error).toBeNull();
      // A throwaway membership row (no real account needed: venue_members has no foreign key to auth.users).
      const member = crypto.randomUUID();
      expect((await service().from("venue_members").insert({ user_id: member, venue_id: v })).error).toBeNull();
      expect(await removeVenueAs(admin, { venueId: v })).toBe("archived");
      const after = (await service().from("venues").select("active, deleted_at").eq("id", v).single()).data!;
      expect(after.active).toBe(false);
      expect(after.deleted_at).not.toBeNull();
      expect((await service().from("venue_members").select("user_id").eq("user_id", member)).data).toEqual([]);
      expect((await service().from("venue_ingredients").select("id").eq("venue_id", v)).data).toHaveLength(1);
    });
    it("an empty venue is deleted, and only head office can remove one", async () => {
      const v = await tmpVenue("Empty");
      await fails(removeVenueAs(await as("manager1"), { venueId: v }), "Only head office can manage venues.");
      expect(await removeVenueAs(await as("admin"), { venueId: v })).toBe("deleted");
      expect((await service().from("venues").select("id").eq("id", v)).data).toEqual([]);
    });
    it("the Add venue form lists organisations for head office only", async () => {
      expect((await listOrganisationsAs(await as("admin"))).map((o) => o.name)).toEqual(expect.arrayContaining([LIBRARY_ORGANISATION]));
      expect((await listOrganisationsAs(await as("useradmin"))).map((o) => o.name)).toEqual(expect.arrayContaining([LIBRARY_ORGANISATION]));
      await fails(listOrganisationsAs(await as("manager1")), "Only head office can manage venues.");
    });
    it("Add venue needs an existing organisation, checked on the server, and the Super Admin", async () => {
      const admin = await as("admin");
      const v = await addVenueAs(admin, { name: nm("Added"), organisationId: orgA });
      expect((await service().from("venues").select("name, organisation_id, menus").eq("id", v).single()).data).toEqual({ name: nm("Added"), organisation_id: orgA, menus: ["Classics"] });
      expect(await removeVenueAs(admin, { venueId: v })).toBe("deleted");
      const none = async (name: string) => expect((await service().from("venues").select("id").eq("name", name)).data).toEqual([]);
      await fails(addVenueAs(admin, { name: nm("No org"), organisationId: undefined as unknown as string }), "Invalid organisation.");
      await fails(addVenueAs(admin, { name: nm("No org"), organisationId: "" }), "Invalid organisation.");
      await fails(addVenueAs(admin, { name: nm("Unknown org"), organisationId: crypto.randomUUID() }), "Choose an organisation that exists.");
      await fails(addVenueAs(await as("manager1"), { name: nm("By manager"), organisationId: orgA }), "Only head office can manage venues.");
      for (const n of ["No org", "Unknown org", "By manager"]) await none(nm(n));
    });
    it("a User Admin adds and removes venues like the Super Admin (manageVenues, 0042)", async () => {
      const ua = await as("useradmin");
      const v = await addVenueAs(ua, { name: nm("Added by UA"), organisationId: orgA });
      expect((await service().from("venues").select("name, organisation_id").eq("id", v).single()).data).toEqual({ name: nm("Added by UA"), organisation_id: orgA });
      expect(await removeVenueAs(ua, { venueId: v })).toBe("deleted");
      expect((await service().from("venues").select("id").eq("id", v)).data).toEqual([]);
    });
  });

  describe("adding through add_venue_ingredient", () => {
    it("returns the venue row for an approver, and a pending request for anyone else", async () => {
      const m = await addVenueIngredientAs(await as("manager1"), { venueId: venueId.one, name: nm("Direct"), quantity: 2 });
      expect(m).toMatchObject({ status: "approved", venueIngredientId: expect.any(String) });
      const row = (await service().from("venue_ingredients").select("venue_id, qty").eq("id", m.venueIngredientId!).single()).data;
      expect(row).toEqual({ venue_id: venueId.one, qty: 2 });
      const b = await addVenueIngredientAs(await as("bartender1"), { venueId: venueId.one, name: nm("Asked"), quantity: 1 });
      expect(b).toEqual({ requestId: expect.any(String), status: "pending", venueIngredientId: null });
    });
  });
});
