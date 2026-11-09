import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Favourite } from "@/lib/favourites";
import type { FavouritesPage } from "@/lib/favourites.server";

const h = vi.hoisted(() => ({
  role: "user_admin",
  page: { headOffice: true, venues: [] } as FavouritesPage,
  submit: vi.fn(async () => "new"),
  add: vi.fn(async () => "added"),
  setPhoto: vi.fn(async (_: unknown): Promise<string | null> => null),
  edit: vi.fn(async (_: unknown) => undefined),
  del: vi.fn(async (_: unknown) => undefined),
  upload: vi.fn(async (_f: File, folder: string) => `${folder}/new-photo.webp`),
  remove: vi.fn(async (_p?: string) => undefined),
  review: vi.fn(async () => undefined),
  success: vi.fn(),
  ping: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/favourites.functions", () => ({ getFavourites: "list", submitFavourite: "submit", reviewFavourite: "review", addFavourite: "add", setFavouritePhoto: "photo", editFavourite: "edit", removeFavourite: "del" }));
vi.mock("@/lib/images", () => ({ uploadCocktailImage: h.upload, deleteCocktailImage: h.remove, MAX_UPLOAD_MB: 10 }));
vi.mock("@/components/CocktailImage", () => ({ CocktailImage: ({ c, src }: { c: { name: string; image?: string }; src?: string | null }) => <div data-testid={`photo-${c.name}`}>{src === undefined ? c.image ?? "no photo" : src ?? "no photo"}</div> }));
vi.mock("@tanstack/react-start", async (real) => ({
  ...(await real<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: string) => (fn === "list" ? async () => h.page : fn === "submit" ? h.submit : fn === "add" ? h.add : fn === "photo" ? h.setPhoto : fn === "edit" ? h.edit : fn === "del" ? h.del : h.review),
}));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => ({ role: h.role }) }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: h.success, error: vi.fn() }) }));
vi.mock("@/lib/live", () => ({ announceBarChange: h.ping }));
// Head office's own bar: the cocktail list the "Start from" choice copies from.
const negroni = vi.hoisted(() => ({ id: "negroni", name: "Negroni", glass: "Rocks", method: "Stir", tags: [], garnish: "Orange peel", steps: "Stir", section: "Classics", ingredients: [{ name: "Gin", amount: 30, unit: "ml" }, { name: "Campari", amount: 30, unit: "ml" }] }));
vi.mock("@/lib/store", async (real) => {
  const m = await real<typeof import("@/lib/store")>();
  return { ...m, useStore: () => ({ ...m.initialState, cocktails: [negroni], ingredients: [] }) };
});

import { Route } from "@/routes/_authenticated/favourites";

const Page = (Route as unknown as { component: ComponentType }).component;
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>);
const recipe = { glass: "Coupe", method: "Shake", garnish: "Lemon twist", steps: "Shake hard", ingredients: [{ name: "Gin", amount: 50, unit: "ml" as const }] };
const fav = (p: Partial<Favourite>): Favourite => ({
  id: "f1", venueId: "abz", venueName: "Six by Nico Aberdeen", name: "Bramble Twist", createdBy: "Sam", createdByTitle: "Head Bartender", recipe, note: "Our best seller", status: "pending",
  requesterEmail: "manager@sbn.test", requesterRole: "venue_manager", createdAt: "2026-11-09T10:00:00Z", reviewerEmail: null, reviewedAt: null, reviewNote: null, addedDirectly: false, photoPath: null, updatedAt: null, updaterEmail: null, removedAt: null, removerEmail: null, ...p,
});
const abz = { id: "abz", name: "Six by Nico Aberdeen" };
const sw = { id: "sw", name: "Somewhere Byres Road" };

