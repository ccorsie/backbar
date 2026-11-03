import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { getHistory } from "@/lib/inventory.functions";

const reasonLabel: Record<string, string> = { migrated: "Moved from the old list", count: "Count", adjustment: "Adjustment", minimum: "Minimum", added: "Added", removed: "Removed", restored: "Restored" };
const qtyText = (q: number | null) => (q === null ? "Not counted" : String(q));
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Side panel with one item's changes: who, when, the change and the note. `item` null means closed. */
export function StockHistory({ item, onClose }: { item: { id: string; name: string } | null; onClose: () => void }) {
  const historyFn = useServerFn(getHistory);
  const history = useQuery({ queryKey: ["inventory", "history", item?.id], enabled: !!item, queryFn: () => historyFn({ data: { venueIngredientId: item!.id } }) });
  return (
    <Sheet open={!!item} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="font-display">{item?.name} history</SheetTitle>
          <SheetDescription>Newest first. Changes can't be edited or deleted.</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {history.isLoading && <p className="text-muted-foreground">Loading history…</p>}
          {history.isError && <p className="text-destructive">Couldn't load history. {(history.error as Error).message} <button className="underline" onClick={() => void history.refetch()}>Try again</button></p>}
          {history.data?.length === 0 && <p className="text-muted-foreground">No changes recorded yet.</p>}
          {history.data?.map((m) => (
            <div key={m.id} className="rounded-md border border-border p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{reasonLabel[m.reason] ?? m.reason}</span>
                <span className="text-xs text-muted-foreground">{when(m.createdAt)}</span>
              </div>
              <p className="mt-1">{qtyText(m.qtyBefore)} <span className="text-muted-foreground">to</span> {qtyText(m.qtyAfter)}</p>
              <p className="break-words text-xs text-muted-foreground">{m.actorEmail}</p>
              {m.note && <p className="mt-1 break-words text-xs">{m.note}</p>}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
