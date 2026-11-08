import { addDays, checkStatus, latestEntry, londonDate, PHOTO_BUCKET, scheduleOf, statusWindowStart, summariseStatuses, type CheckFields, type CheckKind, type CheckStatus, type ComplianceCounts, type Schedule } from "./compliance";
import { DENIED_MESSAGE, mapInventoryError, type VenueScope } from "./inventory";
import { fetchAll, num } from "./inventory.server";
import { can, type Role } from "./permissions";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

// The handler logic behind compliance.functions.ts, which stays a thin wrapper. Server only.
// Every read goes through the caller's own client, so row-level security decides what comes back (0030). On top of that, everyone but head office
// (Super Admin, User Admin) is limited to their own active venue whatever scope or venue is sent. Writes call the security-definer functions of 0031,
// which take the person and role from the session; the server refuses roles that may not write before asking. Statuses come from src/lib/compliance.ts.

const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));
/** The sheet's "last done" looks back this far (status needs much less: see statusWindowStart). */
const LAST_DONE_DAYS = 800;
const PHOTO_LINK_SECONDS = 60 * 60;

/** The caller's role and the scope they may read: head office the one asked for, everyone else their own active venue (null when they have none). */
async function complianceScope(ctx: AuthContext, requested: VenueScope): Promise<{ role: Role; scope: VenueScope | null }> {
  const role = await myRole(ctx.supabase);
  if (can(role, "seeAllCompliance")) return { role, scope: requested };
  const { data: own, error } = await ctx.supabase.rpc("my_venue_id");
  if (error) throw mapInventoryError(error, "read");
  return { role, scope: typeof own === "string" && own ? { kind: "venue", id: own } : null };
}

export type EntryView = {
  id: string; seq: number; checkId: string; venueId: string; doneAt: string; doneByEmail: string; periodStart: string;
  reading: number | null; result: "ok" | "failed"; note: string | null; photoPath: string | null; correctsEntryId: string | null;
};
export type CheckView = {
  id: string; venueId: string; name: string; howTo: string | null; kind: CheckKind; unit: string | null; min: number | null; max: number | null;
  schedule: Schedule; weekday: number | null; dayOfMonth: number | null; everyN: number | null; startDate: string; archivedAt: string | null; templateCheckId: string | null;
  createdByEmail: string; status: CheckStatus; last: EntryView | null;
};
export type Sheet = { venueId: string; venueName: string; today: string; checks: CheckView[]; archived: CheckView[] };
export type VenueCounts = { venueId: string; venueName: string; organisationId: string | null; organisationName: string; counts: ComplianceCounts };

const CHECK_SELECT = "id, venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, archived_at, template_check_id, created_by_email";
const ENTRY_SELECT = "id, seq, check_id, venue_id, done_at, done_by_email, period_start, reading, result, note, photo_path, corrects_entry_id";
const toEntry = (e: any): EntryView => ({
  id: e.id, seq: Number(e.seq), checkId: e.check_id, venueId: e.venue_id, doneAt: e.done_at, doneByEmail: e.done_by_email, periodStart: e.period_start,
  reading: num(e.reading), result: e.result, note: e.note, photoPath: e.photo_path, correctsEntryId: e.corrects_entry_id,
});
function toCheck(c: any, mine: readonly EntryView[], today: string): CheckView {
  // "Last done" ranks corrections as the status does: a correction stands where the entry it corrects stood.
  const last = latestEntry(mine);
  return {
    id: c.id, venueId: c.venue_id, name: c.name, howTo: c.how_to, kind: c.kind, unit: c.unit, min: num(c.min_value), max: num(c.max_value),
    schedule: c.schedule, weekday: c.weekday, dayOfMonth: c.day_of_month, everyN: c.every_n, startDate: c.start_date, archivedAt: c.archived_at, templateCheckId: c.template_check_id,
    createdByEmail: c.created_by_email, status: checkStatus(scheduleOf(c), mine, today), last,
  };
}
const inVenues = <Q extends { in: (col: string, v: string[]) => Q }>(q: Q, ids: string[] | null): Q => (ids === null ? q : q.in("venue_id", ids));

/**
 * Checks for some venues (null = every venue the caller can read), then their entries. For counts (lastDone false) entries are read only from the earliest
 * period any status still needs (the previous period's start); the sheet also shows "last done", so it reads LAST_DONE_DAYS back. Grouped by check in a Map.
 */
