import { useEffect, useState } from "react";
import { getLocationReport, initialiseLocations } from "./locationDb";
import type { Loc } from "./locationRules";

/** Where each item's stock is held. `multi` is false with a single location, and every screen that uses this hides its location parts then. */
export function useSplit(version?: number) {
  const [d, setD] = useState<{ locs: Loc[]; by: Map<number, Record<number, number>> } | null>(null);
  useEffect(() => {
    let live = true;
    initialiseLocations().then(() => getLocationReport()).then(r => { if (live) setD({ locs: r.locations, by: new Map(r.split.map(s => [s.itemId, s.byLocation])) }); }).catch(() => { if (live) setD(null); });
    return () => { live = false; };
  }, [version]);
  const locs = d?.locs ?? [];
  return { locs, multi: locs.length > 1, qty: (itemId: number, locationId: number) => d?.by.get(itemId)?.[locationId] ?? 0 };
}
