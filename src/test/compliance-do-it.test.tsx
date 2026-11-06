import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComplianceDoIt, type DoItCheck } from "@/components/ComplianceDoIt";

// Do it validation: a reading is required, out of range needs a note, a tick is one tap, and a save error stays on screen.
const fridge: DoItCheck = { id: "c1", name: "Fridge 1", howTo: "Probe the middle shelf", kind: "reading", unit: "°C", min: 0, max: 5 };
const floor: DoItCheck = { id: "c2", name: "Floor clean", howTo: null, kind: "tick", unit: null, min: null, max: null };
const show = (check: DoItCheck, onSubmit = vi.fn(async () => {})) => {
  render(<ComplianceDoIt check={check} onClose={() => {}} onSubmit={onSubmit} />);
  return onSubmit;
};

describe("Do it", () => {
  it("shows the range and needs a reading", async () => {
    const submit = show(fridge);
    expect(screen.getByText("Should be 0 to 5 °C")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the reading.");
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "cold" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the reading as a number.");
    for (const odd of ["0x10", "1e3"]) {
      fireEvent.change(screen.getByLabelText("Reading"), { target: { value: odd } });
      fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Enter the reading as a number.");
    }
    expect(submit).not.toHaveBeenCalled();
  });
  it("lets you choose a photo from the gallery or the camera (no capture-only input), JPG, PNG or WebP", () => {
    show(floor);
    const input = screen.getByLabelText("Photo");
    expect(input).not.toHaveAttribute("capture");
    expect(input).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  });
  it("an in-range reading saves with no note", async () => {
    const submit = show(fridge);
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "3.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ reading: 3.5, note: null, photo: null }));
  });
  it("out of range warns and needs a note before it saves", async () => {
    const submit = show(fridge);
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "9" } });
    expect(screen.getByText("Out of range: say what you did in the note.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That's out of range. Add a note saying what you did.");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "  Moved stock to fridge 2 " } });
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ reading: 9, note: "Moved stock to fridge 2", photo: null }));
  });
  it("a tick is one tap", async () => {
    const submit = show(floor);
    expect(screen.queryByLabelText("Reading")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ reading: null, note: null, photo: null }));
  });
  it("keeps the dialog open with the server's message when saving fails", async () => {
    show(floor, vi.fn(async () => { throw new Error("You can't do that at this venue."); }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You can't do that at this venue.");
    expect(screen.getByRole("button", { name: "Done" })).not.toBeDisabled();
  });
});
