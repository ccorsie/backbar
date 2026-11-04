import type { ReactNode } from "react";
import { can, type Role } from "@/lib/permissions";

export const PURCHASING_REFUSAL = "Purchasing is for Supervisors, Venue Managers and the Super Admin.";

/** The purchasing pages' guard: Bartenders and Viewers get a plain refusal and nothing below it mounts, so no purchasing read is even asked for (the server refuses them too). */
export function PurchasingGate({ role, children }: { role: Role; children: ReactNode }) {
  if (!can(role, "placeOrders")) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">{PURCHASING_REFUSAL}</p></main>;
  return <>{children}</>;
}

export const NoVenue = () => <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;

/** When an order was started, sent or received, in UK style. */
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
