import type { Cocktail } from "./cocktails";
import { CLASSICS } from "./prices";
import { placementsAt, type MenuVenue } from "./venue-menu";

// Classics requests (migration 0044): a Venue Manager or Supervisor asks for a drink from the bar's cocktail list to go on their own venue's Classics
// menu; head office approves or rejects. Approval is the venue's own edit (venues.menu_added), so nothing else changes. Pure: no database, no browser.

export type ClassicsStatus = "pending" | "approved" | "rejected";
export const classicsStatusLabel: Record<ClassicsStatus, string> = { pending: "Waiting for head office", approved: "Approved", rejected: "Rejected" };

export type ClassicsRequest = {
  id: string;
  venueId: string;
  venueName: string;
  cocktailId: string;
  /** The drink's name when it was asked for, kept even if it's later renamed or deleted. */
  cocktailName: string;
  /** False once the drink has been deleted from the bar's cocktail list: the request stays as a record and can only be rejected. */
  inList: boolean;
  note: string | null;
  status: ClassicsStatus;
  requesterEmail: string;
  requesterRole: string;
  createdAt: string;
  reviewerEmail: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
};

type Placed = Pick<Cocktail, "id" | "tags" | "section" | "menus" | "brands">;

/** Whether the drink is already listed on Classics at this venue (the bar's assignments plus the venue's own edits). */
export const onClassicsAt = (c: Placed, v: MenuVenue) => placementsAt(c, v).includes(CLASSICS);

/** Why a drink can't be requested for this venue's Classics, or null when it can. The server and the database check again. */
export function classicsRequestBlock(c: Placed, v: MenuVenue, requests: readonly Pick<ClassicsRequest, "cocktailId" | "status">[]): string | null {
  if (!v.menus.includes(CLASSICS)) return "Your venue doesn't have the Classics menu switched on. Ask head office.";
  if (onClassicsAt(c, v)) return "Already on your Classics menu.";
  if (requests.some((r) => r.cocktailId === c.id && r.status === "pending")) return "Already requested: waiting for head office.";
  return null;
}

/** Pending first (oldest first, so the longest wait is on top), then decided ones newest first. */
export function sortClassicsRequests<T extends Pick<ClassicsRequest, "status" | "createdAt" | "reviewedAt">>(rows: readonly T[]): T[] {
  const pending = rows.filter((r) => r.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const done = rows.filter((r) => r.status !== "pending").sort((a, b) => (b.reviewedAt ?? b.createdAt).localeCompare(a.reviewedAt ?? a.createdAt));
  return [...pending, ...done];
}
