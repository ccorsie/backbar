// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dayOfWeek, londonDate } from "@/lib/compliance";
import { enableChecklistAs, getChecklistAs, getChecklistHistoryAs, getVenueChecklistsAs, managerSignChecklistAs, recordChecklistItemAs, staffSignChecklistAs } from "@/lib/checklist.server";
import { DENIED_MESSAGE } from "@/lib/inventory";
import type { AuthContext } from "@/lib/users.server";
import { isTestProjectUrl, orgNames, testAccounts, testPassword, venueNames, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// Checklists (migration 0036): turning a brand checklist on, who sees and records it at their own venue and nobody else's, initials on temperatures,
// weekly tasks kept off the daily submission, the database's own completed / has_issues at manager sign-off, never your own sign-off, and nothing
// changing once signed off. Each run makes its own template "cmp <run> opening" (Test Org A) and turns it off again at the end; entries stay.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run checklist tests against anything but the back-bar-test project.");

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
const code = (r: Result, c: string, message?: string) => {
  expect(r.error?.code, r.error?.message).toBe(c);
  if (message) expect(r.error?.message).toBe(message);
};
const run = Date.now().toString(36);
const nm = (s: string) => `cmp ${run} ${s}`;

describe.skipIf(!url || !key || !seed || !secret)("checklists on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const db = (k: string) => clients.get(k)!;
  const venueId = {} as Record<TestVenue, string>;
  const userId = new Map<string, string>();
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await db(k).auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  const fails = async (p: Promise<unknown>, message: string) => {
    const e = await p.then(() => null, (x: unknown) => x as Error);
    expect(e, "expected a rejection").not.toBeNull();
    expect(e!.message).toBe(message);
  };
  const record = (k: string, check: string, reading: number | null = null, initials: string | null = null, cleared = false) =>
    db(k).rpc("checklist_record_item", { _check: check, _reading: reading, _initials: initials, _note: null, _cleared: cleared });

  let template = "", list = "";
  const item = { tick: "", sunday: "", fridge: "", freezer: "", weekly: "" };

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { data, error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
      userId.set(a.key, data.user!.id);
    }
    for (const v of ["one", "two", "three"] as const) venueId[v] = (await service().from("venues").select("id").eq("name", venueNames[v]).single()).data!.id;
    const org = (await service().from("organisations").select("id").eq("name", orgNames.a).single()).data!.id;
    const t = await service().from("compliance_templates").insert({ organisation_id: org, name: nm("opening"), instruction: "Please complete every check.", is_checklist: true }).select("id").single();
    ok(t);
    template = t.data!.id;
    ok(await service().from("compliance_template_checks").insert([
      { template_id: template, name: nm("Turn on coffee machine"), kind: "tick", schedule: "daily", section: "Equipment", position: 10 },
      { template_id: template, name: nm("Juice bottles, except Sundays"), kind: "tick", schedule: "daily", section: "Stock", position: 20, optional_weekdays: [0] },
      { template_id: template, name: nm("Bar fridge 1"), kind: "reading", unit: "°C", max_value: 5, schedule: "daily", section: "Equipment", position: 30 },
      { template_id: template, name: nm("Bar freezer 1"), kind: "reading", unit: "°C", max_value: -18, schedule: "daily", section: "Equipment", position: 40 },
      { template_id: template, name: nm("Beer lines cleaned"), kind: "tick", schedule: "weekly", weekday: 0, section: "Weekly", position: 50 },
    ]));
  });

  afterAll(async () => {
    if (list) await db("manager1").rpc("archive_compliance_list", { _list: list });
  });

  it("only head office and the venue's own Venue Manager turn it on, and only at a venue of the template's brand", async () => {
    await fails(enableChecklistAs(await as("supervisor1"), { templateId: template, venueId: venueId.one }), DENIED_MESSAGE);
    await fails(enableChecklistAs(await as("bartender1"), { templateId: template, venueId: venueId.one }), DENIED_MESSAGE);
    code(await db("manager2").rpc("add_template_to_venues", { _template: template, _venues: [venueId.one] }), "42501");
    code(await db("manager1").rpc("add_template_to_venues", { _template: template, _venues: [venueId.two] }), "42501");
    expect((await db("manager2").from("compliance_templates").select("id").eq("id", template)).data).toEqual([]);
    expect((await getVenueChecklistsAs(await as("manager1"), venueId.one)).templates.map((x) => x.id)).toContain(template);
    list = (await enableChecklistAs(await as("manager1"), { templateId: template, venueId: venueId.one }))!;
    expect(list).toBeTruthy();
    expect(await enableChecklistAs(await as("manager1"), { templateId: template, venueId: venueId.one })).toBeNull();
    const rows = (await service().from("compliance_checks").select("id, name, list_id, schedule, optional_weekdays").eq("list_id", list)).data!;
    const id = (n: string) => rows.find((r) => r.name === nm(n))!.id as string;
    item.tick = id("Turn on coffee machine"); item.sunday = id("Juice bottles, except Sundays"); item.fridge = id("Bar fridge 1"); item.freezer = id("Bar freezer 1"); item.weekly = id("Beer lines cleaned");
    expect(rows.find((r) => r.id === item.sunday)!.optional_weekdays).toEqual([0]);
  });

  it("staff at another venue can't see or record it; staff at the venue can", async () => {
    for (const k of ["manager2", "supervisor2", "bartender2", "viewer2", "bartender3", "manager0"]) {
      expect((await db(k).from("compliance_lists").select("id").eq("id", list)).data).toEqual([]);
      expect((await db(k).from("compliance_checks").select("id").eq("list_id", list)).data).toEqual([]);
      expect(await getChecklistAs(await as(k), { listId: list })).toBeNull();
      code(await record(k, item.tick), "42501");
      code(await db(k).rpc("checklist_staff_sign", { _list: list, _issues: null }), "42501");
    }
    // Asking for another venue's checklists gives your own venue's, whatever is sent.
    expect((await getVenueChecklistsAs(await as("bartender2"), venueId.one)).lists.map((l) => l.id)).not.toContain(list);
    for (const k of ["manager1", "supervisor1", "bartender1", "viewer1", "useradmin"]) expect((await getChecklistAs(await as(k), { listId: list }))?.list.id).toBe(list);
  });

  it("nobody writes the tables directly", async () => {
    for (const k of ["admin", "manager1", "bartender1"]) {
      code(await db(k).from("compliance_lists").insert({ venue_id: venueId.one, name: nm("direct") }), "42501");
      code(await db(k).from("compliance_submissions").insert({ list_id: list, venue_id: venueId.one, on_date: londonDate() }), "42501");
    }
  });

  it("records ticks and temperatures with initials, flags out of range, keeps weekly tasks off the day, and works out completion", async () => {
    code(await record("bartender1", item.fridge, 3), "22023", "Enter your initials");
    code(await record("bartender1", item.tick, 1), "22023", "A tick takes no reading");
    code(await db("bartender1").rpc("complete_compliance_check", { _check: item.tick, _reading: null, _note: null, _photo_path: null }), "22023", "Record this on its checklist");
    ok(await record("bartender1", item.tick));
    ok(await record("bartender1", item.tick, null, null, true)); // untick
    ok(await record("bartender1", item.tick)); // and tick again
    ok(await record("bartender1", item.fridge, 7.5, "sm"));
    ok(await record("bartender1", item.weekly));
    const c = (await getChecklistAs(await as("bartender1"), { listId: list }))!;
    expect(c.weekly!.items.find((w) => w.item.id === item.weekly)!.doneByEmail).toBe("bartender1@backbar-test.invalid");
    expect(c.entries.map((e) => e.checkId)).not.toContain(item.weekly);
    expect(c.completion.outOfRange.map((o) => o.item.id)).toEqual([item.fridge]);
    const sunday = dayOfWeek(londonDate()) === 0;
    expect(c.completion.incomplete.map((i) => i.id).sort()).toEqual((sunday ? [item.freezer] : [item.sunday, item.freezer]).sort());
    expect(c.completion.completed).toBe(false);
    const entries = (await service().from("compliance_entries").select("check_id, done_by, done_at, initials, result, submission_id").in("check_id", Object.values(item))).data!;
    for (const e of entries) {
      expect(e.done_by).toBe(userId.get("bartender1"));
      expect(e.done_at).toBeTruthy();
    }
    expect(entries.find((e) => e.check_id === item.fridge)).toMatchObject({ initials: "SM", result: "failed" });
    expect(entries.find((e) => e.check_id === item.weekly)!.submission_id).toBeNull();
  });

  it("staff sign; a manager signs off someone else's checklist only; the database stores the answer and nothing changes afterwards", async () => {
    ok(await record("bartender1", item.freezer, -20, "SM"));
    ok(await db("bartender1").rpc("checklist_staff_sign", { _list: list, _issues: "Out of oat milk" }));
    const c = (await getChecklistAs(await as("bartender1"), { listId: list }))!;
    const sub = c.submission!.id;
    expect(c.me.canSignOff).toBe(false);
    await fails(managerSignChecklistAs(await as("bartender1"), { submissionId: sub }), DENIED_MESSAGE);
    code(await db("viewer1").rpc("checklist_manager_sign", { _submission: sub }), "42501");
    code(await db("supervisor2").rpc("checklist_manager_sign", { _submission: sub }), "42501");
    // The supervisor re-signs as staff, so can't then sign it off; the Venue Manager can.
    ok(await db("supervisor1").rpc("checklist_staff_sign", { _list: list, _issues: "Out of oat milk" }));
    code(await db("supervisor1").rpc("checklist_manager_sign", { _submission: sub }), "22023", "Someone else must sign off your checklist");
    await managerSignChecklistAs(await as("manager1"), { submissionId: sub });
    const stored = (await service().from("compliance_submissions").select("*").eq("id", sub).single()).data!;
    const sunday = dayOfWeek(londonDate()) === 0;
    expect(stored).toMatchObject({ completed: sunday, has_issues: true, staff_signed_email: "supervisor1@backbar-test.invalid", manager_signed_email: "manager1@backbar-test.invalid" });
    expect(stored.manager_signed_by).toBe(userId.get("manager1"));

    code(await record("bartender1", item.sunday), "42501");
    code(await db("bartender1").rpc("checklist_staff_sign", { _list: list, _issues: null }), "42501");
    code(await db("manager1").rpc("checklist_manager_sign", { _submission: sub }), "22023");
    code(await service().from("compliance_submissions").update({ issues: "changed" }).eq("id", sub), "42501");
    code(await service().from("compliance_submissions").delete().eq("id", sub), "42501");
    code(await service().from("compliance_entries").insert({ check_id: item.sunday, venue_id: venueId.one, period_start: londonDate(), result: "ok", submission_id: sub }), "42501");
    // Weekly tasks aren't part of the day's submission, so the day's sign-off doesn't stop them.
    ok(await record("bartender1", item.weekly, null, null, true));

    const past = await getChecklistHistoryAs(await as("viewer1"), list);
    expect(past[0]).toMatchObject({ id: sub, onDate: londonDate(), completed: sunday, hasIssues: true });
    expect(await getChecklistHistoryAs(await as("bartender2"), list)).toEqual([]);
  });
});