describe("Bartenders' Favourites for head office", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = "user_admin";
    h.page = { headOffice: true, venues: [
      { venue: abz, rows: [fav({}), fav({ id: "f2", name: "Old Pal Remix", status: "approved", reviewedAt: "2026-11-08T10:00:00Z", reviewerEmail: "hq@sbn.test" }), fav({ id: "f3", name: "Nope", status: "rejected", reviewedAt: "2026-11-07T10:00:00Z", reviewNote: "Too sweet" }),
        fav({ id: "f4", name: "HQ Special", status: "approved", addedDirectly: true, requesterEmail: "hq@sbn.test", requesterRole: "user_admin", reviewedAt: "2026-11-09T09:00:00Z", reviewerEmail: "hq@sbn.test" })] },
      { venue: sw, rows: [] },
    ] };
  });

  it("lists each venue's submissions under it with details, requester and status, keeping decided ones", async () => {
    wrap();
    const section = await screen.findByRole("region", { name: "Six by Nico Aberdeen" });
    const s = within(section);
    expect(s.getByText("Bramble Twist")).toBeInTheDocument();
    expect(s.getAllByText("Created by Sam · Head Bartender").length).toBeGreaterThan(0);
    expect(s.getAllByText(/Submitted by manager@sbn.test \(Venue Manager\)/).length).toBe(3);
    expect(s.getByText(/Added by head office: hq@sbn.test \(User Admin\)/)).toBeInTheDocument();
    expect(s.getAllByText("Gin").length).toBeGreaterThan(0);
    expect(s.getByText("Old Pal Remix")).toBeInTheDocument();
    expect(s.getByText(/Rejected by head office.*Too sweet/)).toBeInTheDocument();
    // Venues with nothing submitted are hidden until the box is unticked.
    expect(screen.queryByRole("region", { name: "Somewhere Byres Road" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Only venues with favourites"));
    expect(within(screen.getByRole("region", { name: "Somewhere Byres Road" })).getByText("No favourites yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Submit a cocktail" })).not.toBeInTheDocument();
  });

  it("approves a waiting one onto that venue's Classics", async () => {
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.review).toHaveBeenCalledWith({ data: { submissionId: "f1", approve: true } }));
    expect(h.success).toHaveBeenCalledWith("Bramble Twist is in Six by Nico Aberdeen's Bartenders' Favourites", { description: "Only that venue's page and QR menu show it." });
    expect(h.ping).toHaveBeenCalled();
  });

  it("rejects with a note; decided ones have no buttons", async () => {
    wrap();
    fireEvent.change(await screen.findByLabelText("Note for Six by Nico Aberdeen about Bramble Twist"), { target: { value: "Try less sugar" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(h.review).toHaveBeenCalledWith({ data: { submissionId: "f1", approve: false, note: "Try less sugar" } }));
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
  });
});

describe("head office adds straight to a venue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = "admin";
    h.page = { headOffice: true, venues: [{ venue: abz, rows: [] }, { venue: sw, rows: [] }] };
  });

  it("chooses the venue, starts from a cocktail in the list, and adds it", async () => {
    wrap();
    // The venue list comes from the page's own read; wait for it.
    await screen.findByText("No venue has any favourites yet.");
    fireEvent.click(screen.getByRole("button", { name: "+ Add to a venue" }));
    const add = screen.getByRole("button", { name: "Add to venue" });
    fireEvent.change(screen.getByLabelText("Start from a cocktail (optional)"), { target: { value: "negroni" } });
    expect(screen.getByLabelText("Cocktail name")).toHaveValue("Negroni");
    expect(screen.getByLabelText("Ingredient 2")).toHaveValue("Campari");
    fireEvent.change(screen.getByLabelText("Created by (bartender's name)"), { target: { value: "Alex" } });
    fireEvent.change(screen.getByLabelText("Venue"), { target: { value: "sw" } });
    // No title yet: nothing can be added.
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Their title"), { target: { value: "Head Bartender" } });
    fireEvent.change(screen.getByLabelText("Venue"), { target: { value: "" } });
    // No venue chosen: nothing can be added.
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Venue"), { target: { value: "sw" } });
    fireEvent.click(add);
    await waitFor(() => expect(h.add).toHaveBeenCalled());
    const sent = (h.add.mock.calls[0] as unknown as [{ data: { venueId: string; name: string; createdBy: string; createdByTitle: string; recipe: { garnish: string; ingredients: { name: string }[] } } }])[0].data;
    expect([sent.venueId, sent.name, sent.createdBy, sent.createdByTitle, sent.recipe.garnish, sent.recipe.ingredients.map((i) => i.name)]).toEqual(["sw", "Negroni", "Alex", "Head Bartender", "Orange peel", ["Gin", "Campari"]]);
    expect(h.success).toHaveBeenCalledWith("Negroni added to Somewhere Byres Road's Bartenders' Favourites", { description: "Its page and QR menu show it now; no other venue's do." });
    expect(h.ping).toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("isn't offered to a Venue Manager", async () => {
    h.role = "venue_manager";
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [] }] };
    wrap();
    expect(await screen.findByRole("button", { name: "+ Submit a cocktail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add to a venue" })).not.toBeInTheDocument();
  });
});

