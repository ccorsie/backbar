import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VenuePicker } from "@/components/VenuePicker";

// cmdk and Radix popovers need these in jsdom.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
Element.prototype.scrollIntoView ??= () => {};

const orgs = [{ id: "o1", name: "Six by Nico" }, { id: "o2", name: "Somewhere" }];
const venues = [{ id: "v1", name: "Six by Nico Aberdeen", organisationId: "o1" }, { id: "v2", name: "Six by Nico Leeds", organisationId: "o1" }, { id: "v3", name: "Somewhere Bar", organisationId: "o2" }];

describe("VenuePicker", () => {
  it("lists All Venues, brands and venues, filters by typed text and reports the choice", () => {
    const onChange = vi.fn();
    render(<VenuePicker value={{ kind: "all" }} onChange={onChange} orgs={orgs} venues={venues} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Venue" }));
    expect(screen.getByText("All Six by Nico")).toBeInTheDocument();
    expect(screen.getAllByText("All Venues").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText("Find a venue or brand…"), { target: { value: "leeds" } });
    expect(screen.queryByText("Six by Nico Aberdeen")).not.toBeInTheDocument();
    expect(screen.queryByText("Somewhere Bar")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Six by Nico Leeds"));
    expect(onChange).toHaveBeenCalledWith({ kind: "venue", id: "v2" });
  });
});
