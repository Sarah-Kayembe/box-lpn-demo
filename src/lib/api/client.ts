import type {
  AzShipment,
  BoxTag,
  InventoryItem,
  Location,
  NewBoxTag,
  PackTemplate,
  PackTemplateItem,
  LocationItem,
  ItemLocation,
  NewPackTemplate,
} from "../types";
import { countedAt, locationChangeCalls, moveCalls, removeFromShelfCalls, type ApiCall } from "./payloads";
import { MODE } from "../mode";
import { shipmentFit } from "../shipment-fit";
import { boxTagStore } from "./box-tag-store";
import { liveScanPower } from "./live";
import { mockScanPower } from "./mock";

/** What happens to a box's items when it's unpacked. */
export type UnpackPlan = { kind: "stay" } | { kind: "move"; to: Location } | { kind: "remove" };

/** The ScanPower calls BoxTag needs. Mock and live both implement this. */
export interface ScanPowerSource {
  listInventory(search?: string): Promise<InventoryItem[]>;
  listLocations(): Promise<Location[]>;
  /** All pack templates, each with its SKUs and quantities. */
  listPackTemplates(): Promise<PackTemplate[]>;
  listPackTemplateItems(packTemplateId: string): Promise<PackTemplateItem[]>;
  /** Creates one pack template with its SKUs and returns it. */
  createPackTemplate(template: NewPackTemplate): Promise<PackTemplate>;
  listOpenShipments(): Promise<AzShipment[]>;
  /** Products already boxed in a shipment, per box item. */
  listShipmentBoxItems(shipmentId: string): Promise<{ sku: string; quantity: number }[]>;
  /** What ScanPower has at one location, per SKU. */
  listLocationItems(locationId: string): Promise<LocationItem[]>;
  /** Every SKU at every location, or only the given SKU's locations. */
  listItemLocations(sku?: string): Promise<ItemLocation[]>;
  /** Sends location updates one by one, in order. */
  sendLocationCalls(calls: ApiCall[]): Promise<void>;
  /** Creates the shipment box and its items. Returns the new box_id. */
  addBoxToShipment(tag: BoxTag, shipment: AzShipment): Promise<string>;
  /** Deletes one box from its shipment. */
  removeBoxFromShipment(shipmentBoxId: string): Promise<void>;
}

const source: ScanPowerSource = MODE === "live" ? liveScanPower : mockScanPower;