describe("head office edits and deletes a venue's entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = "admin";
    h.page = { headOffice: true, venues: [{ venue: abz, rows: [fav({ status: "approved", note: null })] }, { venue: sw, rows: [fav({ id: "f9", venueId: "sw", venueName: "Somewhere Byres Road", status: "approved" })] }] };
  });

  it("edits the name, creator, title and recipe of that venue's entry only", async () => {
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Bramble Twist at Six by Nico Aberdeen" }));
    expect(screen.getByLabelText("Cocktail name")).toHaveValue("Bramble Twist");
    expect(screen.getByLabelText("Their title")).toHaveValue("Head Bartender");
    expect(screen.queryByLabelText("Venue")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Cocktail name"), { target: { value: "Bramble Twist No.2" } });
    fireEvent.change(screen.getByLabelText("Created by (bartender's name)"), { target: { value: "Samira" } });
    fireEvent.change(screen.getByLabelText("Their title"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Their title"), { target: { value: "Bar Manager" } });
    fireEvent.change(screen.getByLabelText("Amount 1"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(h.edit).toHaveBeenCalled());
    const sent = (h.edit.mock.calls[0] as unknown as [{ data: { submissionId: string; name: string; createdBy: string; createdByTitle: string; recipe: { ingredients: { amount: number }[] } } }])[0].data;
    expect([sent.submissionId, sent.name, sent.createdBy, sent.createdByTitle, sent.recipe.ingredients[0]!.amount]).toEqual(["f1", "Bramble Twist No.2", "Samira", "Bar Manager", 45]);
    expect(h.success).toHaveBeenCalledWith("Saved changes to Bramble Twist No.2 at Six by Nico Aberdeen", { description: "That venue's page and QR menu show the change; no other venue's do." });
    expect(h.ping).toHaveBeenCalled();
    // The form closes back to the card.
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });

  it("deletes after confirming, from that venue only; cancelling does nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    wrap();
    const button = await screen.findByRole("button", { name: "Delete Bramble Twist from Six by Nico Aberdeen" });
    fireEvent.click(button);
    expect(h.del).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(h.del).toHaveBeenCalledWith({ data: { submissionId: "f1" } }));
    expect(confirm).toHaveBeenLastCalledWith(expect.stringMatching(/Other venues and the cocktail list aren't affected/));
    expect(h.success).toHaveBeenCalledWith("Deleted Bramble Twist from Six by Nico Aberdeen's Bartenders' Favourites", expect.anything());
    confirm.mockRestore();
  });

  it("hides deleted entries unless Deleted is chosen, and they can't be changed", async () => {
    h.page = { headOffice: true, venues: [{ venue: abz, rows: [fav({ status: "approved" }), fav({ id: "gone", name: "Old Flame", status: "removed", removedAt: "2026-11-09T12:00:00Z", removerEmail: "hq@sbn.test" })] }] };
    wrap();
    expect(await screen.findByText("Bramble Twist")).toBeInTheDocument();
    expect(screen.queryByText("Old Flame")).not.toBeInTheDocument();
    expect(screen.getByText(/1 in the list/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "removed" } });
    expect(screen.getByText("Old Flame")).toBeInTheDocument();
    expect(screen.getByText(/Deleted from Six by Nico Aberdeen's Bartenders' Favourites by hq@sbn.test/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit Old Flame/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Photo for Old Flame")).not.toBeInTheDocument();
  });

  it("Venue Managers can't edit or delete", async () => {
    h.role = "venue_manager";
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [fav({ status: "approved" })] }] };
    wrap();
    expect(await screen.findByText("Bramble Twist")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit / })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Delete / })).not.toBeInTheDocument();
  });
});

