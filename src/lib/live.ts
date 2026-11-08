import { supabase } from "@/integrations/supabase/client";

/**
 * "Something changed" pings between open Back Bar screens, sent over Supabase
 * Realtime broadcast. They carry no data: each screen re-reads what it is allowed
 * to see (admins the bar, venue staff their own menus through the server), so
 * access rules stay where they are. A fake ping can only cause a harmless reload.
 */
type Channel = ReturnType<typeof supabase.channel>;
let channel: Channel | null = null;
const listeners = new Set<() => void>();

function join(): Channel {
  if (!channel) {
    channel = supabase
      .channel("backbar-updates", { config: { broadcast: { self: false } } })
      .on("broadcast", { event: "changed" }, () => listeners.forEach((l) => l()))
      .subscribe();
  }
  return channel;
}

/** Tell every other open screen that shared data changed. Never throws. */
export async function announceBarChange() {
  try {
    await join().send({ type: "broadcast", event: "changed", payload: {} });
  } catch {
    /* live updates are a convenience; screens still refresh on focus and every minute */
  }
}

/** After a stock or catalogue write: this screen re-reads its inventory (Stock and Ingredients share the same records and query key),
 *  and every other open screen is told to do the same. */
export function inventoryChanged(qc: { invalidateQueries: (f: { queryKey: unknown[] }) => Promise<unknown> }) {
  void qc.invalidateQueries({ queryKey: ["inventory"] });
  void announceBarChange();
}

/** Run `cb` whenever another screen announces a change. Returns an unsubscribe. */
export function onBarChange(cb: () => void) {
  listeners.add(cb);
  join();
  return () => {
    listeners.delete(cb);
    if (!listeners.size && channel) {
      void supabase.removeChannel(channel);
      channel = null;
    }
  };
}
