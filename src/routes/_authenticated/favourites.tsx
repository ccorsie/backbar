import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { CocktailImage } from "@/components/CocktailImage";
import { fmtAmount, GLASSES, type RecipeIngredient, type Unit } from "@/lib/cocktails";
import { CREATOR_TITLES, creatorLine, favouritePhotoFolder, FAVOURITE_METHODS, FAVOURITE_UNITS, favouriteStatusLabel, type Favourite, type FavouriteStatus } from "@/lib/favourites";
import { addFavourite, editFavourite, getFavourites, removeFavourite, reviewFavourite, setFavouritePhoto, submitFavourite } from "@/lib/favourites.functions";
import { deleteCocktailImage, MAX_UPLOAD_MB, uploadCocktailImage } from "@/lib/images";
import { announceBarChange } from "@/lib/live";
import { meta } from "@/lib/meta";
import { can, roleLabel, type Role } from "@/lib/permissions";
import { useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/favourites")({
  head: () => meta("Bartenders' Favourites", "Cocktails a venue's bartenders created, submitted for that venue's own menu."),
  component: Favourites,
});

const KEY = ["favourites"] as const;
const stamp = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const statusClass: Record<FavouriteStatus, string> = { pending: "chip", approved: "chip chip-on", rejected: "chip text-destructive", removed: "chip text-muted-foreground" };

/** Head office: every venue, each with its Bartenders' Favourites, to approve or reject submissions, add a cocktail straight to a venue, and edit or
 *  delete any venue's entry (deleted ones are hidden unless "Deleted" is chosen). Venue
 *  Managers and Supervisors: submit for their own venue and follow its collection. Nobody else (the server refuses them too). */
function Favourites() {
  const { role } = Route.useRouteContext();
  const headOffice = can(role, "reviewFavourites");
  const allowed = headOffice || can(role, "submitFavourites");
  const list = useServerFn(getFavourites);
  const q = useQuery({ queryKey: KEY, enabled: allowed, queryFn: () => list() });
  const [status, setStatus] = useState<FavouriteStatus | "">("");
  const [onlyWith, setOnlyWith] = useState(true);

  if (!allowed) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Bartenders' Favourites are for Venue Managers, Supervisors and head office.</p></main>;
  // Deleted entries stay as history but are out of the venue's collection: listed only when "Deleted" is chosen.
  const groups = (q.data?.venues ?? []).map((g) => {
    const live = g.rows.filter((r) => r.status !== "removed");
    return { ...g, live, shown: status ? g.rows.filter((r) => r.status === status) : live };
  });
  const waiting = groups.reduce((n, g) => n + g.rows.filter((r) => r.status === "pending").length, 0);
  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <Link to="/cocktails" className="text-sm text-muted-foreground hover:text-primary">← Cocktails</Link>
      <PageTitle title="Bartenders' Favourites" sub={headOffice
        ? `Each venue's own collection of cocktails.${waiting ? ` ${waiting} waiting for a decision.` : ""} Approved and added ones show in that venue's Bartenders' Favourites, on its pages and QR menu, and nowhere else.`
        : "Your venue's own collection: cocktails your bartenders created. Submit one and head office approves or rejects it; approved ones show in your Bartenders' Favourites, on your menu and QR menu."} />
      {headOffice ? <RecipeForm mode="add" venues={(q.data?.venues ?? []).map((g) => g.venue)} /> : <RecipeForm mode="submit" />}
      <div className="panel mb-6 flex flex-wrap items-center gap-3">
        <select className="field" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as FavouriteStatus | "")}>
          <option value="">All statuses</option>
          {(["pending", "approved", "rejected", "removed"] as const).map((k) => <option key={k} value={k}>{favouriteStatusLabel[k]}</option>)}
        </select>
        {headOffice && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={onlyWith} onChange={(e) => setOnlyWith(e.target.checked)} />Only venues with favourites</label>}
      </div>
      {q.isLoading && <p className="text-muted-foreground">Loading…</p>}
      {q.error && <p className="panel text-destructive">Couldn't load Bartenders' Favourites: {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>}
      {q.data && q.data.venues.length === 0 && <p className="text-muted-foreground">Your account isn't linked to an active venue.</p>}
      <div className="space-y-6">
        {groups.filter((g) => !headOffice || !onlyWith || g.live.length > 0 || (status === "removed" && g.shown.length > 0)).map((g) => (
          <section key={g.venue.id} aria-label={g.venue.name}>
            <h2 className="mb-3 font-display text-3xl">{g.venue.name} <span className="text-base text-muted-foreground">{g.live.length} in the list{g.rows.some((r) => r.status === "pending") ? `, ${g.rows.filter((r) => r.status === "pending").length} waiting` : ""}</span></h2>
            {g.shown.length === 0 ? <p className="text-sm text-muted-foreground">{g.live.length || status ? "None with this status." : "No favourites yet."}</p> : (
              <ul className="grid gap-3">{g.shown.map((f) => <FavouriteCard key={f.id} f={f} reviewer={headOffice} />)}</ul>
            )}
          </section>
        ))}
        {headOffice && onlyWith && !status && q.data && groups.every((g) => g.live.length === 0) && <p className="text-muted-foreground">No venue has any favourites yet.</p>}
      </div>
    </main>
  );
}

