import type { ItemLocation, Location } from "./types";

/*
 * Packing from a location: the products in a box can be taken from where they
 * are in ScanPower, such as the location a purchase order was received into.
 */

type Item = { sku: string; title: string; quantity: number };

const unitsAt = (stock: ItemLocation[], locationId: string, sku: string) =>
  stock.filter((r) => r.location_id === locationId && r.sku === sku).reduce((sum, r) => sum + r.fulfillable, 0);

/** Products the location doesn't have enough of for this box. */
export function shortAt(items: Item[], stock: ItemLocation[], locationId: string) {
  return items
    .map((i) => ({ sku: i.sku, title: i.title, need: i.quantity, have: unitsAt(stock, locationId, i.sku) }))
    .filter((r) => r.have < r.need);
}

/**
 * Every location to choose from, those holding all of the box's products
 * first, then those holding some, each labeled with how much it has.
 */
export function sourceChoices(items: Item[], stock: ItemLocation[], locations: Location[]) {
  const need = items.reduce((sum, i) => sum + i.quantity, 0);
  return locations
    .map((location) => {
      const have = items.reduce((sum, i) => sum + Math.min(i.quantity, unitsAt(stock, location.location_id, i.sku)), 0);
      const label = have === 0 ? "" : have >= need ? `has all ${need} ${need === 1 ? "unit" : "units"}` : `has ${have} of ${need} units`;
      return { location, have, label };
    })
    .sort((a, b) => b.have - a.have || a.location.location_name.localeCompare(b.location.location_name));
}
