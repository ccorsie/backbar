import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The signed link for a stored photo: undefined while signing, null when there's none or it couldn't be signed.
const h = vi.hoisted(() => ({ signed: null as string | null | undefined }));
vi.mock("@/lib/images", () => ({ useCocktailImage: () => h.signed }));

import { CocktailImage } from "@/components/CocktailImage";

const drink = { name: "Negroni", image: undefined as string | undefined };

describe("CocktailImage on the menus (placeholder off)", () => {
  beforeEach(() => { h.signed = null; });

  it("shows the photo in its frame when the drink has one", () => {
    const { container } = render(<CocktailImage c={drink} src="https://x/negroni.webp" placeholder={false} className="h-24 w-24" />);
    expect(screen.getByRole("img", { name: "Negroni" })).toHaveAttribute("src", "https://x/negroni.webp");
    expect(container.firstElementChild).toHaveClass("h-24", "w-24");
  });

  it("renders nothing at all without a photo: no frame, no placeholder", () => {
    const { container } = render(<CocktailImage c={drink} src={null} placeholder={false} className="h-24 w-24" />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByLabelText("No photo")).not.toBeInTheDocument();
  });

  it("drops the frame when the photo fails to load", () => {
    const { container } = render(<CocktailImage c={drink} src="https://x/broken.webp" placeholder={false} />);
    fireEvent.error(screen.getByRole("img"));
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps an empty frame (no icon) only while a stored photo is being signed, then shows it or drops the frame", () => {
    h.signed = undefined;
    const stored = { name: "Negroni", image: "cocktails/negroni.webp" };
    const { container, rerender } = render(<CocktailImage c={stored} placeholder={false} className="aspect-square" />);
    expect(container.firstElementChild).toHaveClass("aspect-square");
    expect(screen.queryByLabelText("No photo")).not.toBeInTheDocument();
    h.signed = "https://x/signed.webp";
    rerender(<CocktailImage c={stored} placeholder={false} className="aspect-square" />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://x/signed.webp");
    h.signed = null;
    rerender(<CocktailImage c={stored} placeholder={false} className="aspect-square" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("CocktailImage in the editors (placeholder on, as before)", () => {
  it("still shows the glass placeholder as the upload slot", () => {
    render(<CocktailImage c={drink} src={null} className="h-28 w-28" />);
    expect(screen.getByLabelText("No photo")).toBeInTheDocument();
  });
});
