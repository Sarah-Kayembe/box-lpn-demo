import { seedBoxTags } from "../mock-data";
import { currentUsername } from "../current-user";
import { IS_DEMO, MODE } from "../mode";
import type { AzShipment, BoxTag, Location, NewBoxTag } from "../types";

/*
 * Stores BoxTag records in the browser so the demo keeps its state between
 * visits. In production this would be a ScanPower endpoint such as
 * /v3/box-tag (see README).
 */

// Separate storage per mode, so sample boxes never mix with real ones.
const KEY = `boxtag.boxes.v2.${MODE}`;

function read(): BoxTag[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as BoxTag[];
  } catch {
    /* storage unavailable or corrupted, fall back to seed data */
  }
  // Starter boxes are sample data, so they only appear in demo mode.
  const seeded = IS_DEMO ? seedBoxTags() : [];
  write(seeded);
  return seeded;
}

function write(boxes: BoxTag[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(boxes));
  } catch {
    /* private mode or storage full, keep working in memory */
    memory = boxes;
  }
}

let memory: BoxTag[] | null = null;
const all = () => memory ?? read();

function update(id: string, change: (b: BoxTag) => BoxTag): BoxTag {
  const boxes = all();
  const index = boxes.findIndex((b) => b.box_tag_id === id);
  if (index === -1) throw new Error(`Box ${id} was not found`);
  boxes[index] = change(boxes[index]);
  write(boxes);
  return boxes[index];
}

function nextId(boxes: BoxTag[]) {
  const max = boxes.reduce((m, b) => Math.max(m, Number(b.box_tag_id.slice(3)) || 0), 100);
  return `BT-${String(max + 1).padStart(6, "0")}`;
}

/** Accepts "BT-000101", "bt000101", "101" and similar scanner or typed input. */
export function normalizeBoxTagId(input: string): string {
  const digits = input.trim().toUpperCase().replace(/^BT-?/, "").replace(/\D/g, "");
  return digits ? `BT-${digits.padStart(6, "0")}` : input.trim().toUpperCase();
}

const now = () => new Date().toISOString();

export const boxTagStore = {
  async list() {
    return [...all()].sort((a, b) => b.packed_at.localeCompare(a.packed_at));
  },

  async get(id: string) {
    const wanted = normalizeBoxTagId(id);
    return all().find((b) => b.box_tag_id === wanted) ?? null;
  },

  async create(input: NewBoxTag, sourceName?: string) {
    const boxes = all();
    const units = input.items.reduce((s, i) => s + i.quantity, 0);
    const tag: BoxTag = {
      ...input,
      box_tag_id: nextId(boxes),
      status: "packed",
      location_id: null,
      shipment_id: null,
      packed_at: now(),
      packed_by: IS_DEMO ? "Demo user" : ((await currentUsername()) ?? ""),
      source_location_id: input.source_location_id ?? null,
      history: [
        {
          at: now(),
          type: "packed",
          note: `Packed ${units} units${input.source_location_id ? ` taken from ${sourceName ?? "a location"}` : ""}`,
        },
      ],
    };
    write([...boxes, tag]);
    return tag;
  },

  async putAway(id: string, location: Location, movedFrom?: string) {
    return update(id, (b) => ({
      ...b,
      status: b.status === "shipped" ? b.status : "stored",
      location_id: location.location_id,
      source_location_id: null,
      history: [
        ...b.history,
        {
          at: now(),
          type: b.location_id ? "moved" : "stored",
          note: `${b.location_id ? "Moved to" : "Put away at"} ${location.location_name}${
            movedFrom ? `, moved from ${movedFrom}` : ""
          }`,
        },
      ],
    }));
  },

  async markLabelPrinted(id: string) {
    return update(id, (b) => ({
      ...b,
      history: [...b.history, { at: now(), type: "label_printed", note: "Label printed" }],
    }));
  },

  /** Records the size and weight, for boxes that were sealed without them. */
  async setSize(id: string, size: { length: number; width: number; height: number; weight: number }) {
    return update(id, (b) => ({
      ...b,
      ...size,
      history: [
        ...b.history,
        {
          at: now(),
          type: "measured",
          note: `Measured: ${size.length} × ${size.width} × ${size.height} ${b.unit_of_measurement.toLowerCase()}, ${size.weight} ${b.unit_of_weight.toLowerCase()}`,
        },
      ],
    }));
  },

  /** Keeps the record, marked Unpacked, so its history stays traceable. */
  async unpack(id: string, note: string) {
    return update(id, (b) => ({
      ...b,
      status: "unpacked",
      location_id: null,
      source_location_id: null,
      history: [...b.history, { at: now(), type: "unpacked", note }],
    }));
  },

  async markShipped(id: string, shipment: AzShipment, boxId: string, problem?: string) {
    return update(id, (b) => ({
      ...b,
      status: "shipped",
      shipment_id: shipment.shipment_id,
      shipment_box_id: boxId,
      location_id: null,
      source_location_id: null,
      history: [
        ...b.history,
        {
          at: now(),
          type: "shipped",
          note: `Added to ${shipment.shipment_id} (${shipment.name}) as box ${boxId}${
            problem ? ". ScanPower’s count at its old location was not updated" : ""
          }`,
        },
      ],
    }));
  },

  /** Back to Not put away after its box was deleted from the shipment. */
  async takeOutOfShipment(id: string, note: string) {
    return update(id, (b) => ({
      ...b,
      status: "packed",
      shipment_id: null,
      shipment_box_id: null,
      location_id: null,
      history: [...b.history, { at: now(), type: "unshipped", note }],
    }));
  },

  async reset() {
    memory = null;
    write(IS_DEMO ? seedBoxTags() : []);
  },
};
