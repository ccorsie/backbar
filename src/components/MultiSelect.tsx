import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import type { MenuVenue, Restaurant } from "@/lib/assignments";

export type Option = { value: string; label: string; hint?: string | undefined };

/** A searchable list of tick boxes, with the current choices shown as chips that can be removed. Same look as the venue picker. */
export function MultiSelect({ label, options, value, onChange, placeholder, empty, disabled }: {
  label: string; options: readonly Option[]; value: readonly string[]; onChange: (v: string[]) => void;
  placeholder: string; empty: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? "Removed";
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" role="combobox" aria-expanded={open} aria-label={label} disabled={disabled} className="field mt-1 flex w-full items-center justify-between gap-2 disabled:opacity-50">
            <span className="truncate text-left">{value.length ? `${value.length} chosen` : placeholder}</span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
          <Command>
            <CommandInput placeholder={`Find ${label.toLowerCase()}…`} />
            <CommandList>
              <CommandEmpty>{empty}</CommandEmpty>
              <CommandGroup>
                {options.map((o) => (
                  <CommandItem key={o.value} value={`${o.label} ${o.value}`} onSelect={() => toggle(o.value)}>
                    <Check className={`mr-2 h-4 w-4 ${value.includes(o.value) ? "opacity-100" : "opacity-0"}`} />
                    <span className="flex-1">{o.label}</span>
                    {o.hint && <span className="ml-2 text-xs text-muted-foreground">{o.hint}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {value.map((v) => (
            <span key={v} className="chip chip-on inline-flex items-center gap-1">
              {labelOf(v)}
              {!disabled && <button type="button" aria-label={`Remove ${labelOf(v)}`} className="hover:text-foreground" onClick={() => toggle(v)}>×</button>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Head office's restaurants (organisations) and their live venues with the menus switched on, for drink assignments. Only runs when enabled. */
export function useRestaurants(enabled: boolean) {
  const q = useQuery({
    queryKey: ["drinks", "restaurants"], enabled,
    queryFn: async () => {
      const [v, o] = await Promise.all([
        supabase.from("venues").select("id, name, menus, organisation_id, active").is("deleted_at", null).order("name"),
        (supabase as any).from("organisations").select("id, name").order("name"),
      ]);
      if (v.error) throw v.error;
      if (o.error) throw o.error;
      return {
        venues: v.data.map((x): MenuVenue => ({ id: x.id, name: x.name, organisationId: x.organisation_id, menus: x.menus ?? [], active: x.active })),
        restaurants: o.data as Restaurant[],
      };
    },
  });
  return { q, restaurants: q.data?.restaurants ?? [], venues: q.data?.venues ?? [] };
}
