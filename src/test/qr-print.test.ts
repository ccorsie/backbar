import { describe, expect, it, vi } from "vitest";
import { printVenueQr } from "@/lib/qr-print";

describe("safe QR printing", () => {
  it.each([
    "The UK Bar",
    "Bar & Grill <London> \"Night\"",
    "</title><script>window.opener.alert('xss')</script>",
    '<img src=x onerror="alert(1)">',
    '\" onload=\"alert(1)\" data-x=\"',
  ])("treats %s as text and still prints the loaded QR", (name) => {
    const doc = document.implementation.createHTMLDocument();
    const popup = { document: doc, opener: window, focus: vi.fn(), print: vi.fn() };
    const png = "data:image/png;base64,aGVsbG8=";
    expect(printVenueQr(name, png, "https://bar.example/m/token", () => popup as unknown as Window)).toBe(true);
    expect(doc.title).toBe(`${name} menu QR`);
    expect(doc.querySelector("h1")?.textContent).toBe(name);
    expect(doc.querySelectorAll("script,[onerror],[onload]")).toHaveLength(0);
    expect(doc.querySelectorAll("img")).toHaveLength(1);
    expect(popup.opener).toBeNull();
    const image = doc.querySelector("img");
    expect(image?.src).toBe(png);
    expect(popup.print).not.toHaveBeenCalled();
    image?.dispatchEvent(new Event("load"));
    expect(popup.print).toHaveBeenCalledTimes(1);
  });
  it("handles blocked popups and rejects executable image sources", () => {
    expect(printVenueQr("Bar", "data:image/png;base64,YQ==", "https://bar.example", () => null)).toBe(false);
    const open = vi.fn();
    expect(printVenueQr("Bar", "javascript:alert(1)", "https://bar.example", open)).toBe(false);
    expect(printVenueQr("Bar", "data:image/png;base64,YQ==", "javascript:alert(1)", open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});