async function checksFor(ctx: AuthContext, venueIds: string[] | null, today: string, opts: { withArchived?: boolean; lastDone?: boolean } = {}) {
  const checks = await fetchAll<any>((from, to) => {
    // Checklist items (0036) are recorded and counted on their checklist, not one by one on the sheet, Home or the bell.
    let q = inVenues(ctx.supabase.from("compliance_checks").select(CHECK_SELECT), venueIds).is("list_id", null);
    if (!opts.withArchived) q = q.is("archived_at", null);
    return q.order("id").range(from, to);
  });
  if (!checks.length) return [];
  const since = opts.lastDone ? addDays(today, -LAST_DONE_DAYS) : statusWindowStart(checks.filter((c) => !c.archived_at).map(scheduleOf), today);
  const byCheck = new Map<string, EntryView[]>();
  if (since) {
    const entries = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("compliance_entries").select(ENTRY_SELECT), venueIds).gte("period_start", since).order("seq").range(from, to));
    for (const e of entries.map(toEntry)) {
      const list = byCheck.get(e.checkId);
      if (list) list.push(e); else byCheck.set(e.checkId, [e]);
    }
  }
  return checks.map((c) => toCheck(c, byCheck.get(c.id) ?? [], today));
}

// ---- Reads ----

/** Counts per venue in scope (due today, overdue, failed, checks set up), by venue name. Head office: All Venues, a brand or one venue; staff: their own venue. */
export async function getComplianceOverviewAs(ctx: AuthContext, requested: VenueScope): Promise<{ today: string; venues: VenueCounts[] }> {
  const today = londonDate();
  const { scope } = await complianceScope(ctx, requested);
  if (!scope) return { today, venues: [] };
  const venues = await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("venues").select("id, name, organisation_id, organisations(name)").is("deleted_at", null);
    if (scope.kind === "org") q = q.eq("organisation_id", scope.id);
    if (scope.kind === "venue") q = q.eq("id", scope.id);
    return q.order("name").order("id").range(from, to);
  });
  if (!venues.length) return { today, venues: [] };
  const checks = await checksFor(ctx, scope.kind === "all" ? null : venues.map((v) => v.id as string), today);
  return {
    today,
    venues: venues.map((v) => ({
      venueId: v.id, venueName: v.name, organisationId: v.organisation_id, organisationName: one<any>(v.organisations)?.name ?? "",
      counts: summariseStatuses(checks.filter((c) => c.venueId === v.id).map((c) => c.status)),
    })),
  };
}

/** One venue's sheet: active checks with status and last entry, and its archived checks (for restoring). Staff always get their own venue's, whatever id is sent. Null when there is none to show. */
export async function getComplianceSheetAs(ctx: AuthContext, venueId: string): Promise<Sheet | null> {
  const today = londonDate();
  const { scope } = await complianceScope(ctx, { kind: "venue", id: venueId });
  if (scope?.kind !== "venue") return null;
  const { data: venue, error } = await ctx.supabase.from("venues").select("id, name").eq("id", scope.id).maybeSingle();
  if (error) throw mapInventoryError(error, "read");
  if (!venue) return null;
  const all = await checksFor(ctx, [scope.id], today, { withArchived: true, lastDone: true });
  const byName = (a: CheckView, b: CheckView) => a.name.localeCompare(b.name);
  return { venueId: venue.id, venueName: venue.name, today, checks: all.filter((c) => !c.archivedAt).sort(byName), archived: all.filter((c) => !!c.archivedAt).sort(byName) };
}

/** A check's whole history, newest first, each photo with a short-lived signed link made with the caller's own session (storage policies decide). Empty when it isn't theirs. */
export async function getComplianceHistoryAs(ctx: AuthContext, checkId: string): Promise<(EntryView & { photoUrl: string | null })[]> {
  const { scope } = await complianceScope(ctx, { kind: "all" });
  if (!scope) return [];
  // A fresh query for every page (a builder can't be reused once ordered and ranged).
  const rows = (await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("compliance_entries").select(ENTRY_SELECT).eq("check_id", checkId);
    if (scope.kind === "venue") q = q.eq("venue_id", scope.id);
    return q.order("seq", { ascending: false }).order("id").range(from, to);
  })).map(toEntry);
  const paths = [...new Set(rows.map((r) => r.photoPath).filter((p): p is string => !!p))];
  const links = new Map<string, string>();
  if (paths.length) {
    const { data, error } = await ctx.supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, PHOTO_LINK_SECONDS);
    if (error) console.error("[compliance photos]", error.message);
    for (const s of (data ?? []) as { path: string | null; signedUrl: string | null; error: string | null }[]) if (s.path && s.signedUrl && !s.error) links.set(s.path, s.signedUrl);
  }
  return rows.map((r) => ({ ...r, photoUrl: r.photoPath ? (links.get(r.photoPath) ?? null) : null }));
}

// ---- Writes: each calls one database function, which decides again. 42501 → "You can't do that at this venue.", 22023 → the database's message. ----

