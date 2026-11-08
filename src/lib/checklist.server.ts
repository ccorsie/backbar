import { checklistCompletion, dailyItems, initialsFrom, weekOf, weeklyStatus, type ChecklistEntry, type ChecklistItem, type Completion, type WeeklyStatus } from "./checklist";
import { addDays, londonDate, type CheckFields } from "./compliance";
import { DENIED_MESSAGE, mapInventoryError } from "./inventory";
import { fetchAll, num } from "./inventory.server";
import { can } from "./permissions";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

// The handler logic behind checklist.functions.ts (migration 0036). Server only. Reads go through the caller's own client, so row-level security decides
// (lists and submissions are read like compliance_checks: head office every venue, staff their own active venue). On top of that, everyone but head office
// is limited to their own venue whatever list is asked for. Writes call 0036's security-definer functions, which take the person and role from the session.

/** How far back the past-checklists list goes. */
const HISTORY_DAYS = 400;

export type ListSummary = {
  id: string; venueId: string; name: string; today: string;
  /** Today's state: not_started (nothing recorded), in_progress, staff_signed, signed_off. */
  state: "not_started" | "in_progress" | "staff_signed" | "signed_off";
  required: number; done: number; hasIssues: boolean;
};
export type SubmissionView = {
  id: string; onDate: string; startedByEmail: string; issues: string | null;
  staffSignedEmail: string | null; staffSignedAt: string | null; staffSignedBy: string | null;
  managerSignedEmail: string | null; managerSignedAt: string | null;
  /** Stored by the database at manager sign-off. */
  completed: boolean | null; hasIssues: boolean | null;
};
export type ItemView = ChecklistItem & { howTo: string | null; archivedAt: string | null };
export type Checklist = {
  list: { id: string; venueId: string; venueName: string; name: string; instruction: string | null; archivedAt: string | null };
  today: string; date: string; isToday: boolean;
  items: ItemView[]; weekly: WeeklyStatus | null;
  submission: SubmissionView | null; entries: ChecklistEntry[]; completion: Completion;
  /** For the page: what the signed-in person may do here, and a suggestion for their initials. */
  me: { userId: string; email: string; initials: string; canRecord: boolean; canRecordWeekly: boolean; canSignOff: boolean; canManage: boolean };
};
export type PastChecklist = Pick<SubmissionView, "id" | "onDate" | "staffSignedEmail" | "managerSignedEmail" | "managerSignedAt" | "completed" | "hasIssues">;
export type EnableableTemplate = { id: string; name: string };

const ITEM_SELECT = "id, venue_id, list_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, optional_weekdays, section, position, start_date, archived_at";
const ENTRY_SELECT = "id, seq, check_id, period_start, reading, initials, cleared, result, done_at, done_by_email, note, submission_id";
const SUB_SELECT = "id, list_id, venue_id, on_date, started_by_email, issues, staff_signed_by, staff_signed_email, staff_signed_at, manager_signed_email, manager_signed_at, completed, has_issues";

// The rows as selected above (the caller's client is untyped, so these say what each select returns).
type ListRow = { id: string; venue_id: string; name: string; template_id: string | null; instruction: string | null; archived_at: string | null; venues: { name: string } | { name: string }[] | null };
type ItemRow = {
  id: string; venue_id: string; list_id: string; name: string; how_to: string | null; kind: ItemView["kind"]; unit: string | null; min_value: number | string | null; max_value: number | string | null;
  schedule: ItemView["schedule"]; weekday: number | null; optional_weekdays: number[] | null; section: string | null; position: number | null; start_date: string; archived_at: string | null;
};
type EntryRow = {
  id: string; seq: number | string; check_id: string; period_start: string; reading: number | string | null; initials: string | null; cleared: boolean;
  result: "ok" | "failed"; done_at: string; done_by_email: string; note: string | null; submission_id: string | null;
};
type SubRow = {
  id: string; list_id: string; venue_id: string; on_date: string; started_by_email: string; issues: string | null; staff_signed_by: string | null; staff_signed_email: string | null;
  staff_signed_at: string | null; manager_signed_email: string | null; manager_signed_at: string | null; completed: boolean | null; has_issues: boolean | null;
};

