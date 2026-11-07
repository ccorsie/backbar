import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Check, ChevronsUpDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { scopeParam, type VenueScope } from "@/lib/inventory";
import { filterPicker, pickerGroups, scopeLabel, type PickerOrg, type PickerVenue } from "@/lib/venue-picker";

/** Head office's venue dropdown (Super Admin, User Admin): All Venues, then each brand with an "all" option and its venues, with a type-to-find box. The caller keeps the choice in the page address. */
export function VenuePicker({ value, onChange, orgs, venues, loading }: { value: VenueScope; onChange: (scope: VenueScope) => void; orgs: readonly PickerOrg[]; venues: readonly PickerVenue[]; loading?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const groups = useMemo(() => pickerGroups(orgs, venues), [orgs, venues]);
  const shown = useMemo(() => filterPicker(groups, text), [groups, text]);
  const current = scopeParam(value);
  const pick = (s: VenueScope) => { onChange(s); setOpen(false); setText(""); };
  const Tick = ({ on }: { on: boolean }) => <Check className={`mr-2 h-4 w-4 ${on ? "opacity-100" : "opacity-0"}`} />;
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setText(""); }}>
      <PopoverTrigger asChild>
        <button type="button" role="combobox" aria-expanded={open} aria-label="Venue" className="field flex min-w-0 max-w-full items-center justify-between gap-2 sm:min-w-[16rem]">
          <span className="truncate">{loading ? "Loading venues…" : scopeLabel(value, orgs, venues)}</span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        {/* Filtering is done by filterPicker, so the list and its tests agree. */}
        <Command shouldFilter={false}>
          <CommandInput placeholder="Find a venue or brand…" value={text} onValueChange={setText} />
          <CommandList>
            {!shown.showAll && shown.groups.length === 0 && <CommandEmpty>No venue matches.</CommandEmpty>}
            {shown.showAll && (
              <CommandGroup>
                <CommandItem value="all" onSelect={() => pick({ kind: "all" })}><Tick on={current === "all"} />All Venues</CommandItem>
              </CommandGroup>
            )}
            {shown.groups.map((g) => (
              <CommandGroup key={g.org.id} heading={g.org.name}>
                {g.showOrg && <CommandItem value={`org:${g.org.id}`} onSelect={() => pick({ kind: "org", id: g.org.id })}><Tick on={current === `org:${g.org.id}`} />All {g.org.name}</CommandItem>}
                {g.venues.map((v) => <CommandItem key={v.id} value={`venue:${v.id}`} onSelect={() => pick({ kind: "venue", id: v.id })}><Tick on={current === `venue:${v.id}`} />{v.name}</CommandItem>)}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Head office's venues and brands for the picker (same query and cache key as the Stock page). Only runs when enabled. */
export function usePickerData(enabled: boolean) {
  const q = useQuery({
    queryKey: ["picker", "venues"], enabled,
    queryFn: async () => {
      const [v, o] = await Promise.all([
        supabase.from("venues").select("id, name, organisation_id, active").is("deleted_at", null).order("name"),
        (supabase as any).from("organisations").select("id, name").order("name"),
      ]);
      if (v.error) throw v.error;
      if (o.error) throw o.error;
      return { venues: v.data.map((x): PickerVenue => ({ id: x.id, name: x.name, organisationId: x.organisation_id, active: x.active })), orgs: o.data as PickerOrg[] };
    },
  });
  return { q, orgs: q.data?.orgs ?? [], venues: q.data?.venues ?? [] };
}
