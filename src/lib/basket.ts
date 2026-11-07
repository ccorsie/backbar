import type { BasketLine } from "./venue";

/** Each user's draft basket lives in this browser only, under their own key. Head office keeps one per venue it sends for (venueId). */
export const basketKey = (userId: string, venueId?: string) => (venueId ? `backbar-basket-${userId}-${venueId}` : `backbar-basket-${userId}`);

/** One more of an item: a new line at 1, or +1 on the matching line, never above 999. */
export function addLine(lines: readonly BasketLine[], kind: BasketLine["kind"], id: string): BasketLine[] {
  return lines.some((l) => l.kind === kind && l.id === id)
    ? lines.map((l) => (l.kind === kind && l.id === id ? { ...l, qty: Math.min(999, l.qty + 1) } : l))
    : [...lines, { kind, id, qty: 1 }];
}

/** Add one of an item to the saved basket from another page; keeps the basket's notes and client key. venueId: head office's basket for that venue. Returns the item's new quantity. */
export function addToSavedBasket(userId: string, kind: BasketLine["kind"], id: string, venueId?: string): number {
  let saved: { lines?: BasketLine[]; notes?: string; key?: string } = {};
  try { saved = JSON.parse(localStorage.getItem(basketKey(userId, venueId)) || "{}"); } catch {}
  const lines = addLine(saved.lines ?? [], kind, id);
  try { localStorage.setItem(basketKey(userId, venueId), JSON.stringify({ ...saved, lines })); } catch {}
  return lines.find((l) => l.kind === kind && l.id === id)!.qty;
}
