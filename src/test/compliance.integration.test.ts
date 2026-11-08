// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { londonDate, periodOf, PHOTO_BUCKET, scheduleOf } from "@/lib/compliance";
import {
  addTemplateToVenuesAs, archiveComplianceCheckAs, completeComplianceCheckAs, getComplianceHistoryAs, getComplianceOverviewAs, getComplianceSheetAs, getComplianceTemplatesAs,
  saveComplianceCheckAs, saveComplianceTemplateAs,
} from "@/lib/compliance.server";
import { DENIED_MESSAGE } from "@/lib/inventory";
import { addVenueAs, removeVenueAs } from "@/lib/venues.server";
import type { AuthContext } from "@/lib/users.server";
import { isTestProjectUrl, orgNames, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// Compliance (migrations 0030 and 0031, Spec C): who reads, adds, edits, archives and completes checks at their own venue, another venue of the brand
// (Test Three, inactive) and another brand (Test Two); templates; photos; append-only entries, corrections and the database's own result.
// Checks and entries made here are named "cmp <run> ..." and stay (entries are permanent). Nothing here touches stock, so inventory's fixed contents are unchanged.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run compliance tests against anything but the back-bar-test project.");

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
const code = (r: Result, c: string, message?: string | RegExp) => {
  expect(r.error?.code, r.error?.message).toBe(c);
  if (message) typeof message === "string" ? expect(r.error?.message).toBe(message) : expect(r.error?.message).toMatch(message);
};
const denied = (r: Result) => code(r, "42501");
// A direct write: refused outright, or RLS hiding every row from an update/delete.
const blocked = (r: Result) => {
  if (r.error) expect(r.error.code, r.error.message).toBe("42501");
  else expect(r.data).toEqual([]);
};

const run = Date.now().toString(36);
const nm = (s: string) => `cmp ${run} ${s}`;
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const tick = (name: string, extra: Record<string, unknown> = {}) => ({ name, kind: "tick", schedule: "daily", start_date: "2026-01-01", ...extra });
const fridge = (name: string, extra: Record<string, unknown> = {}) => ({ name, kind: "reading", unit: "°C", min: 0, max: 5, schedule: "daily", start_date: "2026-01-01", ...extra });
const STAFF = ["manager", "supervisor", "bartender", "viewer"] as const;

describe.skipIf(!url || !key || !seed || !secret)("compliance on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const db = (k: string) => clients.get(k)!;
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
  // Built exactly as requireSupabaseAuth builds it: the caller's token on a publishable-key client, verified with getClaims.
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await db(k).auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  const fails = async (p: Promise<unknown>, message: string | RegExp) => {
    const e = await p.then(() => null, (x: unknown) => x as Error);
    expect(e, "expected a rejection").not.toBeNull();
    typeof message === "string" ? expect(e!.message).toBe(message) : expect(e!.message).toMatch(message);
  };
  const save = (k: string, venue: string | null, fields: object, id: string | null = null) => db(k).rpc("save_compliance_check", { _id: id, _venue: venue, _fields: fields });
  const make = async (k: string, venue: string, fields: object): Promise<string> => {
    const r = await save(k, venue, fields);
    ok(r);
    return r.data as string;
  };
  const complete = (k: string, check: string, reading: number | null = null, note: string | null = null, photo: string | null = null, corrects: string | null = null) =>
    db(k).rpc("complete_compliance_check", { _check: check, _reading: reading, _note: note, _photo_path: photo, _corrects: corrects });
  const entry = async (id: string) => {
    const { data, error } = await service().from("compliance_entries").select("*").eq("id", id).single();
    if (error) throw new Error(error.message);
    return data;
  };
  const checkRow = async (id: string) => {
    const { data, error } = await service().from("compliance_checks").select("*").eq("id", id).single();
    if (error) throw new Error(error.message);
    return data;
  };

  // Checks made in beforeAll: one tick and one reading at Test One, one tick at Test Two (another brand) and one at Test Three (another venue of Test One's brand, inactive).
  const ck = { oneTick: "", oneFridge: "", twoTick: "", threeTick: "" };

  beforeAll(async () => {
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
      orgId[venueOrg[v]] = data.organisation_id;
    }
    expect((await service().from("organisations").select("id").eq("name", orgNames.a).single()).data?.id).toBe(orgId.a);
    ck.oneTick = await make("manager1", venueId.one, tick(nm("floor clean")));
    ck.oneFridge = await make("supervisor1", venueId.one, fridge(nm("fridge")));
    ck.twoTick = await make("manager2", venueId.two, tick(nm("two floor")));
    ck.threeTick = await make("admin", venueId.three, tick(nm("three floor")));
  });

  describe("adding, editing and archiving checks", () => {
    it("Venue Managers and Supervisors add at their own venue; Bartenders and Viewers can't", async () => {
      for (const v of ["1", "2"] as const) {
        const venue = v === "1" ? venueId.one : venueId.two;
        for (const r of ["manager", "supervisor"]) ok(await save(`${r}${v}`, venue, tick(nm(`add ${r}${v}`))));
        for (const r of ["bartender", "viewer"]) denied(await save(`${r}${v}`, venue, tick(nm(`add ${r}${v}`))));
      }
    });
    it("nobody at a venue adds at another venue of the brand or another brand; venue-less and inactive-venue staff add nowhere", async () => {
      for (const r of STAFF) {
        denied(await save(`${r}1`, venueId.two, tick(nm(`cross ${r}`))));
        denied(await save(`${r}1`, venueId.three, tick(nm(`cross ${r}`))));
        denied(await save(`${r}2`, venueId.one, tick(nm(`cross ${r}2`))));
      }
      denied(await save("manager0", venueId.one, tick(nm("venue-less"))));
      denied(await save("manager3", venueId.three, tick(nm("inactive"))));
      denied(await save("bartender3", venueId.three, tick(nm("inactive"))));
    });
    it("head office adds at any venue, in any brand", async () => {
      ok(await save("admin", venueId.two, tick(nm("admin at two"))));
      ok(await save("useradmin", venueId.one, tick(nm("useradmin at one"))));
      ok(await save("useradmin", venueId.three, tick(nm("useradmin at three"))));
    });
    it("nobody writes the tables directly", async () => {
      for (const k of ["admin", "useradmin", "manager1", "bartender1"]) {
        denied(await db(k).from("compliance_checks").insert({ venue_id: venueId.one, name: nm("direct"), kind: "tick", schedule: "daily", start_date: "2026-01-01" }));
        blocked(await db(k).from("compliance_checks").update({ name: nm("renamed") }).eq("id", ck.oneTick).select());
        blocked(await db(k).from("compliance_checks").delete().eq("id", ck.oneTick).select());
        denied(await db(k).from("compliance_entries").insert({ check_id: ck.oneTick, venue_id: venueId.one, period_start: "2026-01-01", result: "ok" }));
        denied(await db(k).from("compliance_templates").insert({ organisation_id: orgId.a, name: nm("direct") }));
      }
    });
    it("validates fields with plain messages and keeps one active name per venue", async () => {
      code(await save("manager1", venueId.one, tick(nm("floor  CLEAN"))), "22023", "An active check with this name already exists at this venue");
      code(await save("manager1", venueId.one, fridge(nm("bad range"), { min: 6, max: 5 })), "22023", "The minimum can't be above the maximum");
      code(await save("manager1", venueId.one, fridge(nm("no range"), { min: null, max: null })), "22023", "A reading needs a minimum, a maximum or both");
      code(await save("manager1", venueId.one, tick(nm("weekly"), { schedule: "weekly" })), "22023", "Choose a day of the week");
      code(await save("manager1", venueId.one, tick(nm("monthly"), { schedule: "monthly", day_of_month: 32 })), "22023", "Day of the month must be 1 to 31");
      code(await save("manager1", venueId.one, tick(nm("every"), { schedule: "every_n_days", every_n: 0 })), "22023", "Every how many days must be 1 to 365");
      code(await save("manager1", venueId.one, tick(nm("date"), { start_date: "2026-02-30" })), "22023", "Choose a start date");
      code(await save("manager1", venueId.one, tick("x".repeat(201))), "22023", "Name must be 1 to 200 characters");
      code(await save("manager1", venueId.one, tick(nm("how"), { how_to: "x".repeat(1001) })), "22023", "How to must be 1000 characters or fewer");
      code(await save("manager1", venueId.one, fridge(nm("unit"), { unit: "x".repeat(21) })), "22023", "Unit must be 20 characters or fewer");
      code(await save("manager1", venueId.one, tick(nm("extra"), { price: 1 })), "22023", "Unknown field price");
      // A tick keeps no unit or range; only the schedule's own field is kept.
      const id = await make("manager1", venueId.one, tick(nm("cleared"), { unit: "°C", min: 1, schedule: "monthly", day_of_month: 31, weekday: 3 }));
      expect(await checkRow(id)).toMatchObject({ unit: null, min_value: null, max_value: null, weekday: null, day_of_month: 31, created_by_email: "manager1@backbar-test.invalid" });
    });
    it("edits: own venue's managers and head office; a check with history keeps its kind; it can't move venue", async () => {
      const id = await make("manager1", venueId.one, tick(nm("to edit")));
      ok(await save("supervisor1", null, { name: nm("edited"), how_to: "Mop it" }, id));
      expect(await checkRow(id)).toMatchObject({ name: nm("edited"), how_to: "Mop it", kind: "tick" });
      denied(await save("bartender1", null, { name: nm("nope") }, id));
      denied(await save("manager2", null, { name: nm("nope") }, id));
      ok(await save("useradmin", null, { schedule: "weekly", weekday: 1 }, id));
      code(await save("manager1", venueId.two, { name: nm("moved") }, id), "22023", "A check cannot move to another venue");
      ok(await complete("bartender1", id));
      code(await save("manager1", null, { kind: "reading", min: 1 }, id), "22023", "A check with history can't change between tick and reading");
      // Once it has entries its periods are fixed: schedule and start date can't change, the rest can.
      const locked = "This check has history, so its schedule and start date can't change. Archive it and add a new one";
      code(await save("manager1", null, { weekday: 2 }, id), "22023", locked);
      code(await save("useradmin", null, { schedule: "daily" }, id), "22023", locked);
      code(await save("supervisor1", null, { start_date: "2026-02-01" }, id), "22023", locked);
      ok(await save("supervisor1", null, { name: nm("edited again"), how_to: null, weekday: 1, start_date: "2026-01-01" }, id));
      expect(await checkRow(id)).toMatchObject({ name: nm("edited again"), how_to: null, schedule: "weekly", weekday: 1 });
    });
    it("archives and restores; an archived check can't be edited or done; a restore can't clash with an active name", async () => {
      const id = await make("manager1", venueId.one, tick(nm("archive me")));
      denied(await db("bartender1").rpc("archive_compliance_check", { _id: id, _archived: true }));
      denied(await db("manager2").rpc("archive_compliance_check", { _id: id, _archived: true }));
      ok(await db("supervisor1").rpc("archive_compliance_check", { _id: id, _archived: true }));
      expect((await checkRow(id)).archived_at).not.toBeNull();
      code(await save("manager1", null, { name: nm("archived edit") }, id), "22023", "Restore this check before editing it");
      code(await complete("bartender1", id), "22023", "This check is archived");
      const again = await make("manager1", venueId.one, tick(nm("archive me")));
      code(await db("manager1").rpc("archive_compliance_check", { _id: id, _archived: false }), "22023", "An active check with this name already exists at this venue");
      ok(await db("manager1").rpc("archive_compliance_check", { _id: again, _archived: true }));
      ok(await db("useradmin").rpc("archive_compliance_check", { _id: id, _archived: false }));
      // A restore starts the check from today, so the days it was archived don't make it overdue.
      expect(await checkRow(id)).toMatchObject({ archived_at: null, start_date: londonDate() });
      const restored = (await getComplianceSheetAs(await as("manager1"), venueId.one))!.checks.find((c) => c.id === id)!;
      expect(restored.status.status).toBe("due");
    });
    it("a venue with compliance checks (even archived ones) is archived on removal, never deleted", async () => {
      const admin = await as("admin");
      const v = await addVenueAs(admin, { name: nm("removal venue"), organisationId: orgId.a });
      const c = await make("admin", v, tick(nm("removal check")));
      ok(await db("admin").rpc("archive_compliance_check", { _id: c, _archived: true }));
      expect(await removeVenueAs(admin, { venueId: v })).toBe("archived");
      expect((await service().from("venues").select("deleted_at").eq("id", v).single()).data?.deleted_at).not.toBeNull();
      expect((await checkRow(c)).venue_id).toBe(v);
      // A deleted venue takes no new checks, even from head office.
      denied(await save("admin", v, tick(nm("after removal"))));
    });
  });

  describe("reading sheets", () => {
    const ids = async (k: string, table: "compliance_checks" | "compliance_entries") => {
      const { data, error } = await db(k).from(table).select("id, venue_id").limit(5000);
      if (error) throw new Error(error.message);
      return data as { id: string; venue_id: string }[];
    };
    it("every venue role reads its own venue's checks and entries only", async () => {
      ok(await complete("viewer2", ck.twoTick));
      for (const [n, v] of [["1", "one"], ["2", "two"]] as const) {
        for (const r of STAFF) {
          const rows = await ids(`${r}${n}`, "compliance_checks");
          expect(rows.length).toBeGreaterThan(0);
          expect(new Set(rows.map((x) => x.venue_id))).toEqual(new Set([venueId[v]]));
          const es = await ids(`${r}${n}`, "compliance_entries");
          for (const e of es) expect(e.venue_id).toBe(venueId[v]);
        }
      }
    });
    it("venue-less and inactive-venue staff read nothing; head office reads every venue", async () => {
      for (const k of ["manager0", "manager3", "bartender3"]) {
        expect(await ids(k, "compliance_checks")).toEqual([]);
        expect(await ids(k, "compliance_entries")).toEqual([]);
      }
      for (const k of ["admin", "useradmin"]) {
        const seen = new Set((await ids(k, "compliance_checks")).map((x) => x.venue_id));
        for (const v of ["one", "two", "three"] as const) expect(seen.has(venueId[v])).toBe(true);
      }
    });
    it("templates are read by head office only, except a Venue Manager's own brand's checklist templates (0036, to turn one on)", async () => {
      for (const k of ["supervisor1", "bartender1", "viewer1", "manager0"]) expect((await db(k).from("compliance_templates").select("id")).data).toEqual([]);
      for (const k of ["manager1", "supervisor1", "bartender1", "viewer1"]) expect((await db(k).from("compliance_template_checks").select("id")).data).toEqual([]);
      for (const [k, org] of [["manager1", orgId.a], ["manager2", orgId.b]] as const) {
        const seen = (await db(k).from("compliance_templates").select("organisation_id, is_checklist")).data ?? [];
        for (const t of seen) expect(t).toEqual({ organisation_id: org, is_checklist: true });
      }
    });
  });

  describe("completing checks", () => {
    it("every venue role completes at its own venue; nobody at another venue or brand; head office anywhere", async () => {
      for (const r of STAFF) {
        ok(await complete(`${r}1`, ck.oneTick));
        denied(await complete(`${r}1`, ck.twoTick));
        denied(await complete(`${r}1`, ck.threeTick));
        denied(await complete(`${r}2`, ck.oneTick));
      }
      denied(await complete("manager0", ck.oneTick));
      denied(await complete("bartender3", ck.threeTick));
      ok(await complete("useradmin", ck.twoTick));
      ok(await complete("admin", ck.threeTick));
    });
    it("records who, when and today's period; the database computes the result from the range", async () => {
      const inRange = (await complete("bartender1", ck.oneFridge, 3)).data as string;
      const e = await entry(inRange);
      const c = await checkRow(ck.oneFridge);
      expect(e).toMatchObject({ result: "ok", done_by_email: "bartender1@backbar-test.invalid", venue_id: venueId.one, period_start: periodOf(scheduleOf(c), londonDate()).start });
      code(await complete("bartender1", ck.oneFridge, 9), "22023", "That's out of range. Add a note saying what you did");
      code(await complete("bartender1", ck.oneFridge, 9, "   "), "22023", "That's out of range. Add a note saying what you did");
      const out = (await complete("viewer1", ck.oneFridge, 9, "Moved stock")).data as string;
      expect(await entry(out)).toMatchObject({ result: "failed", note: "Moved stock" });
      code(await complete("bartender1", ck.oneFridge), "22023", "Enter the reading");
      code(await complete("bartender1", ck.oneTick, 3), "22023", "A tick check takes no reading");
      code(await complete("bartender1", ck.oneTick, null, "x".repeat(1001)), "22023", "Note must be 1000 characters or fewer");
      // Even the service key can't choose the result: it is recomputed from the reading.
      const forced = await service().from("compliance_entries").insert({ check_id: ck.oneFridge, venue_id: venueId.one, period_start: londonDate(), reading: 50, result: "ok", note: "service test" }).select("result").single();
      expect(forced.error, forced.error?.message).toBeNull();
      expect(forced.data?.result).toBe("failed");
      // An entry's venue must be its check's venue.
      expect((await service().from("compliance_entries").insert({ check_id: ck.oneTick, venue_id: venueId.two, period_start: londonDate(), result: "ok" })).error?.code).toBe("23503");
    });
    it("a check that hasn't started yet can't be done", async () => {
      const later = await make("manager1", venueId.one, tick(nm("later"), { start_date: "2099-01-01" }));
      code(await complete("bartender1", later), "22023", "This check starts on 1 Jan 2099");
    });
    it("entries are append-only, for everyone", async () => {
      const id = (await complete("bartender1", ck.oneTick)).data as string;
      for (const k of ["admin", "manager1", "bartender1"]) {
        blocked(await db(k).from("compliance_entries").update({ note: "changed" }).eq("id", id).select());
        blocked(await db(k).from("compliance_entries").delete().eq("id", id).select());
      }
      code(await service().from("compliance_entries").update({ note: "changed" }).eq("id", id), "42501");
      code(await service().from("compliance_entries").delete().eq("id", id), "42501");
      expect((await entry(id)).note).toBeNull();
    });
    it("corrections: a new entry for the corrected entry's period, only for the same check; the latest decides the status", async () => {
      const id = await make("manager1", venueId.one, fridge(nm("corrected"), { start_date: londonDate() }));
      const bad = (await complete("bartender1", id, 20, "Door left open")).data as string;
      const sheet = async (k: string) => (await getComplianceSheetAs(await as(k), venueId.one))!.checks.find((c) => c.id === id)!;
      expect((await sheet("bartender1")).status.status).toBe("failed");
      const fix = (await complete("supervisor1", id, 4, "Misread: it was 4", null, bad)).data as string;
      expect(await entry(fix)).toMatchObject({ corrects_entry_id: bad, period_start: (await entry(bad)).period_start, result: "ok" });
      const s = await sheet("viewer1");
      expect(s.status.status).toBe("done");
      expect(s.last).toMatchObject({ id: fix, reading: 4, doneByEmail: "supervisor1@backbar-test.invalid" });
      // failed -> ok -> a correction of the failed one: the ok entry is still the latest, so the check stays Done and "last done" is the ok entry.
      const later = (await complete("bartender1", id, 3)).data as string;
      ok(await complete("manager1", id, 30, "Recorded wrongly", null, bad));
      const s2 = await sheet("bartender1");
      expect(s2.status.status).toBe("done");
      expect(s2.last?.id).toBe(later);
      code(await complete("bartender1", ck.oneFridge, 3, null, null, bad), "22023", "That entry isn't one of this check's");
      denied(await complete("bartender2", id, 3, null, null, bad));
      expect((await service().from("compliance_entries").insert({ check_id: ck.oneTick, venue_id: venueId.one, period_start: londonDate(), result: "ok", corrects_entry_id: bad })).error?.code).toBe("23503");
    });
    it("the database's periods match the app's for every schedule", async () => {
      const today = londonDate();
      const cases = [
        { schedule: "daily" }, { schedule: "weekly", weekday: 0 }, { schedule: "weekly", weekday: 3 }, { schedule: "monthly", day_of_month: 31 }, { schedule: "every_n_days", every_n: 3 }, { schedule: "every_n_days", every_n: 7 },
      ];
      for (const [i, s] of cases.entries()) {
        const id = await make("manager1", venueId.one, tick(nm(`period ${i}`), { start_date: "2026-01-04", ...s }));
        const e = await entry((await complete("bartender1", id)).data as string);
        expect(e.period_start, JSON.stringify(s)).toBe(periodOf(scheduleOf(await checkRow(id)), today).start);
      }
      // And for fixed dates across the clock changes and month ends.
      for (const [s, w, n, start, on] of [["weekly", 0, null, "2026-01-01", "2026-03-29"], ["monthly", null, null, "2026-01-01", "2028-02-29"], ["every_n_days", null, 2, "2026-03-27", "2026-03-30"], ["weekly", 5, null, "2026-11-04", "2026-11-06"]] as const) {
        const r = await service().rpc("compliance_period_start", { _schedule: s, _weekday: w, _every_n: n, _start: start, _on: on });
        expect(r.error, r.error?.message).toBeNull();
        expect(r.data).toBe(periodOf({ schedule: s, weekday: w, dayOfMonth: s === "monthly" ? 31 : null, everyN: n, startDate: start }, on).start);
      }
    });
  });

  describe("templates", () => {
    let template = "";
    it("head office builds a brand template; nobody else can", async () => {
      for (const k of ["manager1", "supervisor1", "bartender1", "viewer1"]) denied(await db(k).rpc("save_compliance_template", { _id: null, _org: orgId.a, _name: nm("tpl") }));
      const r = await db("useradmin").rpc("save_compliance_template", { _id: null, _org: orgId.a, _name: nm("opening") });
      ok(r);
      template = r.data as string;
      code(await db("admin").rpc("save_compliance_template", { _id: null, _org: orgId.a, _name: nm("OPENING") }), "22023", "A template with this name already exists for this brand");
      for (const f of [tick(nm("floor clean")), fridge(nm("tpl fridge")), tick(nm("tpl weekly"), { schedule: "weekly", weekday: 1 })]) {
        const { start_date: _s, ...fields } = f;
        ok(await db("useradmin").rpc("save_compliance_template_check", { _id: null, _template: template, _fields: fields }));
      }
      denied(await db("manager1").rpc("save_compliance_template_check", { _id: null, _template: template, _fields: { name: nm("x"), kind: "tick", schedule: "daily" } }));
      code(await db("useradmin").rpc("save_compliance_template_check", { _id: null, _template: template, _fields: { name: nm("TPL fridge"), kind: "tick", schedule: "daily" } }), "22023", "This template already has a check with this name");
      const ts = await getComplianceTemplatesAs(await as("admin"));
      expect(ts.find((t) => t.id === template)?.checks.map((c) => c.name)).toEqual([nm("floor clean"), nm("tpl fridge"), nm("tpl weekly")].sort((a, b) => a.localeCompare(b)));
      await fails(getComplianceTemplatesAs(await as("manager1")), DENIED_MESSAGE);
    });
    it("adds to venues of its brand, skipping names already active there, and refuses another brand's venue", async () => {
      denied(await db("manager1").rpc("add_template_to_venues", { _template: template, _venues: [venueId.one] }));
      code(await db("useradmin").rpc("add_template_to_venues", { _template: template, _venues: [venueId.one, venueId.two] }), "22023", "Every venue must be a venue of this template's brand");
      // Test Three is inactive: skipped, and left out of the result.
      const first = await addTemplateToVenuesAs(await as("useradmin"), { templateId: template, venueIds: [venueId.one, venueId.three, venueId.one] });
      expect(first).toEqual([{ venueId: venueId.one, venueName: venueNames.one, added: 2, skipped: [nm("floor clean")] }]);
      expect((await service().from("compliance_checks").select("id").eq("venue_id", venueId.three).like("name", `cmp ${run} tpl%`)).data).toEqual([]);
      const copied = (await service().from("compliance_checks").select("name, template_check_id, start_date, created_by_email").eq("venue_id", venueId.one).like("name", `cmp ${run} %`).not("template_check_id", "is", null)).data!;
      expect(copied).toHaveLength(2);
      for (const c of copied) expect(c).toMatchObject({ start_date: londonDate(), created_by_email: "useradmin@backbar-test.invalid" });
      const again = await addTemplateToVenuesAs(await as("admin"), { templateId: template, venueIds: [venueId.one] });
      expect(again).toEqual([{ venueId: venueId.one, venueName: venueNames.one, added: 0, skipped: [nm("floor clean"), nm("tpl fridge"), nm("tpl weekly")] }]);
    });
    it("deleting a template leaves the venues' copies, unlinked", async () => {
      denied(await db("supervisor1").rpc("delete_compliance_template", { _id: template }));
      ok(await db("admin").rpc("delete_compliance_template", { _id: template }));
      const copies = (await service().from("compliance_checks").select("template_check_id").eq("venue_id", venueId.one).eq("name", nm("tpl weekly"))).data!;
      expect(copies).toEqual([{ template_check_id: null }]);
    });
  });

  describe("photos", () => {
    const upload = (k: string, path: string) => db(k).storage.from(PHOTO_BUCKET).upload(path, PNG, { contentType: "image/png" });
    const sign = (k: string, path: string) => db(k).storage.from(PHOTO_BUCKET).createSignedUrl(path, 60);
    it("anyone who can complete a venue's checks uploads under that venue; nobody else; nothing is overwritten or deleted", async () => {
      const mine = `${venueId.one}/cmp-${run}-a.png`;
      expect((await upload("bartender1", mine)).error).toBeNull();
      expect((await upload("bartender1", `${venueId.two}/cmp-${run}-x.png`)).error).not.toBeNull();
      expect((await upload("viewer2", `${venueId.one}/cmp-${run}-y.png`)).error).not.toBeNull();
      expect((await upload("bartender3", `${venueId.three}/cmp-${run}-z.png`)).error).not.toBeNull();
      expect((await upload("bartender1", `${venueId.one}/nested/cmp-${run}.png`)).error).not.toBeNull();
      expect((await upload("bartender1", `cmp-${run}.png`)).error).not.toBeNull();
      expect((await upload("useradmin", `${venueId.two}/cmp-${run}-ua.png`)).error).toBeNull();
      expect((await db("bartender1").storage.from(PHOTO_BUCKET).upload(mine, PNG, { contentType: "image/png", upsert: true })).error).not.toBeNull();
      await db("manager1").storage.from(PHOTO_BUCKET).remove([mine]);
      expect((await service().storage.from(PHOTO_BUCKET).list(venueId.one, { search: `cmp-${run}-a` })).data?.map((o) => o.name)).toEqual([`cmp-${run}-a.png`]);
      // The uploader may delete their own photo while no entry uses it (a refused save); once an entry uses it, nobody can.
      const listed = async (name: string) => (await service().storage.from(PHOTO_BUCKET).list(venueId.one, { search: name })).data?.map((o) => o.name) ?? [];
      const spare = `${venueId.one}/cmp-${run}-spare.png`;
      expect((await upload("bartender1", spare)).error).toBeNull();
      await db("manager1").storage.from(PHOTO_BUCKET).remove([spare]);
      expect(await listed(`cmp-${run}-spare`)).toEqual([`cmp-${run}-spare.png`]);
      await db("bartender1").storage.from(PHOTO_BUCKET).remove([spare]);
      expect(await listed(`cmp-${run}-spare`)).toEqual([]);
      const used = `${venueId.one}/cmp-${run}-used.png`;
      expect((await upload("bartender1", used)).error).toBeNull();
      ok(await complete("bartender1", ck.oneTick, null, null, used));
      await db("bartender1").storage.from(PHOTO_BUCKET).remove([used]);
      expect(await listed(`cmp-${run}-used`)).toEqual([`cmp-${run}-used.png`]);
      // Only images.
      expect((await db("bartender1").storage.from(PHOTO_BUCKET).upload(`${venueId.one}/cmp-${run}-t.png`, new TextEncoder().encode("hi"), { contentType: "text/plain" })).error).not.toBeNull();
    });
    it("read by those who see the venue's sheet, through the server's signed links; an entry's photo must be uploaded for its venue", async () => {
      const path = `${venueId.one}/cmp-${run}-b.png`;
      expect((await upload("viewer1", path)).error).toBeNull();
      for (const k of ["admin", "useradmin", "manager1", "bartender1", "viewer1"]) expect((await sign(k, path)).error, k).toBeNull();
      for (const k of ["manager2", "viewer2", "bartender3", "manager0"]) expect((await sign(k, path)).error, k).not.toBeNull();
      code(await complete("viewer1", ck.oneTick, null, null, `${venueId.one}/cmp-${run}-missing.png`), "22023", "That photo isn't uploaded for this venue");
      code(await complete("useradmin", ck.twoTick, null, null, path), "22023", "That photo isn't uploaded for this venue");
      const id = (await complete("viewer1", ck.oneTick, null, "With photo", path)).data as string;
      const history = await getComplianceHistoryAs(await as("bartender1"), ck.oneTick);
      const withPhoto = history.find((h) => h.id === id)!;
      expect(withPhoto.photoPath).toBe(path);
      expect(withPhoto.photoUrl).toMatch(/^https:\/\//);
      expect(history[0]!.seq).toBeGreaterThan(history[history.length - 1]!.seq);
      expect(await getComplianceHistoryAs(await as("bartender2"), ck.oneTick)).toEqual([]);
    });
  });

  describe("server layer", () => {
    it("staff get their own venue's sheet whatever venue they ask for; head office any", async () => {
      const s = await getComplianceSheetAs(await as("bartender1"), venueId.two);
      expect(s?.venueId).toBe(venueId.one);
      expect(s?.checks.some((c) => c.id === ck.oneTick)).toBe(true);
      expect(s?.checks.some((c) => c.id === ck.twoTick)).toBe(false);
      expect(await getComplianceSheetAs(await as("manager0"), venueId.one)).toBeNull();
      expect(await getComplianceSheetAs(await as("bartender3"), venueId.three)).toBeNull();
      expect((await getComplianceSheetAs(await as("useradmin"), venueId.two))?.checks.some((c) => c.id === ck.twoTick)).toBe(true);
    });
    it("overview counts per venue: all venues and brands for head office, own venue for staff", async () => {
      const all = await getComplianceOverviewAs(await as("useradmin"), { kind: "all" });
      expect(all.today).toBe(londonDate());
      const names = all.venues.map((v) => v.venueName);
      for (const v of ["one", "two", "three"] as const) expect(names).toContain(venueNames[v]);
      const one = all.venues.find((v) => v.venueId === venueId.one)!;
      expect(one.counts.checks).toBeGreaterThan(3);
      expect(one.counts.failed).toBeGreaterThanOrEqual(1); // the fridge's latest entry today is the service key's failed one
      const brand = await getComplianceOverviewAs(await as("admin"), { kind: "org", id: orgId.a });
      expect(new Set(brand.venues.map((v) => v.venueId))).toEqual(new Set([venueId.one, venueId.three]));
      const staff = await getComplianceOverviewAs(await as("viewer2"), { kind: "all" });
      expect(staff.venues.map((v) => v.venueId)).toEqual([venueId.two]);
      expect((await getComplianceOverviewAs(await as("manager0"), { kind: "all" })).venues).toEqual([]);
    });
    it("refuses writes for roles that may not, before the database is asked", async () => {
      const fields = { name: nm("srv"), how_to: null, kind: "tick" as const, unit: null, min: null, max: null, schedule: "daily" as const, weekday: null, day_of_month: null, every_n: null, start_date: "2026-01-01" };
      for (const k of ["bartender1", "viewer1"]) {
        await fails(saveComplianceCheckAs(await as(k), { checkId: null, venueId: venueId.one, fields }), DENIED_MESSAGE);
        await fails(archiveComplianceCheckAs(await as(k), { checkId: ck.oneTick, archived: true }), DENIED_MESSAGE);
        await fails(saveComplianceTemplateAs(await as(k), { templateId: null, organisationId: orgId.a, name: nm("srv tpl") }), DENIED_MESSAGE);
      }
      await fails(saveComplianceTemplateAs(await as("manager1"), { templateId: null, organisationId: orgId.a, name: nm("srv tpl") }), DENIED_MESSAGE);
      await fails(saveComplianceCheckAs(await as("manager1"), { checkId: null, venueId: venueId.two, fields }), DENIED_MESSAGE);
      expect(await saveComplianceCheckAs(await as("supervisor1"), { checkId: null, venueId: venueId.one, fields })).toMatch(/^[0-9a-f-]{36}$/);
      await fails(saveComplianceCheckAs(await as("manager1"), { checkId: null, venueId: venueId.one, fields }), "An active check with this name already exists at this venue");
      expect(await completeComplianceCheckAs(await as("viewer1"), { checkId: ck.oneTick, reading: null, note: null, photoPath: null })).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
});
