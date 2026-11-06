import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { cleanName, validateCheckFields } from "./compliance";
import { id, optNum, optText, parseScope } from "./inventory";

// Thin wrappers: validate the input, then hand the verified session to compliance.server.ts. Venue and role are never taken from the browser:
// a scope or venue id only asks, and everyone but head office is limited to their own venue. The database decides every write again.

const server = () => import("./compliance.server");
const optId = (v: unknown, what: string) => (v === undefined || v === null || v === "" ? null : id(v, what));
const bool = (v: unknown) => {
  if (typeof v !== "boolean") throw new Error("Invalid choice.");
  return v;
};

// ---- Reads ----
/** scope is the `venue` search param: all, org:<id> or venue:<id>. */
export const getComplianceOverview = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { scope?: string }) => ({ scope: parseScope(typeof d?.scope === "string" ? d.scope : undefined) }))
  .handler(async ({ data, context }) => (await server()).getComplianceOverviewAs(context, data.scope));
export const getComplianceSheet = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getComplianceSheetAs(context, data.venueId));
export const getComplianceHistory = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { checkId: string }) => ({ checkId: id(d?.checkId, "check") }))
  .handler(async ({ data, context }) => (await server()).getComplianceHistoryAs(context, data.checkId));

// ---- Checks ----
export const saveComplianceCheck = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId?: string | null; venueId?: string | null; fields: Record<string, unknown> }) => ({ checkId: optId(d?.checkId, "check"), venueId: optId(d?.venueId, "venue"), fields: validateCheckFields(d?.fields) }))
  .handler(async ({ data, context }) => (await server()).saveComplianceCheckAs(context, data));
export const archiveComplianceCheck = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId: string; archived: boolean }) => ({ checkId: id(d?.checkId, "check"), archived: bool(d?.archived) }))
  .handler(async ({ data, context }) => (await server()).archiveComplianceCheckAs(context, data));
export const completeComplianceCheck = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId: string; reading?: number | null; note?: string | null; photoPath?: string | null; correctsEntryId?: string | null }) => ({
    checkId: id(d?.checkId, "check"), reading: optNum(d?.reading, "Reading"), note: optText(d?.note, "Note", 1000), photoPath: optText(d?.photoPath, "Photo", 300), correctsEntryId: optId(d?.correctsEntryId, "entry"),
  }))
  .handler(async ({ data, context }) => (await server()).completeComplianceCheckAs(context, data));

// ---- Brand templates (head office) ----
export const getComplianceTemplates = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).getComplianceTemplatesAs(context));
export const saveComplianceTemplate = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { templateId?: string | null; organisationId?: string | null; name: string }) => ({ templateId: optId(d?.templateId, "template"), organisationId: optId(d?.organisationId, "brand"), name: cleanName(d?.name) }))
  .handler(async ({ data, context }) => (await server()).saveComplianceTemplateAs(context, data));
export const deleteComplianceTemplate = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { templateId: string }) => ({ templateId: id(d?.templateId, "template") }))
  .handler(async ({ data, context }) => (await server()).deleteComplianceTemplateAs(context, data));
export const saveTemplateCheck = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { checkId?: string | null; templateId?: string | null; fields: Record<string, unknown> }) => ({ checkId: optId(d?.checkId, "check"), templateId: optId(d?.templateId, "template"), fields: validateCheckFields(d?.fields, { requireStart: false }) }))
  .handler(async ({ data, context }) => (await server()).saveTemplateCheckAs(context, data));
export const deleteTemplateCheck = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { checkId: string }) => ({ checkId: id(d?.checkId, "check") }))
  .handler(async ({ data, context }) => (await server()).deleteTemplateCheckAs(context, data));
export const addTemplateToVenues = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { templateId: string; venueIds: string[] }) => {
    if (!Array.isArray(d?.venueIds) || d.venueIds.length === 0 || d.venueIds.length > 500) throw new Error("Choose 1 to 500 venues.");
    return { templateId: id(d.templateId, "template"), venueIds: d.venueIds.map((v) => id(v, "venue")) };
  })
  .handler(async ({ data, context }) => (await server()).addTemplateToVenuesAs(context, data));
