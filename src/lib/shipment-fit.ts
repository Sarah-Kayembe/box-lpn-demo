import type { AzShipment } from "./types";

/*
 * Whether a box can go into a shipment. A shipment's boxes may only hold the
 * products in its plan, and no more of each than the plan has left after the
 * boxes already in it.
 */

export interface FitRow {
  sku: string;
  planned: number;
  boxed: number;
  left: number;
  inBox: number;
}

export interface Fit {
  /** False when the box can't go in; reason says why in a few words */
  ok: boolean;
  reason: string | null;
  /** Per-product counts, when the boxes already in the shipment are known */
  rows: FitRow[];
}

type Count = { sku: string; quantity: number };

const total = (list: Count[], sku: string) =>
  list.filter((i) => i.sku === sku).reduce((sum, i) => sum + i.quantity, 0);

/** The content source BoxTag's boxes use: it sends each box's products with the box. */
export const BOXTAG_CONTENT_SOURCE = "BOX_CONTENT_PROVIDED";

const SOURCE_NAMES: Record<string, string> = {
  BARCODE_2D: "2D barcodes",
  MANUAL_PROCESS: "manual box contents",
  BOX_CONTENT_PROVIDED: "box contents",
};

/**
 * Why a shipment's plan can't take BoxTag boxes, or null if it can. A plan
 * whose content source isn't known is left to ScanPower.
 */
export function wrongContentSource(shipment: AzShipment) {
  const source = shipment.content_source;
  if (!source || source === BOXTAG_CONTENT_SOURCE) return null;
  return `Plan uses ${SOURCE_NAMES[source] ?? source}`;
}

/** Products in the box that the shipment's plan doesn't have. */
export function notInShipment(box: Count[], shipment: AzShipment) {
  if (!shipment.items) return [];
  return [...new Set(box.map((i) => i.sku))].filter((sku) => !shipment.items!.some((s) => s.sku === sku));
}

export function shipmentFit(box: Count[], shipment: AzShipment, boxed: Count[] | null): Fit {
  const source = wrongContentSource(shipment);
  if (source) return { ok: false, reason: source, rows: [] };

  // A shipment without a plan to check against is left to ScanPower
  if (!shipment.items) return { ok: true, reason: null, rows: [] };

  const missing = notInShipment(box, shipment);
  if (missing.length) return { ok: false, reason: "Doesn’t include these products", rows: [] };
  if (!boxed) return { ok: true, reason: null, rows: [] };

  const rows = [...new Set(box.map((i) => i.sku))].map((sku) => {
    const planned = total(shipment.items!, sku);
    const already = total(boxed, sku);
    return { sku, planned, boxed: already, left: Math.max(0, planned - already), inBox: total(box, sku) };
  });
  const over = rows.find((r) => r.inBox > r.left);
  return {
    ok: !over,
    reason: over ? `Only ${over.left} more of ${over.sku} fit this shipment` : null,
    rows,
  };
}