/** Everything the screens call goes through here. */
export const api = {
  mode: MODE,
  ...bind(source),

  listBoxTags: () => boxTagStore.list(),
  getBoxTag: (id: string) => boxTagStore.get(id),
  createBoxTag: (input: NewBoxTag, sourceName?: string) => boxTagStore.create(input, sourceName),
  /**
   * Puts a box at a location (or moves it) and updates ScanPower to match. Units
   * already counted somewhere, or at `from` when the packer says where they
   * are, are moved from there. Otherwise they're added at the new location.
   */
  async putAway(id: string, location: Location, from?: Location | null) {
    const tag = await boxTagStore.get(id);
    if (!tag) throw new Error(`Box ${id} was not found`);
    if (tag.status === "shipped") throw new Error(`Box ${id} is already in a shipment`);
    if (tag.status === "unpacked") throw new Error(`Box ${id} was unpacked`);
    const fromId = from?.location_id ?? countedAt(tag);
    if (!fromId && MODE === "live") {
      // ScanPower only starts a product at a location by receiving it or moving it there
      const there = await source.listLocationItems(location.location_id);
      const notThere = tag.items.filter((i) => !there.some((t) => t.sku === i.sku)).map((i) => i.sku);
      if (notThere.length) {
        throw new Error(
          `${location.location_name} doesn’t have ${notThere.join(", ")} yet, so ScanPower can’t add to it. Choose where the items are now under “Items are now at”, and BoxTag will move them here.`,
        );
      }
    }
    await source.sendLocationCalls(locationChangeCalls(tag, location.location_id, fromId));
    return boxTagStore.putAway(id, location, from && !tag.location_id ? from.location_name : undefined);
  },
  markLabelPrinted: (id: string) => boxTagStore.markLabelPrinted(id),
  setBoxSize: (id: string, size: { length: number; width: number; height: number; weight: number }) =>
    boxTagStore.setSize(id, size),

  async shipBoxTag(id: string, shipment: AzShipment) {
    const tag = await boxTagStore.get(id);
    if (!tag) throw new Error(`Box ${id} was not found`);
    if (tag.status === "shipped") throw new Error(`Box ${id} is already in a shipment`);
    if (tag.status === "unpacked") throw new Error(`Box ${id} was unpacked`);
    if (!tag.length || !tag.width || !tag.height || !tag.weight) {
      throw new Error("Amazon needs the box size and weight before it can ship.");
    }
    // Checked again here, with the latest boxes in the shipment, right before adding
    const fit = shipmentFit(tag.items, shipment, await source.listShipmentBoxItems(shipment.shipment_id));
    if (!fit.ok) throw new Error(`${fit.reason}.`);
    const boxId = await source.addBoxToShipment(tag, shipment);

    // The box is in the shipment now, so a failed location update must not hide that
    let problem: string | undefined;
    const at = countedAt(tag);
    if (at) {
      try {
        await source.sendLocationCalls(removeFromShelfCalls(tag, at));
      } catch (e) {
        problem = e instanceof Error ? e.message : "ScanPower’s location count was not updated.";
      }
    }
    const box = await boxTagStore.markShipped(id, shipment, boxId, problem);
    return { box, problem };
  },

  /**
   * Takes a box back out of a shipment that is still being built: deletes its
   * box in ScanPower, then puts the BoxTag record back to Not put away.
   */
  async takeOutOfShipment(id: string) {
    const tag = await boxTagStore.get(id);
    if (!tag) throw new Error(`Box ${id} was not found`);
    if (tag.status !== "shipped" || !tag.shipment_id) throw new Error(`Box ${id} isn’t in a shipment`);
    const shipmentBoxId = shipmentBoxIdOf(tag);
    if (!shipmentBoxId) throw new Error("BoxTag doesn’t know this box’s number in the shipment.");
    const open = await source.listOpenShipments();
    if (!open.some((s) => s.shipment_id === tag.shipment_id)) {
      throw new Error("This shipment is no longer being built, so its boxes can’t be changed here.");
    }
    await source.removeBoxFromShipment(shipmentBoxId);
    return boxTagStore.takeOutOfShipment(
      id,
      `Taken out of ${tag.shipment_id} (box ${shipmentBoxId} deleted in ScanPower)`,
    );
  },

  /**
   * Marks the box Unpacked and, for a box at a location, updates ScanPower to
   * match where its items went: left there, moved to another location, or
   * taken out of stock. If ScanPower refuses, the box stays as it was.
   */
  async unpackBoxTag(id: string, plan: UnpackPlan, fromName?: string) {
    const tag = await boxTagStore.get(id);
    if (!tag) throw new Error(`Box ${id} was not found`);
    if (tag.status === "shipped") throw new Error(`Box ${id} is in a shipment and can’t be unpacked here`);
    if (tag.status === "unpacked") throw new Error(`Box ${id} was already unpacked`);

    const from = fromName ?? "its location";
    if (!tag.location_id) {
      return boxTagStore.unpack(
        id,
        tag.source_location_id
          ? `Unpacked before it was put away. Its items stay counted at ${from}`
          : "Unpacked before it was put away",
      );
    }
    if (plan.kind === "move") {
      await source.sendLocationCalls(moveCalls(tag, tag.location_id, plan.to.location_id));
      return boxTagStore.unpack(id, `Unpacked. It was at ${from}, and its items were moved to ${plan.to.location_name}`);
    }
    if (plan.kind === "remove") {
      await source.sendLocationCalls(removeFromShelfCalls(tag, tag.location_id));
      return boxTagStore.unpack(id, `Unpacked. It was at ${from}, and its items were taken out of stock`);
    }
    return boxTagStore.unpack(id, `Unpacked. It was at ${from}, and its items stay counted there`);
  },

  async resetDemo() {
    try {
      localStorage.removeItem("boxtag.location-items.v2.mock");
      localStorage.removeItem("boxtag.pack-templates.v1.mock");
    } catch {
      /* storage unavailable */
    }
    return boxTagStore.reset();
  },
};

function bind(s: ScanPowerSource): ScanPowerSource {
  return {
    listInventory: s.listInventory.bind(s),
    listLocations: s.listLocations.bind(s),
    listPackTemplates: s.listPackTemplates.bind(s),
    listPackTemplateItems: s.listPackTemplateItems.bind(s),
    createPackTemplate: s.createPackTemplate.bind(s),
    listOpenShipments: s.listOpenShipments.bind(s),
    listShipmentBoxItems: s.listShipmentBoxItems.bind(s),
    listLocationItems: s.listLocationItems.bind(s),
    listItemLocations: s.listItemLocations.bind(s),
    sendLocationCalls: s.sendLocationCalls.bind(s),
    addBoxToShipment: s.addBoxToShipment.bind(s),
    removeBoxFromShipment: s.removeBoxFromShipment.bind(s),
  };
}

/** ScanPower's box number for a shipped box; older records only have it in their history. */
export function shipmentBoxIdOf(tag: BoxTag) {
  if (tag.shipment_box_id) return tag.shipment_box_id;
  const note = [...tag.history].reverse().find((h) => h.type === "shipped")?.note ?? "";
  return note.match(/ as box (\d+)/)?.[1] ?? null;
}
