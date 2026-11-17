import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Wine } from "@/lib/wines";

vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}));

import { WineCheatSheet, WineCourseCard, WineCourseList } from "@/components/WineCourses";

// As a venue receives them (signImages): the storage path swapped for a signed link, so nothing is signed in the test.
const xmas = (
  JSON.parse(readFileSync("supabase/seed/six-by-nico-christmas-carol-wines.json", "utf8")) as {
    wines: Wine[];
  }
).wines.map((w) => ({ ...w, image: undefined, imageUrl: `https://signed.test/${w.image}` }));
const amm = (
  JSON.parse(readFileSync("supabase/seed/six-by-nico-wines.json", "utf8")) as { wines: Wine[] }
).wines;
const byName = (n: string) => xmas.find((w) => w.name === n)!;

describe("WineCourseCard", () => {
  it("shows the summary and At table first, with the details folded in labelled 44px rows", () => {
    const w = byName("Fiano 'Corridore'");
    render(<WineCourseCard wine={w} pairing={w.pairings[0]!} here={true} />);
    expect(screen.getByText("Your venue")).toBeTruthy();
    expect(screen.getByText(/^fresh, aromatic Campanian white/)).toBeTruthy();
    const quote = screen.getByText(/This is a fresh and aromatic white from Campania/);
    expect(quote.tagName).toBe("BLOCKQUOTE");
    const triggers = screen.getAllByRole("button");
    expect(triggers.map((b) => b.textContent)).toEqual([
      "Where",
      "Who",
      "Grape",
      "How it's made",
      "Taste",
      "Why it matches",
    ]);
    for (const b of triggers) expect(b.className).toContain("min-h-11");
    expect(screen.queryByText("Ling brings delicate roasted fish flavour.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Why it matches" }));
    const bullets = screen.getByText("Ling brings delicate roasted fish flavour.").closest("ul")!;
    expect(within(bullets).getAllByRole("listitem")).toHaveLength(3);
  });
  it("keeps another site's wine secondary: marked, At table folded away", () => {
    const w = byName("White Zinfandel");
    render(<WineCourseCard wine={w} pairing={w.pairings[0]!} here={false} />);
    expect(screen.getByText("Other sites")).toBeTruthy();
    expect(screen.getByText("Edinburgh, Merchant City, Aberdeen")).toBeTruthy();
    expect(screen.queryByText(/This is a bright and fruity Californian/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "At table" }));
    expect(screen.getByText(/This is a bright and fruity Californian/)).toBeTruthy();
  });
  it("shows only what a wine has: an AMM wine gets its locations and no empty sections", () => {
    const w = amm.find((x) => x.name === "Cava")!;
    const { container } = render(<WineCourseCard wine={w} pairing={w.pairings[0]!} />);
    expect(screen.getByText("Edinburgh, Merchant City")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(container.querySelector("blockquote")).toBeNull();
  });
});

describe("WineCourseList", () => {
  it("groups by course with the full dish, the viewer's wine first", () => {
    render(<WineCourseList wines={xmas} location="Fitzrovia" />);
    const course3 = screen.getByRole("region", {
      name: "Chicken Liver Parfait, Cherry, Amaretto, Toasted Almond Crème & Chervil",
    });
    expect(within(course3).getByText("Course 3")).toBeTruthy();
    const names = within(course3)
      .getAllByRole("heading", { level: 3 })
      .filter((h) => h.querySelector("a"))
      .map((h) => h.textContent);
    expect(names).toEqual(["Beaujolais AOP", "White Zinfandel", "Zweigelt 'Haus & Hof'"]);
    expect(within(course3).getAllByText("Your venue")).toHaveLength(1);
    expect(
      screen
        .getAllByRole("region")
        .filter((r) => r.getAttribute("aria-labelledby")?.startsWith("course-"))
        .map((r) => r.querySelector("header .label")!.textContent),
    ).toEqual(["Course 2", "Course 3", "Course 4", "Course 5", "Course 6"]);
  });
});

describe("bottle photos", () => {
  it("shows the whole bottle on a card, uncropped", () => {
    const w = byName("Murets de Mez");
    render(<WineCourseCard wine={w} pairing={w.pairings[0]!} />);
    const img = screen.getByRole("img", { name: "Murets de Mez" }) as HTMLImageElement;
    expect(img.src).toBe("https://signed.test/wines/sbn-wine-murets-de-mez-les-marmandais.webp");
    expect(img.className).toContain("object-contain");
  });
  it("a wine without a photo gets no photo space and no placeholder", () => {
    const w = amm.find((x) => x.name === "Cava")!;
    const { container } = render(<WineCourseCard wine={w} pairing={w.pairings[0]!} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByLabelText("No photo")).toBeNull();
    expect(container.querySelector("article")!.className).not.toContain("grid-cols");
  });
});

describe("WineCheatSheet", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  it("lists the 8 wines in course order with thumbnail, bold name and producer, and the pack's summary", () => {
    render(<WineCheatSheet wines={xmas} />);
    const items = within(
      screen.getByRole("region", { name: "Quick wine cheat sheet" }),
    ).getAllByRole("listitem");
    expect(items).toHaveLength(8);
    expect(items.map((li) => li.querySelector("strong")!.textContent)).toEqual([
      "Gavi DOCG 'Aureliana', Vite Colte",
      "White Zinfandel, Stallion's Leap",
      "Zweigelt 'Haus & Hof', Hannes Reeh",
      "Beaujolais AOP, Calvet",
      "Fiano 'Corridore', I Favati",
      "Murets de Mez, Les Marmandais!",
      "Lambrusco Dolce, Medici Ermete",
      "Brachetto d'Acqui 'Il Furetto', Vite Colte",
    ]);
    expect(items[0]!.querySelector("img")!.getAttribute("alt")).toBe("Gavi DOCG 'Aureliana'");
    expect(items[1]!.textContent).toContain(
      "bright, fruity Californian rosé with sweet red-fruit character",
    );
  });
  it("is folded on a phone behind Show cheat sheet, but stays in the page for iPad's open view", () => {
    render(<WineCheatSheet wines={xmas} />);
    const toggle = screen.getByRole("button", { name: /Show cheat sheet/ });
    expect(toggle.className).toContain("min-h-11");
    expect(toggle.className).toContain("md:hidden");
    const list = screen.getByRole("list", { hidden: true }).parentElement!;
    expect(list.getAttribute("data-state")).toBe("closed");
    expect(list.className).toContain("md:data-[state=closed]:block");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: /Hide cheat sheet/ })).toBeTruthy();
  });
  it("each entry jumps to that wine's card in the course list", () => {
    const { container } = render(<WineCourseList wines={xmas} location="Leeds" />);
    const links = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        "section[aria-labelledby=wine-cheat-sheet] a",
      ),
    ];
    expect(links).toHaveLength(8);
    for (const a of links) {
      const card = container.querySelector(a.getAttribute("href")!)!;
      expect(card.tagName).toBe("ARTICLE");
      expect(card.querySelector("h3")!.textContent).toBe(
        a.querySelector("strong")!.textContent!.split(", ")[0],
      );
    }
    fireEvent.click(links[3]!);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});
