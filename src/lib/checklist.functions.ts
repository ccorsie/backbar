import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { cleanInitials } from "./checklist";
import { isDate, validateCheckFields } from "./compliance";
import { id, optNum, optText } from "./inventory";

// Thin wrappers for checklists (migration 0036): validate the input, then hand the verified session to checklist.server.ts. Venue and role are never taken
// from the browser; everyone but head office is limited to their own venue, and the database decides every write again.

const server = () => import("./checklist.server");
const bool = (v: unknown) => {
  if (typeof v !== "boolean") throw new Error("Invalid choice.");
  return v;
};
const optDate = (v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  if (!isDate(v)) throw new Error("Choose a date.");
  return v;
};
const position = (v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100000) throw new Error("Position must be 0 to 100000.");
  return v;
};
const weekdays = (v: unknown): number[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 7 || v.some((d) => typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 6)) throw new Error("Optional days are Sunday to Saturday.");
  return [...new Set(v as number[])].sort();
};
const listFields = (d: { fields?: Record<string, unknown> } | undefined) => {
  const fields = validateCheckFields({ ...d?.fields, startDate: undefined }, { requireStart: false });
  if (fields.schedule !== "daily" && fields.schedule !== "weekly") throw new Error("A checklist item is daily or weekly.");
  return fields;
};

// ---- Reads ----
export const getVenueChecklists = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getVenueChecklistsAs(context, data.venueId));
export const getChecklist = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { listId: string; date?: string | null }) => ({ listId: id(d?.listId, "checklist"), date: optDate(d?.date) }))
  .handler(async ({ data, context }) => (await server()).getChecklistAs(context, data));
export const getChecklistHistory = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { listId: string }) => ({ listId: id(d?.listId, "checklist") }))
  .handler(async ({ data, context }) => (await server()).getChecklistHistoryAs(context, data.listId));

// ---- Recording and signing ----
export const recordChecklistItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId: string; reading?: number | null; initials?: string | null; note?: string | null; cleared: boolean }) => ({
    checkId: id(d?.checkId, "item"), reading: optNum(d?.reading, "Temperature"), initials: cleanInitials(d?.initials), note: optText(d?.note, "Note", 1000), cleared: bool(d?.cleared),
  }))
  .handler(async ({ data, context }) => (await server()).recordChecklistItemAs(context, data));
export const staffSignChecklist = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { listId: string; issues?: string | null }) => ({ listId: id(d?.listId, "checklist"), issues: optText(d?.issues, "Shortages and issues", 2000) }))
  .handler(async ({ data, context }) => (await server()).staffSignChecklistAs(context, data));
export const managerSignChecklist = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string }) => ({ submissionId: id(d?.submissionId, "checklist") }))
  .handler(async ({ data, context }) => (await server()).managerSignChecklistAs(context, data));

// ---- Setting up ----
export const addChecklistItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { listId: string; fields: Record<string, unknown>; section?: string | null; position?: number | null; optionalWeekdays?: number[] }) => ({
    listId: id(d?.listId, "checklist"), fields: listFields(d), section: optText(d?.section, "Section", 200), position: position(d?.position), optionalWeekdays: weekdays(d?.optionalWeekdays),
  }))
  .handler(async ({ data, context }) => (await server()).addChecklistItemAs(context, data));
export const placeChecklistItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId: string; section?: string | null; position?: number | null; optionalWeekdays?: number[] }) => ({
    checkId: id(d?.checkId, "item"), section: optText(d?.section, "Section", 200), position: position(d?.position), optionalWeekdays: weekdays(d?.optionalWeekdays),
  }))
  .handler(async ({ data, context }) => (await server()).placeChecklistItemAs(context, data));
export const archiveChecklist = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { listId: string }) => ({ listId: id(d?.listId, "checklist") }))
  .handler(async ({ data, context }) => (await server()).archiveChecklistAs(context, data));
export const enableChecklist = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { templateId: string; venueId: string }) => ({ templateId: id(d?.templateId, "template"), venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).enableChecklistAs(context, data));
