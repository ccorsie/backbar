import { describe, expect, it } from "vitest";
import { moreToSip, sipCategory, type SipSource } from "@/lib/more-to-sip";

const row = (name: string, o: Partial<SipSource> = {}): SipSource =>
  ({ name, category: "Beer & Cider", onMoreToSip: true, sellPrice: null, qty: 5, minQty: null, removedAt: null, ...o });

describe("More to Sip", () => {
  it("lists ticked items the venue has: In stock or Running low, the Stock page's rule", () => {
    const g = moreToSip([row("Peroni", { qty: 12 }), row("Asahi", { qty: 1, minQty: 6 })]);
    expect(g).toEqual([{ category: "Beer & Cider", items: [{ name: "Asahi", price: null }, { name: "Peroni", price: null }] }]);
  });
  it("leaves out Out of stock, Not counted, removed and unticked items", () => {
    expect(moreToSip([
      row("Out", { qty: 0 }), row("Uncounted", { qty: null }), row("Removed", { removedAt: "2026-11-08T10:00:00Z" }), row("Lime Juice", { onMoreToSip: false, category: "Juices" }),
    ])).toEqual([]);
  });
  it("uses the selling price when one is set, never a guess", () => {
    const g = moreToSip([row("Peroni", { sellPrice: 5.5 }), row("Asahi")]);
    expect(g[0]!.items).toEqual([{ name: "Asahi", price: null }, { name: "Peroni", price: 5.5 }]);
  });
  it("groups by category in name order and gives nothing but names and prices", () => {
    const g = moreToSip([row("Diet Coke", { category: "Mixers" }), row("Pinotage", { category: "Wine / Red" }), row("Peroni"), row("Water", { category: null })]);
    expect(g.map((x) => x.category)).toEqual(["Beer & Cider", "Mixers", "Other", "Wine · Red"]);
    expect(JSON.stringify(g)).not.toMatch(/qty|min|5/);
  });
  it("lists a name once", () => {
    expect(moreToSip([row("Peroni"), row("peroni ")])[0]!.items).toHaveLength(1);
  });
  it("turns a sub-category into a heading", () => {
    expect(sipCategory("Wine / Sparkling")).toBe("Wine · Sparkling");
    expect(sipCategory("  ")).toBe("Other");
  });
});