function FavouriteCard({ f, reviewer }: { f: Favourite; reviewer: boolean }) {
  const qc = useQueryClient();
  const review = useServerFn(reviewFavourite);
  const remove = useServerFn(removeFavourite);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const removed = f.status === "removed";
  // Head office deletes it from this venue's collection (and QR menu) only; the record stays as history.
  const del = useMutation({
    mutationFn: () => remove({ data: { submissionId: f.id } }),
    onSuccess: () => {
      toast.success(`Deleted ${f.name} from ${f.venueName}'s Bartenders' Favourites`, { description: "Its QR menu no longer shows it. No other venue or drink is affected." });
      void qc.invalidateQueries({ queryKey: KEY });
      void announceBarChange();
    },
    onError: (e) => { toast.error("Not deleted", { description: (e as Error).message }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const confirmDelete = () => {
    if (window.confirm(`Delete ${f.name} from ${f.venueName}'s Bartenders' Favourites? It comes off that venue's QR menu. Other venues and the cocktail list aren't affected.`)) del.mutate();
  };
  const m = useMutation({
    mutationFn: (approve: boolean) => review({ data: { submissionId: f.id, approve, ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: (_, approve) => {
      toast.success(approve ? `${f.name} is in ${f.venueName}'s Bartenders' Favourites` : `Rejected ${f.name} for ${f.venueName}`, approve ? { description: "Only that venue's page and QR menu show it." } : undefined);
      void qc.invalidateQueries({ queryKey: KEY });
      if (approve) void announceBarChange();
    },
    onError: (e) => { toast.error("Not saved", { description: (e as Error).message }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const r = f.recipe;
  // Editing replaces the card with the form (after every hook above, so the hooks run the same each time).
  if (editing) return <li><RecipeForm mode="edit" initial={f} onDone={() => setEditing(false)} /></li>;
  return (
    <li className={`panel ${removed ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <FavouritePhoto f={f} editable={!removed} />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-2xl">{f.name}</h3>
          <p className="text-sm"><strong>{creatorLine({ name: f.createdBy, title: f.createdByTitle })}</strong></p>
          <p className="text-sm"><span className="label">Venue</span> {f.venueName}</p>
          <p className="text-sm text-muted-foreground">{f.addedDirectly ? "Added by head office:" : "Submitted by"} {f.requesterEmail || "unknown"} ({roleLabel[f.requesterRole as Role] ?? f.requesterRole}), {stamp(f.createdAt)}</p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <span className={statusClass[f.status]}>{f.addedDirectly && !removed ? "Added by head office" : favouriteStatusLabel[f.status]}</span>
          {reviewer && !removed && (
            <div className="flex gap-2">
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditing(true)} aria-label={`Edit ${f.name} at ${f.venueName}`}>Edit</button>
              <button className="btn-ghost px-2 py-1 text-xs text-destructive" disabled={del.isPending} onClick={confirmDelete} aria-label={`Delete ${f.name} from ${f.venueName}`}>{del.isPending ? "Deleting…" : "Delete"}</button>
            </div>
          )}
        </div>
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-[1fr_1fr]">
        <div>
          <p className="label">Ingredients</p>
          <ul className="mt-1 divide-y divide-border text-sm">
            {r.ingredients.map((i, n) => <li key={n} className="flex justify-between gap-3 py-1"><span>{i.name}</span><span className="text-primary">{fmtAmount(i)}</span></li>)}
          </ul>
        </div>
        <div className="space-y-1 text-sm">
          <p><span className="label">Glass</span> {r.glass || "—"}</p>
          <p><span className="label">Method</span> {r.method || "—"}</p>
          <p><span className="label">Garnish</span> {r.garnish || "—"}</p>
          {r.steps && <p className="text-muted-foreground">{r.steps}</p>}
          {f.note && <p>"{f.note}"</p>}
        </div>
      </div>
      {f.updatedAt && <p className="mt-3 text-xs text-muted-foreground">Edited by {f.updaterEmail || "head office"}, {stamp(f.updatedAt)}</p>}
      {removed && f.removedAt && <p className="mt-1 text-xs text-muted-foreground">Deleted from {f.venueName}'s Bartenders' Favourites by {f.removerEmail || "head office"}, {stamp(f.removedAt)}</p>}
      {f.reviewedAt && !f.addedDirectly && !removed && <p className="mt-3 text-xs text-muted-foreground">{favouriteStatusLabel[f.status]} by {f.reviewerEmail || "head office"}, {stamp(f.reviewedAt)}{f.reviewNote ? `: ${f.reviewNote}` : ""}</p>}
      {reviewer && f.status === "pending" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <input className="field min-w-0 flex-1 py-1 text-sm" aria-label={`Note for ${f.venueName} about ${f.name}`} maxLength={1000} placeholder="Note for the venue (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn" disabled={m.isPending} onClick={() => m.mutate(true)}>Approve</button>
          <button className="btn-ghost" disabled={m.isPending} onClick={() => m.mutate(false)}>Reject</button>
        </div>
      )}
    </li>
  );
}

/** This entry's own photo: upload, preview, replace and remove, as on the recipe editor. It's stored in the venue's own folder and shown beside the
 *  drink on that venue's QR menu only. Everyone who sees the card may change it (head office anywhere, managers and supervisors at their own venue);
 *  the database checks again. */
function FavouritePhoto({ f, editable = true }: { f: Favourite; editable?: boolean }) {
  const qc = useQueryClient();
  const setPhoto = useServerFn(setFavouritePhoto);
  const [busy, setBusy] = useState(false);
  // The picked file, shown straight away; the saved photo once the list reloads.
  const [preview, setPreview] = useState<string | null | undefined>(undefined);
  const done = (msg: string) => { toast.success(msg, { description: `${f.venueName}'s QR menu shows it now.` }); void qc.invalidateQueries({ queryKey: KEY }); void announceBarChange(); };
  const pick = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    let uploaded: string | null = null;
    try {
      uploaded = await uploadCocktailImage(file, favouritePhotoFolder(f.venueId));
      const old = await setPhoto({ data: { submissionId: f.id, path: uploaded } });
      setPreview(URL.createObjectURL(file));
      if (old) await deleteCocktailImage(old).catch(() => undefined); // no longer used by the entry, so the venue's managers may delete it too
      done(old ? `Photo replaced for ${f.name}` : `Photo added to ${f.name}`);
    } catch (e) {
      if (uploaded) await deleteCocktailImage(uploaded).catch(() => undefined); // an upload the entry never used
      toast.error("Photo not saved", { description: (e as Error).message });
    } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try {
      const old = await setPhoto({ data: { submissionId: f.id, path: null } });
      setPreview(null);
      if (old) await deleteCocktailImage(old).catch(() => undefined);
      done(`Photo removed from ${f.name}`);
    } catch (e) { toast.error("Photo not removed", { description: (e as Error).message }); } finally { setBusy(false); }
  };
  const has = preview === undefined ? !!f.photoPath : !!preview;
  return (
    <div className="flex shrink-0 flex-col items-start gap-2">
      <CocktailImage c={{ name: f.name, image: f.photoPath ?? undefined }} src={preview} className="h-28 w-28" />
      {editable && <div className="flex flex-col gap-1">
        <label className="btn-ghost cursor-pointer px-2 py-1 text-xs">{busy ? "Saving…" : has ? "Replace photo" : "Upload photo"}
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label={`Photo for ${f.name}`} disabled={busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {has && <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => void remove()}>Remove photo</button>}
      </div>}
      {editable && <p className="max-w-28 text-[10px] leading-tight text-muted-foreground">JPG, PNG or WebP, up to {MAX_UPLOAD_MB} MB. Resized automatically.</p>}
    </div>
  );
}

const blankLine = (): RecipeIngredient => ({ name: "", amount: 25, unit: "ml" });

/** submit: a Venue Manager or Supervisor sends a cocktail their bartenders created; their venue comes from their sign-in, never from this form.
 *  add: head office chooses a venue and adds a cocktail straight to its collection (approved at once), optionally starting from one in the bar's list.
 *  edit: head office changes one venue's entry (initial), opened from its card; onDone closes it. The photo is changed on the card itself. */
function RecipeForm({ mode, venues = [], initial, onDone }: { mode: "submit" | "add" | "edit"; venues?: readonly { id: string; name: string }[]; initial?: Favourite; onDone?: () => void }) {
  const s = useStore();
  const qc = useQueryClient();
  const submit = useServerFn(submitFavourite);
  const add = useServerFn(addFavourite);
  const edit = useServerFn(editFavourite);
  const [open, setOpen] = useState(mode === "edit");
  const [venueId, setVenueId] = useState("");
  const [from, setFrom] = useState("");
  const [name, setName] = useState(initial?.name ?? "");
  const [createdBy, setCreatedBy] = useState(initial?.createdBy ?? "");
  const [createdByTitle, setCreatedByTitle] = useState(initial?.createdByTitle ?? "");
  const [glass, setGlass] = useState(initial?.recipe.glass ?? "");
  const [method, setMethod] = useState(initial?.recipe.method || "Shake");
  const [garnish, setGarnish] = useState(initial?.recipe.garnish ?? "");
  const [steps, setSteps] = useState(initial?.recipe.steps ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [lines, setLines] = useState<RecipeIngredient[]>(initial?.recipe.ingredients.length ? initial.recipe.ingredients : [blankLine(), blankLine()]);
  const close = () => { setOpen(false); onDone?.(); };
  const upd = (i: number, p: Partial<RecipeIngredient>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const reset = () => { setName(""); setCreatedBy(""); setCreatedByTitle(""); setGlass(""); setMethod("Shake"); setGarnish(""); setSteps(""); setNote(""); setFrom(""); setLines([blankLine(), blankLine()]); };
  // Head office may start from a drink in the bar's list: its recipe is copied into the form, and the venue's copy is its own from then on.
  const startFrom = (id: string) => {
    setFrom(id);
    const c = s.cocktails.find((x) => x.id === id);
    if (!c) return;
    setName(c.name); setGlass(c.glass); setMethod(FAVOURITE_METHODS.includes(c.method) ? c.method : "Shake"); setGarnish(c.garnish ?? ""); setSteps(c.steps);
    setLines(c.ingredients.length ? c.ingredients.map((i) => ({ name: i.name, amount: i.amount, unit: FAVOURITE_UNITS.includes(i.unit) ? i.unit : "tbc" })) : [blankLine()]);
  };
  const venueName = venues.find((v) => v.id === venueId)?.name ?? "";
  const m = useMutation({
    mutationFn: async (): Promise<unknown> => {
      const data = { name, createdBy, createdByTitle, recipe: { glass, method, garnish, steps, ingredients: lines }, ...(note.trim() ? { note } : {}) };
      if (mode === "edit") return edit({ data: { ...data, submissionId: initial!.id } });
      return mode === "add" ? add({ data: { ...data, venueId } }) : submit({ data });
    },
    onSuccess: () => {
      if (mode === "edit") {
        toast.success(`Saved changes to ${name.trim()} at ${initial!.venueName}`, { description: "That venue's page and QR menu show the change; no other venue's do." });
        void announceBarChange(); void qc.invalidateQueries({ queryKey: KEY }); close(); return;
      }
      if (mode === "add") { toast.success(`${name.trim()} added to ${venueName}'s Bartenders' Favourites`, { description: "Its page and QR menu show it now; no other venue's do." }); void announceBarChange(); }
      else toast.success(`${name.trim()} sent to head office`, { description: "It's listed below until they approve or reject it." });
      reset(); setOpen(false); void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error(mode === "edit" ? "Changes not saved" : mode === "add" ? "Not added" : "Not sent", { description: (e as Error).message }),
  });
  // A creator name and title are required: nothing is saved to the list without both.
  const ready = name.trim() && createdBy.trim() && createdByTitle.trim() && lines.some((l) => l.name.trim()) && (mode !== "add" || !!venueId);
  if (!open) return <div className="mb-6"><button className="btn" onClick={() => setOpen(true)}>{mode === "add" ? "+ Add to a venue" : "+ Submit a cocktail"}</button></div>;
  return (
    <form className="panel mb-6 space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) m.mutate(); }}>
      <h2 className="font-display text-2xl">{mode === "edit" ? `Edit ${initial!.name} at ${initial!.venueName}` : mode === "add" ? "Add to a venue's Bartenders' Favourites" : "Submit a cocktail"}</h2>
      {mode === "add" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="label">Venue</span>
            <select className="field mt-1 w-full" value={venueId} onChange={(e) => setVenueId(e.target.value)}>
              <option value="">Choose a venue…</option>
              {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          <label className="block"><span className="label">Start from a cocktail (optional)</span>
            <select className="field mt-1 w-full" value={from} onChange={(e) => startFrom(e.target.value)}>
              <option value="">A new recipe</option>
              {[...s.cocktails].sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">Cocktail name</span><input className="field mt-1 w-full" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="block"><span className="label">Created by (bartender's name)</span><input className="field mt-1 w-full" required maxLength={200} placeholder="e.g. Sam" value={createdBy} onChange={(e) => setCreatedBy(e.target.value)} /></label>
        <label className="block"><span className="label">Their title</span><input list="fav-titles" className="field mt-1 w-full" required maxLength={100} placeholder="Choose or type, e.g. Head Bartender" value={createdByTitle} onChange={(e) => setCreatedByTitle(e.target.value)} /></label>
        <label className="block"><span className="label">Glass</span><input list="fav-glasses" className="field mt-1 w-full" maxLength={100} value={glass} onChange={(e) => setGlass(e.target.value)} /></label>
        <label className="block"><span className="label">Method</span><select className="field mt-1 w-full" value={method} onChange={(e) => setMethod(e.target.value)}>{FAVOURITE_METHODS.map((x) => <option key={x}>{x}</option>)}</select></label>
      </div>
      <datalist id="fav-titles">{CREATOR_TITLES.map((t) => <option key={t} value={t} />)}</datalist>
      <datalist id="fav-glasses">{GLASSES.map((g) => <option key={g} value={g} />)}</datalist>
      <datalist id="fav-ings">{s.ingredients.map((x) => <option key={x.name} value={x.name} />)}</datalist>
      <div>
        <span className="label">Ingredients</span>
        <div className="mt-1 space-y-2">
          {lines.map((l, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <input list="fav-ings" aria-label={`Ingredient ${i + 1}`} className="field min-w-0 flex-1" placeholder="Ingredient" value={l.name} onChange={(e) => upd(i, { name: e.target.value })} />
              <input type="number" aria-label={`Amount ${i + 1}`} className="field w-20" min={0} value={l.amount} onChange={(e) => upd(i, { amount: +e.target.value })} />
              <select aria-label={`Unit ${i + 1}`} className="field" value={l.unit} onChange={(e) => upd(i, { unit: e.target.value as Unit })}>{FAVOURITE_UNITS.map((u) => <option key={u}>{u}</option>)}</select>
              <button type="button" className="btn-ghost px-2" aria-label={`Remove ingredient ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
        {lines.length < 30 && <button type="button" className="btn-ghost mt-2" onClick={() => setLines([...lines, blankLine()])}>+ Ingredient</button>}
      </div>
      <label className="block"><span className="label">Garnish</span><input className="field mt-1 w-full" maxLength={200} value={garnish} onChange={(e) => setGarnish(e.target.value)} /></label>
      <label className="block"><span className="label">Method / steps</span><textarea className="field mt-1 h-24 w-full" maxLength={2000} value={steps} onChange={(e) => setSteps(e.target.value)} /></label>
      <label className="block"><span className="label">{mode === "submit" ? "Note for head office (optional)" : "Note (optional)"}</span><textarea className="field mt-1 w-full" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="flex gap-2">
        <button className="btn" disabled={!ready || m.isPending}>{m.isPending ? "Saving…" : mode === "edit" ? "Save changes" : mode === "add" ? "Add to venue" : "Send to head office"}</button>
        <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
      </div>
      <p className="text-xs text-muted-foreground">{mode === "edit"
        ? `Only ${initial!.venueName}'s entry changes, on its page and QR menu. Other venues and the bar's cocktail list aren't affected.`
        : mode === "add"
        ? "It goes straight into that venue's Bartenders' Favourites, on its page and QR menu, credited to who created it. No other venue gets it, and the bar's cocktail list doesn't change."
        : "If approved it goes into your venue's Bartenders' Favourites, on your menu and QR menu only, credited to who created it."}</p>
    </form>
  );
}