async function call<T = unknown>(ctx: AuthContext, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw mapInventoryError(error, "save");
  return data as T;
}
async function allow(ctx: AuthContext, action: "manageCompliance" | "completeCompliance" | "complianceTemplates") {
  if (!can(await myRole(ctx.supabase), action)) throw new Error(DENIED_MESSAGE);
}

/** Add (checkId null, at venueId) or edit a check. Venue Managers and Supervisors at their own venue; head office at any. Returns the id. */
export async function saveComplianceCheckAs(ctx: AuthContext, d: { checkId: string | null; venueId: string | null; fields: CheckFields }): Promise<string> {
  await allow(ctx, "manageCompliance");
  const { start_date, ...rest } = d.fields;
  return call<string>(ctx, "save_compliance_check", { _id: d.checkId, _venue: d.venueId, _fields: { ...rest, start_date } });
}
export async function archiveComplianceCheckAs(ctx: AuthContext, d: { checkId: string; archived: boolean }): Promise<void> {
  await allow(ctx, "manageCompliance");
  await call<void>(ctx, "archive_compliance_check", { _id: d.checkId, _archived: d.archived });
}
/** Do a check now (or correct an entry): every role at its own venue. A photo must already be uploaded under the venue's id. Returns the entry id. */
export async function completeComplianceCheckAs(ctx: AuthContext, d: { checkId: string; reading: number | null; note: string | null; photoPath: string | null; correctsEntryId?: string | null | undefined }): Promise<string> {
  await allow(ctx, "completeCompliance");
  return call<string>(ctx, "complete_compliance_check", { _check: d.checkId, _reading: d.reading, _note: d.note, _photo_path: d.photoPath, _corrects: d.correctsEntryId ?? null });
}

// ---- Brand templates: head office only ----

export type TemplateCheck = { id: string; name: string; howTo: string | null; kind: CheckKind; unit: string | null; min: number | null; max: number | null; schedule: Schedule; weekday: number | null; dayOfMonth: number | null; everyN: number | null };
export type Template = { id: string; organisationId: string; organisationName: string; name: string; checks: TemplateCheck[] };
export type AddResult = { venueId: string; venueName: string; added: number; skipped: string[] };

export async function getComplianceTemplatesAs(ctx: AuthContext): Promise<Template[]> {
  await allow(ctx, "complianceTemplates");
  const rows = await fetchAll<any>((from, to) => ctx.supabase.from("compliance_templates")
    .select("id, organisation_id, name, organisations(name), compliance_template_checks(id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n)")
    .order("name").order("id").range(from, to));
  return rows.map((t) => ({
    id: t.id, organisationId: t.organisation_id, organisationName: one<any>(t.organisations)?.name ?? "", name: t.name,
    checks: ((t.compliance_template_checks ?? []) as any[])
      .map((c): TemplateCheck => ({ id: c.id, name: c.name, howTo: c.how_to, kind: c.kind, unit: c.unit, min: num(c.min_value), max: num(c.max_value), schedule: c.schedule, weekday: c.weekday, dayOfMonth: c.day_of_month, everyN: c.every_n }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
}
export async function saveComplianceTemplateAs(ctx: AuthContext, d: { templateId: string | null; organisationId: string | null; name: string }): Promise<string> {
  await allow(ctx, "complianceTemplates");
  return call<string>(ctx, "save_compliance_template", { _id: d.templateId, _org: d.organisationId, _name: d.name });
}
export async function deleteComplianceTemplateAs(ctx: AuthContext, d: { templateId: string }): Promise<void> {
  await allow(ctx, "complianceTemplates");
  await call<void>(ctx, "delete_compliance_template", { _id: d.templateId });
}
export async function saveTemplateCheckAs(ctx: AuthContext, d: { checkId: string | null; templateId: string | null; fields: CheckFields }): Promise<string> {
  await allow(ctx, "complianceTemplates");
  const { start_date: _s, ...fields } = d.fields;
  return call<string>(ctx, "save_compliance_template_check", { _id: d.checkId, _template: d.templateId, _fields: fields });
}
export async function deleteTemplateCheckAs(ctx: AuthContext, d: { checkId: string }): Promise<void> {
  await allow(ctx, "complianceTemplates");
  await call<void>(ctx, "delete_compliance_template_check", { _id: d.checkId });
}
/** Copies a template's checks onto venues of its brand; names already active at a venue are skipped. One result per venue. */
export async function addTemplateToVenuesAs(ctx: AuthContext, d: { templateId: string; venueIds: string[] }): Promise<AddResult[]> {
  await allow(ctx, "complianceTemplates");
  const rows = await call<any[]>(ctx, "add_template_to_venues", { _template: d.templateId, _venues: d.venueIds });
  return (rows ?? []).map((r) => ({ venueId: r.venue_id, venueName: r.venue_name, added: Number(r.added), skipped: r.skipped ?? [] }));
}