describe("each entry's photo", () => {
  const file = new File(["x"], "drink.jpg", { type: "image/jpeg" });
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = "venue_manager";
    globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
  });

  it("uploads to the venue's own folder, saves it on the entry and previews it", async () => {
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [fav({ status: "approved" })] }] };
    wrap();
    fireEvent.change(await screen.findByLabelText("Photo for Bramble Twist"), { target: { files: [file] } });
    await waitFor(() => expect(h.setPhoto).toHaveBeenCalledWith({ data: { submissionId: "f1", path: "favourites/abz/new-photo.webp" } }));
    expect(h.upload).toHaveBeenCalledWith(file, "favourites/abz");
    expect(h.remove).not.toHaveBeenCalled();
    expect(screen.getByTestId("photo-Bramble Twist")).toHaveTextContent("blob:preview");
    expect(h.success).toHaveBeenCalledWith("Photo added to Bramble Twist", { description: "Six by Nico Aberdeen's QR menu shows it now." });
    expect(screen.getByRole("button", { name: "Remove photo" })).toBeInTheDocument();
  });

  it("replaces a photo and deletes the old file once the entry no longer uses it", async () => {
    h.role = "user_admin";
    h.page = { headOffice: true, venues: [{ venue: abz, rows: [fav({ status: "approved", photoPath: "favourites/abz/old.webp" })] }] };
    h.setPhoto.mockResolvedValueOnce("favourites/abz/old.webp");
    wrap();
    expect(await screen.findByTestId("photo-Bramble Twist")).toHaveTextContent("favourites/abz/old.webp");
    expect(screen.getByText("Replace photo")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Photo for Bramble Twist"), { target: { files: [file] } });
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith("favourites/abz/old.webp"));
    expect(h.setPhoto).toHaveBeenCalledWith({ data: { submissionId: "f1", path: "favourites/abz/new-photo.webp" } });
    expect(h.success).toHaveBeenCalledWith("Photo replaced for Bramble Twist", expect.anything());
  });

  it("removes a photo", async () => {
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [fav({ photoPath: "favourites/abz/old.webp" })] }] };
    h.setPhoto.mockResolvedValueOnce("favourites/abz/old.webp");
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith("favourites/abz/old.webp"));
    expect(h.setPhoto).toHaveBeenCalledWith({ data: { submissionId: "f1", path: null } });
    expect(screen.getByTestId("photo-Bramble Twist")).toHaveTextContent("no photo");
  });

  it("if saving it on the entry fails, the new upload is deleted and the old photo stays", async () => {
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [fav({ photoPath: "favourites/abz/old.webp" })] }] };
    h.setPhoto.mockRejectedValueOnce(new Error("That photo isn't in this venue's folder."));
    wrap();
    fireEvent.change(await screen.findByLabelText("Photo for Bramble Twist"), { target: { files: [file] } });
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith("favourites/abz/new-photo.webp"));
    expect(h.remove).not.toHaveBeenCalledWith("favourites/abz/old.webp");
    expect(screen.getByTestId("photo-Bramble Twist")).toHaveTextContent("favourites/abz/old.webp");
  });
});

describe("Bartenders' Favourites for a venue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = "supervisor";
    h.page = { headOffice: false, venues: [{ venue: abz, rows: [fav({})] }] };
  });

  it("shows their venue's submissions with no approve or reject, and submits a new one", async () => {
    wrap();
    expect(await screen.findByText("Bramble Twist")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+ Submit a cocktail" }));
    fireEvent.change(screen.getByLabelText("Cocktail name"), { target: { value: "Garden Fizz" } });
    fireEvent.change(screen.getByLabelText("Created by (bartender's name)"), { target: { value: "Jo" } });
    fireEvent.change(screen.getByLabelText("Ingredient 1"), { target: { value: "Gin" } });
    // Without a title it can't be sent.
    expect(screen.getByRole("button", { name: "Send to head office" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Their title"), { target: { value: "Bartender" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to head office" }));
    await waitFor(() => expect(h.submit).toHaveBeenCalled());
    const sent = (h.submit.mock.calls[0] as unknown as [{ data: { name: string; createdBy: string; createdByTitle: string; recipe: { ingredients: { name: string }[] } } }])[0].data;
    expect([sent.name, sent.createdBy, sent.createdByTitle, sent.recipe.ingredients[0]!.name]).toEqual(["Garden Fizz", "Jo", "Bartender", "Gin"]);
  });

  it("Bartenders and Viewers are told it isn't for them", () => {
    for (const role of ["bartender", "viewer"]) {
      h.role = role;
      const { unmount } = wrap();
      expect(screen.getByText(/for Venue Managers, Supervisors and head office/)).toBeInTheDocument();
      unmount();
    }
  });
});