const toItem = (c: ItemRow): ItemView => ({
  id: c.id, name: c.name, section: c.section, position: c.position ?? 0, kind: c.kind, unit: c.unit, min: num(c.min_value), max: num(c.max_value),
  schedule: c.schedule, weekday: c.weekday, optionalWeekdays: (c.optional_weekdays ?? []).map(Number), startDate: c.start_date, howTo: c.how_to, archivedAt: c.archived_at,
});
const toEntry = (e: EntryRow): ChecklistEntry => ({
  id: e.id, seq: Number(e.seq), checkId: e.check_id, periodStart: e.period_start, reading: num(e.reading), initials: e.initials, cleared: !!e.cleared,
  result: e.result, doneAt: e.done_at, doneByEmail: e.done_by_email, note: e.note,
});
const toSubmission = (s: SubRow): SubmissionView => ({
  id: s.id, onDate: s.on_date, startedByEmail: s.started_by_email, issues: s.issues, staffSignedEmail: s.staff_signed_email, staffSignedAt: s.staff_signed_at, staffSignedBy: s.staff_signed_by,
  managerSignedEmail: s.manager_signed_email, managerSignedAt: s.manager_signed_at, completed: s.completed, hasIssues: s.has_issues,
});

/** Null for head office (any venue); otherwise the caller's own active venue id, or "" when they have none (they then see nothing). */
async function ownVenue(ctx: AuthContext): Promise<string | null> {
  if (can(await myRole(ctx.supabase), "seeAllCompliance")) return null;
  const { data, error } = await ctx.supabase.rpc("my_venue_id");
  if (error) throw mapInventoryError(error, "read");
  return typeof data === "string" ? data : "";
}
/** The rows of one read through the caller's client, or its error mapped to a plain message. */
const must = <T,>(r: { data: unknown; error: { code?: string; message?: string } | null }): T => {
  if (r.error) throw mapInventoryError(r.error, "read");
  return r.data as T;
};

// ---- Reads ----

/** A venue's active checklists with today's state, for the Compliance sheet. Staff always get their own venue's. */
export async function getVenueChecklistsAs(ctx: AuthContext, venueId: string): Promise<{ lists: ListSummary[]; templates: EnableableTemplate[] }> {
  const own = await ownVenue(ctx);
  const venue = own === null ? venueId : own;
  if (!venue) return { lists: [], templates: [] };
  const today = londonDate();
  const lists = must<Pick<ListRow, "id" | "venue_id" | "name" | "template_id">[] | null>(await ctx.supabase.from("compliance_lists").select("id, venue_id, name, template_id").eq("venue_id", venue).is("archived_at", null).order("name"));
  const ids = (lists ?? []).map((l) => l.id);
  const [items, subs]: [ItemRow[], SubRow[]] = ids.length
    ? await Promise.all([
      fetchAll<ItemRow>((from, to) => ctx.supabase.from("compliance_checks").select(ITEM_SELECT).in("list_id", ids).is("archived_at", null).order("id").range(from, to)),
      fetchAll<SubRow>((from, to) => ctx.supabase.from("compliance_submissions").select(SUB_SELECT).in("list_id", ids).eq("on_date", today).order("id").range(from, to)),
    ])
    : [[], []];
  const subIds = subs.map((s) => s.id);
  const entries = subIds.length ? await fetchAll<EntryRow>((from, to) => ctx.supabase.from("compliance_entries").select(ENTRY_SELECT).in("submission_id", subIds).order("seq").range(from, to)) : [];
  const out: ListSummary[] = (lists ?? []).map((l) => {
    const sub = subs.find((s) => s.list_id === l.id);
    const mine = items.filter((c) => c.list_id === l.id).map(toItem);
    const es = sub ? entries.filter((e) => e.submission_id === sub.id).map(toEntry) : [];
    const c = checklistCompletion(mine, es, today, sub?.issues ?? null);
    const state: ListSummary["state"] = !sub ? "not_started" : sub.manager_signed_at ? "signed_off" : sub.staff_signed_at ? "staff_signed" : es.length ? "in_progress" : "not_started";
    return { id: l.id, venueId: l.venue_id, name: l.name, today, state, required: c.required, done: c.done, hasIssues: sub?.manager_signed_at ? !!sub.has_issues : c.hasIssues };
  });
  // Checklist templates of the venue's brand not yet on: head office and the venue's own Venue Manager may turn them on (RLS shows the templates to them only).
  const role = await myRole(ctx.supabase);
  let templates: EnableableTemplate[] = [];
  if (can(role, "enableChecklists")) {
    const v = must<{ organisation_id: string | null } | null>(await ctx.supabase.from("venues").select("organisation_id").eq("id", venue).maybeSingle());
    if (v?.organisation_id) {
      const tpls = must<EnableableTemplate[] | null>(await ctx.supabase.from("compliance_templates").select("id, name").eq("organisation_id", v.organisation_id).eq("is_checklist", true).order("name"));
      const on = new Set((lists ?? []).map((l) => l.template_id));
      templates = (tpls ?? []).filter((t) => !on.has(t.id)).map((t) => ({ id: t.id, name: t.name }));
    }
  }
  return { lists: out, templates };
}

/** One checklist for a date (default today): its items, that day's submission and entries, the derived completion, and this week's weekly tasks (today only). */
export async function getChecklistAs(ctx: AuthContext, d: { listId: string; date?: string | null }): Promise<Checklist | null> {
  const own = await ownVenue(ctx);
  const role = await myRole(ctx.supabase);
  const list = must<Omit<ListRow, "template_id"> | null>(await ctx.supabase.from("compliance_lists").select("id, venue_id, name, instruction, archived_at, venues(name)").eq("id", d.listId).maybeSingle());
  if (!list || (own !== null && list.venue_id !== own)) return null;
  const today = londonDate();
  const date = d.date && d.date <= today ? d.date : today;
  const sub = must<SubRow | null>(await ctx.supabase.from("compliance_submissions").select(SUB_SELECT).eq("list_id", list.id).eq("on_date", date).maybeSingle());
  const entries = sub ? (await fetchAll<EntryRow>((from, to) => ctx.supabase.from("compliance_entries").select(ENTRY_SELECT).eq("submission_id", sub.id).order("seq").range(from, to))).map(toEntry) : [];
  const allItems = (await fetchAll<ItemRow>((from, to) => ctx.supabase.from("compliance_checks").select(ITEM_SELECT).eq("list_id", list.id).order("id").range(from, to))).map(toItem);
  // A day shows the items active now, plus any archived since that have an entry that day (so a past checklist keeps what was recorded).
  const recorded = new Set(entries.map((e) => e.checkId));
  const items = allItems.filter((c) => !c.archivedAt || recorded.has(c.id));
  const active = items.filter((c) => !c.archivedAt);
  let weekly: WeeklyStatus | null = null;
  if (date === today) {
    const week = weekOf(today);
    const weeklyIds = active.filter((c) => c.schedule === "weekly").map((c) => c.id);
    const wEntries = weeklyIds.length
      ? (await fetchAll<EntryRow>((from, to) => ctx.supabase.from("compliance_entries").select(ENTRY_SELECT).in("check_id", weeklyIds).gte("period_start", week.start).lte("period_start", week.end).order("seq").range(from, to))).map(toEntry)
      : [];
    weekly = weeklyStatus(active, wEntries, today);
  }
  const submission = sub ? toSubmission(sub) : null;
  const completion = checklistCompletion(dailyItems(active), entries, date, submission?.issues ?? null);
  const email = ctx.claims.email ?? "";
  const live = !list.archived_at;
  return {
    list: { id: list.id, venueId: list.venue_id, venueName: (Array.isArray(list.venues) ? list.venues[0]?.name : list.venues?.name) ?? "", name: list.name, instruction: list.instruction, archivedAt: list.archived_at },
    today, date, isToday: date === today, items, weekly, submission, entries, completion,
    me: {
      userId: ctx.userId, email, initials: initialsFrom(email),
      canRecord: live && date === today && can(role, "completeCompliance") && !submission?.managerSignedAt,
      // Weekly tasks aren't part of the day's submission, so the day's sign-off doesn't stop them.
      canRecordWeekly: live && date === today && can(role, "completeCompliance"),
      canSignOff: can(role, "signOffChecklists") && !!submission?.staffSignedAt && !submission.managerSignedAt && submission.staffSignedBy !== ctx.userId,
      canManage: live && can(role, "manageCompliance"),
    },
  };
}

/** Past checklists for a list, newest first (the last HISTORY_DAYS days). */
export async function getChecklistHistoryAs(ctx: AuthContext, listId: string): Promise<PastChecklist[]> {
  const own = await ownVenue(ctx);
  if (own === "") return [];
  const since = addDays(londonDate(), -HISTORY_DAYS);
  const rows = await fetchAll<SubRow>((from, to) => {
    let q = ctx.supabase.from("compliance_submissions").select(SUB_SELECT).eq("list_id", listId).gte("on_date", since);
    if (own !== null) q = q.eq("venue_id", own);
    return q.order("on_date", { ascending: false }).order("id").range(from, to);
  });
  return rows.map((s) => {
    const v = toSubmission(s);
    return { id: v.id, onDate: v.onDate, staffSignedEmail: v.staffSignedEmail, managerSignedEmail: v.managerSignedEmail, managerSignedAt: v.managerSignedAt, completed: v.completed, hasIssues: v.hasIssues };
  });
}

// ---- Writes ----

async function call<T = unknown>(ctx: AuthContext, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw mapInventoryError(error, "save");
  return data as T;
}
async function allow(ctx: AuthContext, action: "manageCompliance" | "completeCompliance" | "signOffChecklists" | "enableChecklists") {
  if (!can(await myRole(ctx.supabase), action)) throw new Error(DENIED_MESSAGE);
}

/** Tick, untick or record a temperature (with initials) for today. Returns the entry id. */
export async function recordChecklistItemAs(ctx: AuthContext, d: { checkId: string; reading: number | null; initials: string | null; note: string | null; cleared: boolean }): Promise<string> {
  await allow(ctx, "completeCompliance");
  return call<string>(ctx, "checklist_record_item", { _check: d.checkId, _reading: d.reading, _initials: d.initials, _note: d.note, _cleared: d.cleared });
}
/** The opening staff member's signature on today's checklist, with any shortages or issues. Returns the submission id. */
export async function staffSignChecklistAs(ctx: AuthContext, d: { listId: string; issues: string | null }): Promise<string> {
  await allow(ctx, "completeCompliance");
  return call<string>(ctx, "checklist_staff_sign", { _list: d.listId, _issues: d.issues });
}
/** Manager sign-off: the checklist is then fixed. */
export async function managerSignChecklistAs(ctx: AuthContext, d: { submissionId: string }): Promise<void> {
  await allow(ctx, "signOffChecklists");
  await call<void>(ctx, "checklist_manager_sign", { _submission: d.submissionId });
}
/** Add an item to a list (daily, or weekly ending Sunday). Returns the id. */
export async function addChecklistItemAs(ctx: AuthContext, d: { listId: string; fields: CheckFields; section: string | null; position: number | null; optionalWeekdays: number[] }): Promise<string> {
  await allow(ctx, "manageCompliance");
  const { start_date: _s, ...fields } = d.fields;
  return call<string>(ctx, "checklist_add_item", { _list: d.listId, _fields: fields, _section: d.section, _position: d.position, _optional: d.optionalWeekdays });
}
/** An item's section, place and optional weekdays. Its other fields are edited as any check (saveComplianceCheck). */
export async function placeChecklistItemAs(ctx: AuthContext, d: { checkId: string; section: string | null; position: number | null; optionalWeekdays: number[] }): Promise<void> {
  await allow(ctx, "manageCompliance");
  await call<void>(ctx, "checklist_place_item", { _check: d.checkId, _section: d.section, _position: d.position, _optional: d.optionalWeekdays });
}
/** Turn a checklist off at its venue (its history stays). */
export async function archiveChecklistAs(ctx: AuthContext, d: { listId: string }): Promise<void> {
  await allow(ctx, "manageCompliance");
  await call<void>(ctx, "archive_compliance_list", { _list: d.listId });
}
/** Turn a brand checklist template on at a venue (head office any venue of the brand, a Venue Manager their own). Returns the new list's id, or null if it was already on. */
export async function enableChecklistAs(ctx: AuthContext, d: { templateId: string; venueId: string }): Promise<string | null> {
  await allow(ctx, "enableChecklists");
  const own = await ownVenue(ctx);
  const venue = own === null ? d.venueId : own;
  if (!venue) throw new Error(DENIED_MESSAGE);
  const rows = await call<{ added: number | string }[] | null>(ctx, "add_template_to_venues", { _template: d.templateId, _venues: [venue] });
  if (!rows?.[0] || Number(rows[0].added) === 0) return null;
  const list = must<{ id: string } | null>(await ctx.supabase.from("compliance_lists").select("id").eq("venue_id", venue).eq("template_id", d.templateId).is("archived_at", null).maybeSingle());
  return list?.id ?? null;
}
