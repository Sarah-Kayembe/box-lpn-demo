"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "@/components/Alert";
import { Toggle } from "@/components/Toggle";
import { Required } from "@/components/Required";
import { measure, missingForShipping, sizeProblems, sizeWarnings, fieldNote } from "@/lib/box-size";
import { MeasureInput } from "@/components/MeasureInput";
import { daysText, daysUntil, TOO_CLOSE_DAYS } from "@/lib/expiry";
import { BoxSizes } from "./BoxSizes";
import { IS_DEMO } from "@/lib/mode";
import { AddPill, QuantityPill } from "@/components/QuantityPill";
import { Icon } from "@/components/Icon";
import { ProductThumb } from "@/components/ProductThumb";
import { api } from "@/lib/api/client";
import { createPackTemplateBody } from "@/lib/api/payloads";
import { matchesBarcode } from "@/lib/api/scanpower-inventory";
import { saveFnskuPrint } from "@/lib/fnsku-print";
import {
  matchPackTemplate,
  sameSize,
  templatesForProducts,
  WEIGHT_TOLERANCE_LB,
  type MatchResult,
} from "@/lib/pack-template-match";
import Link from "next/link";
import { PackCamera } from "@/components/PackCamera";
import { canUseCamera } from "@/lib/barcode-reader";
import { scanFeedback } from "@/lib/scan-feedback";
import { useScannerKeys } from "@/lib/use-scanner-keys";
import type { BoxTag, BoxTagItem, InventoryItem, ItemLocation, Location, NewPackTemplate, PackTemplate, UnitOfMeasurement } from "@/lib/types";
import { sourceChoices, shortAt } from "@/lib/pack-source";

type Line = BoxTagItem & { requiresExpiration: boolean };

export default function PackPage() {
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);

  const [search, setSearch] = useState("");
  const [results, setResults] = useState<InventoryItem[]>([]);
  const [templates, setTemplates] = useState<PackTemplate[]>([]);
  // Off: pack a box. On: manage box sizes (templates with measurements only)
  const [sizeMode, setSizeMode] = useState(false);
  const [sizeId, setSizeId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [dims, setDims] = useState({ length: "", width: "", height: "" });
  const [unit] = useState<UnitOfMeasurement>("IN");
  const [weight, setWeight] = useState("");
  const [notes, setNotes] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  // What the last template added, so it can be undone
  const [applied, setApplied] = useState<{
    name: string;
    added: { sku: string; quantity: number }[];
    before: { dims: { length: string; width: string; height: string }; weight: string };
  } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // Sealed boxes, so scanning a box label on this page can be recognized
  const [boxes, setBoxes] = useState<BoxTag[]>([]);
  const [scanNotice, setScanNotice] = useState<
    | { kind: "box"; id: string; known: boolean }
    | { kind: "maybeBox"; sku: string; title: string; boxId: string; units: number }
    | { kind: "notFound"; code: string }
    | null
  >(null);
  // A template the packer chose to link even though the weight is off
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  // Checked after the page loads, since the server can't know about the camera
  const [cameraAvailable, setCameraAvailable] = useState(false);
  // Where the units are being taken from, e.g. the location a purchase order was received into
  const [locations, setLocations] = useState<Location[]>([]);
  const [stock, setStock] = useState<ItemLocation[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listPackTemplates().then(setTemplates);
    api.listBoxTags().then(setBoxes).catch(() => {});
    api.listLocations().then(setLocations).catch(() => {});
    api.listItemLocations().then(setStock).catch(() => {});
    setCameraAvailable(canUseCamera());
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    let live = true;
    api.listInventory(search).then((r) => live && setResults(r));
    return () => {
      live = false;
    };
  }, [search]);

  function addItem(inv: InventoryItem, count = 1) {
    setLines((current) => {
      const existing = current.find((l) => l.sku === inv.sku);
      if (existing) {
        return current.map((l) => (l.sku === inv.sku ? { ...l, quantity: l.quantity + count } : l));
      }
      return [
        ...current,
        {
          sku: inv.sku,
          fnsku: inv.fnsku,
          title: inv.product.title,
          quantity: count,
          expires: null,
          manufacturing_lot_code: null,
          image_url: inv.product.images?.[0] ?? null,
          asin: inv.product.asin ?? null,
          unit_weight_lb: inv.product.weight_lb ?? null,
          requiresExpiration: Boolean(inv.product.requires_expiration),
        },
      ];
    });
    setFlash(inv.sku);
    setTimeout(() => setFlash(null), 600);
  }

  /** The product a scanned code points to: an exact SKU, FNSKU, UPC or GTIN, or the only search result. */
  function productFor(code: string, list: InventoryItem[]) {
    const exact = list.find(
      (i) =>
        i.sku.toUpperCase() === code ||
        i.fnsku?.toUpperCase() === code ||
        matchesBarcode(code, [i.product.upc, ...(i.product.gtins ?? [])]),
    );
    return exact ?? (list.length === 1 ? list[0] : null);
  }

  /**
   * Looks a scanned code up in inventory. Cameras often read a 12-digit UPC as
   * 13 digits with a leading 0, so number codes are also tried without the
   * extra zeros and at the usual UPC and GTIN lengths.
   */
  async function lookUp(code: string) {
    const tries = [code];
    if (/^\d{8,14}$/.test(code)) {
      const bare = code.replace(/^0+/, "");
      tries.push(bare, bare.padStart(12, "0"), bare.padStart(14, "0"));
    }
    for (const t of [...new Set(tries)]) {
      const hit = productFor(t.toUpperCase(), await api.listInventory(t).catch(() => []));
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Handles one scan, from the scan box, a scanner anywhere on the page, or the
   * camera. A box label adds nothing; a product adds one unit.
   */
  async function handleCode(raw: string, loaded?: InventoryItem[]) {
    const code = raw.trim().toUpperCase();
    if (!code) return;

    // A box label (its ID barcode, or the QR link to its page) is not a product
    const boxId = code.match(/BT-\d+/)?.[0];
    if (boxId) {
      setScanNotice({ kind: "box", id: boxId, known: boxes.some((b) => b.box_tag_id === boxId) });
      scanFeedback("warn");
      return;
    }

    // The scan box already has its search results; other scans look the code up
    const match = loaded ? productFor(code, loaded) : await lookUp(raw.trim());
    if (!match) {
      if (!loaded) {
        setScanNotice({ kind: "notFound", code: raw.trim() });
        scanFeedback("warn");
      }
      return;
    }
    addItem(match);
    scanFeedback();
    // A single-SKU box label carries the product's FNSKU, so this may have been a whole box
    const sealed =
      match.fnsku?.toUpperCase() === code
        ? boxes.find(
            (b) =>
              (b.status === "packed" || b.status === "stored") && b.items.length === 1 && b.items[0].sku === match.sku,
          )
        : undefined;
    setScanNotice(
      sealed
        ? {
            kind: "maybeBox",
            sku: match.sku,
            title: match.product.title,
            boxId: sealed.box_tag_id,
            units: sealed.items[0].quantity,
          }
        : null,
    );
  }

  /** Scanners type the code into the scan box and press Enter. */
  function onScan(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    const code = search;
    const isBox = /BT-\d+/i.test(code);
    const matched = isBox || productFor(code.trim().toUpperCase(), results);
    if (matched) setSearch("");
    handleCode(code, results);
  }

  // A scanner used while the cursor is somewhere else on the page still counts
  useScannerKeys((code) => handleCode(code), "scan");

  /** Takes back the one unit a box-label scan added. */
  function undoOneUnit(sku: string) {
    setLines((current) =>
      current.map((l) => (l.sku === sku ? { ...l, quantity: l.quantity - 1 } : l)).filter((l) => l.quantity > 0),
    );
    setScanNotice(null);
  }

  function removeLine(sku: string) {
    setLines((current) => current.filter((l) => l.sku !== sku));
  }

  function updateLine(sku: string, change: Partial<Line>) {
    setLines((current) => current.map((l) => (l.sku === sku ? { ...l, ...change } : l)));
  }

  /** Templates set the box size and weight, and can also fill the box with their SKUs. */
  async function chooseTemplate(id: string) {
    setTemplateId(id);
    const t = templates.find((x) => x.pack_template_id === id);
    if (!t) return;
    const before = { dims, weight };
    setDims({ length: String(t.length), width: String(t.width), height: String(t.height) });
    // Starts from the template's weight; the packer can change it after weighing
    setWeight(t.weight != null ? String(t.weight) : "");

    const items = await api.listPackTemplateItems(id);
    const added = items.map(({ sku, quantity }) => ({ sku, quantity }));
    // Undo is offered only once the products are in, so it always has something to take back
    if (!items.length) return setApplied({ name: t.pack_template_name, added, before });
    const all = await api.listInventory();
    setLines((current) => {
      const next = current.map((l) => ({ ...l }));
      for (const ti of items) {
        const existing = next.find((l) => l.sku === ti.sku);
        if (existing) {
          existing.quantity += ti.quantity;
          continue;
        }
        const inv = all.find((i) => i.sku === ti.sku);
        next.push({
          sku: ti.sku,
          fnsku: inv?.fnsku ?? null,
          title: inv?.product.title ?? ti.sku,
          quantity: ti.quantity,
          expires: null,
          manufacturing_lot_code: null,
          image_url: inv?.product.images?.[0] ?? null,
          asin: inv?.product.asin ?? null,
          unit_weight_lb: inv?.product.weight_lb ?? null,
          requiresExpiration: Boolean(inv?.product.requires_expiration),
        });
      }
      return next;
    });
    setApplied({ name: t.pack_template_name, added, before });
  }

  /** Takes back what the last template added and restores the size and weight from before it. */
  function undoTemplate() {
    if (!applied) return;
    setLines((current) =>
      current
        .map((l) => {
          const took = applied.added.filter((a) => a.sku === l.sku).reduce((sum, a) => sum + a.quantity, 0);
          return took ? { ...l, quantity: l.quantity - took } : l;
        })
        .filter((l) => l.quantity > 0),
    );
    setDims(applied.before.dims);
    setWeight(applied.before.weight);
    setTemplateId("");
    setApplied(null);
  }

  /** Takes out the products the template added but keeps its size and weight. */
  function keepSizeOnly() {
    if (!applied) return;
    setLines((current) =>
      current
        .map((l) => {
          const took = applied.added.filter((a) => a.sku === l.sku).reduce((sum, a) => sum + a.quantity, 0);
          return took ? { ...l, quantity: l.quantity - took } : l;
        })
        .filter((l) => l.quantity > 0),
    );
    setApplied({ ...applied, added: [] });
  }

  function clearBox() {
    setLines([]);
    setDims({ length: "", width: "", height: "" });
    setWeight("");
    setNotes("");
    setTemplateId("");
    setApplied(null);
    setSourceId("");
    setConfirmClear(false);
  }


  // Sizes and weights outside the field limits don't count until they're fixed
  const side = (v: string) => measure(v, "side");
  const lb = (v: string) => measure(v, "weight");
  const badField =
    (["length", "width", "height"] as const).some((k) => fieldNote(dims[k], "side")) || !!fieldNote(weight, "weight");

  // Checked on every change, against the templates loaded when the page opened
  const match = useMemo(
    () =>
      matchPackTemplate(
        { length: side(dims.length), width: side(dims.width), height: side(dims.height), weight: lb(weight), items: lines },
        templates,
      ),
    [dims, weight, lines, templates],
  );

  // Templates holding exactly these products, offered before the size is typed
  const fits = templatesForProducts(lines, templates);
  const dimsNow = [side(dims.length), side(dims.width), side(dims.height)];
  const sizeTyped = dimsNow.every((n) => n !== null);
  const fitHere = sizeTyped
    ? fits.find((t) => sameSize(dimsNow as number[], [t.length, t.width, t.height]))
    : undefined;

  // What a new template would be, built from this box
  const newTemplate: NewPackTemplate = {
    pack_template_name: lines.length
      ? suggestTemplateName(lines)
      : `Box ${dims.length || "?"} × ${dims.width || "?"} × ${dims.height || "?"} in`,
    length: side(dims.length) ?? 0,
    width: side(dims.width) ?? 0,
    height: side(dims.height) ?? 0,
    unit_of_measurement: unit,
    weight: lb(weight),
    unit_of_weight: "LB",
    items: lines.map((l) => ({ sku: l.sku, quantity: l.quantity })),
  };

  // Templates with products come from boxes packed before; the rest are box sizes
  const productTemplates = templates.filter((t) => (t.items?.length ?? 0) > 0);
  // Smallest to largest, so similar sizes sit together
  const boxSizes = templates
    .filter((t) => !(t.items?.length ?? 0))
    .sort((a, b) => a.length * a.width * a.height - b.length * b.width * b.height);

  /** Fills in a saved box size without touching the products. */
  function applyBoxSize(size: PackTemplate | undefined) {
    setSizeId(size?.pack_template_id ?? "");
    if (!size) return;
    setDims({ length: String(size.length), width: String(size.width), height: String(size.height) });
    if (size.weight) setWeight(String(size.weight));
  }

  async function saveTemplate(template: NewPackTemplate) {
    const created = await api.createPackTemplate(template);
    setTemplates((current) => [...current, created]);
    return created;
  }

  const units = lines.reduce((s, l) => s + l.quantity, 0);
  const missingExpiry = lines.filter((l) => l.requiresExpiration && !l.expires);
  const expired = lines.filter((l) => l.expires && daysUntil(l.expires) < 0);
  const shortDated = lines.filter((l) => l.expires && daysUntil(l.expires) >= 0 && daysUntil(l.expires) < TOO_CLOSE_DAYS);

  // Size and weight: problems stop sealing, warnings don't
  const sizeNow = { length: side(dims.length), width: side(dims.width), height: side(dims.height), weight: lb(weight) };
  // What the products weigh together, when every one has a known weight
  const contentsLb = lines.every((l) => l.unit_weight_lb)
    ? lines.reduce((sum, l) => sum + (l.unit_weight_lb ?? 0) * l.quantity, 0)
    : null;
  const sizeBlockers = sizeProblems(sizeNow, units, contentsLb);
  const sizeNotes = sizeWarnings(sizeNow, units);
  const sizeMissing = missingForShipping(sizeNow);

  const source = locations.find((l) => l.location_id === sourceId) ?? null;
  const short = useMemo(() => (source ? shortAt(lines, stock, source.location_id) : []), [source, lines, stock]);
  const choices = sourceChoices(lines, stock, locations);

  const blocked =
    missingExpiry.length > 0 || expired.length > 0 || sizeBlockers.length > 0 || badField || short.length > 0;
  const canSave = lines.length > 0 && !blocked && !saving;

  const hint = useMemo(() => {
    if (!lines.length) return "Scan or search for an item to start packing.";
    if (missingExpiry.length) return `Add an expiration date for ${missingExpiry.map((l) => l.title).join(", ")}.`;
    if (expired.length) return `${expired.map((l) => l.title).join(", ")} ${expired.length > 1 ? "have" : "has"} expired. Take it out of the box or fix the date.`;
    if (badField) return "Fix the box size or weight marked in red.";
    if (short.length && source) {
      return `${source.location_name} has only ${short.map((s) => `${s.have} of ${s.title}`).join(", ")}. Lower the quantity or take them from another location.`;
    }
    if (sizeBlockers.length) return sizeBlockers[0];
    const ready = `${units} ${units === 1 ? "unit" : "units"} of ${lines.length} ${lines.length > 1 ? "products" : "product"}. Ready to seal.`;
    if (shortDated.length) {
      return `${ready} ${shortDated.map((l) => l.title).join(", ")} ${shortDated.length > 1 ? "have" : "has"} under ${TOO_CLOSE_DAYS} days left, too close for Amazon.`;
    }
    return ready;
  }, [lines, missingExpiry, expired, shortDated, sizeBlockers, badField, units, short, source]);

  async function seal() {
    setSaving(true);
    setError(null);
    try {
      const tag = await api.createBoxTag({
        items: lines.map((l) => ({
          sku: l.sku,
          fnsku: l.fnsku,
          title: l.title,
          quantity: l.quantity,
          expires: l.expires,
          manufacturing_lot_code: l.manufacturing_lot_code,
          image_url: l.image_url ?? null,
          unit_weight_lb: l.unit_weight_lb ?? null,
          asin: l.asin ?? null,
        })),
        pack_template_id:
          match.kind === "match"
            ? match.template.pack_template_id
            : match.kind === "weightOff" && acceptedId === match.template.pack_template_id
              ? acceptedId
              : templateId || null,
        length: side(dims.length),
        width: side(dims.width),
        height: side(dims.height),
        unit_of_measurement: unit,
        weight: lb(weight),
        unit_of_weight: "LB",
        notes: notes.trim(),
        source_location_id: source?.location_id ?? null,
      }, source?.location_name);
      router.push(`/boxes/${tag.box_tag_id}/label?new=1`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the box");
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Pack a box</h1>
        <p className="mt-1 text-sm text-navy-soft">
          Scan items into the box. When you seal it, BoxTag gives the box its own barcode so it can
          be stored now and shipped later.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_1.15fr]">
        {/* Inventory */}
        <section className="card min-w-0">
          <div className="flex items-end justify-between gap-3">
            <label className="label" htmlFor="scan">
              Scan or search inventory
            </label>
            {!cameraOn && cameraAvailable && (
              <button className="btn-ghost btn-sm mb-1.5" onClick={() => setCameraOn(true)}>
                <Icon name="camera" size={16} />
                Use camera
              </button>
            )}
          </div>
          {cameraOn && <PackCamera onCode={(c) => handleCode(c)} onClose={() => setCameraOn(false)} />}
          <input
            id="scan"
            ref={searchRef}
            className="input"
            placeholder="Scan a UPC or FNSKU, or type a SKU or product name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onScan}
            autoComplete="off"
          />
          {scanNotice?.kind === "notFound" && (
            <div className="mt-3">
              <Alert tone="error" title={`No product matches “${scanNotice.code}”`} onClose={() => setScanNotice(null)}>
                Check that this product is in ScanPower, or search for it by name.
              </Alert>
            </div>
          )}
          {scanNotice?.kind === "box" && (
            <div className="mt-3">
              <Alert tone="info" title={`That’s box ${scanNotice.id}`} onClose={() => setScanNotice(null)}>
                {scanNotice.known
                  ? "It’s already sealed, so nothing was added. Scan the products themselves to pack them."
                  : "That’s a box label, not a product, so nothing was added."}
                {scanNotice.known && (
                  <Link
                    href={`/boxes/${scanNotice.id}`}
                    className="ml-2 font-bold text-navy underline underline-offset-2"
                  >
                    Open box
                  </Link>
                )}
              </Alert>
            </div>
          )}
          {scanNotice?.kind === "maybeBox" && (
            <div className="mt-3">
              <Alert tone="warning" title={`Added 1 × ${scanNotice.title}`} onClose={() => setScanNotice(null)}>
                If you scanned the label of box {scanNotice.boxId} ({scanNotice.units}{" "}
                {scanNotice.units === 1 ? "unit" : "units"}) instead of a single item, undo this.
                <button
                  className="ml-2 font-bold text-navy underline underline-offset-2"
                  onClick={() => undoOneUnit(scanNotice.sku)}
                >
                  Undo
                </button>
              </Alert>
            </div>
          )}
          <ul className="mt-4 max-h-[460px] divide-y divide-line overflow-y-auto">
            {results.map((inv) => {
              const inBox = lines.find((l) => l.sku === inv.sku)?.quantity ?? 0;
              return (
              <li
                key={inv.sku}
                className={`flex flex-wrap items-center gap-3 border-l-4 py-3 pr-1 pl-3 transition ${
                  inBox ? "border-l-navy bg-sky-soft" : "border-l-transparent"
                }`}
              >
                <ProductThumb src={inv.product.images?.[0]} title={inv.product.title} size={44} />
                <div className="min-w-[11rem] flex-1">
                  <p className="truncate text-sm font-semibold">
                    {inv.product.title}
                  </p>
                  <p className="text-xs text-navy-soft">
                    {inv.sku} · {inv.fnsku}
                    {inv.product.upc && ` · UPC ${inv.product.upc}`}
                    {stockText(inv) && ` · ${stockText(inv)}`}
                    {inv.product.requires_expiration && (
                      <span className="ml-2 inline-flex items-center rounded-full bg-butter px-2 py-px font-bold text-white">
                        needs expiry date
                      </span>
                    )}
                  </p>
                </div>
                <div className="ml-auto">
                  {inBox ? (
                    <QuantityPill
                      value={inBox}
                      title={inv.product.title}
                      onChange={(n) => updateLine(inv.sku, { quantity: n })}
                      onRemove={() => removeLine(inv.sku)}
                    />
                  ) : (
                    <AddPill title={inv.product.title} onAdd={() => addItem(inv)} />
                  )}
                </div>
              </li>
              );
            })}
            {results.length === 0 && (
              <li className="py-6 text-center text-sm text-navy-soft">No items match “{search}”.</li>
            )}
          </ul>
        </section>

        {/* The box */}
        <section className="card flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[6px] bg-sky-wash px-3 py-2.5">
            <div className="min-w-0">
              <p className="font-bold">Box sizes only</p>
              <p className="text-xs text-navy-soft">
                {sizeMode ? "Saving measurements, no products." : "Turn on to save or pick a box size without packing."}
              </p>
            </div>
            <Toggle checked={sizeMode} onChange={setSizeMode} label="Box sizes only" />
          </div>

          {sizeMode ? (
            <>
              <h2 className="mt-4 text-lg font-bold">Box sizes</h2>
              <BoxSizes
                sizes={boxSizes}
                onUse={(size) => {
                  applyBoxSize(size);
                  setSizeMode(false);
                }}
                onCreate={async (size) => {
                  const created = await api.createPackTemplate(size);
                  setTemplates((current) => [...current, { ...created, items: [] }]);
                  return created;
                }}
              />
            </>
          ) : (
            <>
              <div className="mt-4 flex items-baseline justify-between">
                <h2 className="text-lg font-bold">This box</h2>
                <span className="flex items-baseline gap-3 text-sm text-navy-soft">
                  {units} {units === 1 ? "unit" : "units"}
                  {(lines.length > 0 || dims.length || weight) && (
                    <button
                      className={`font-semibold underline-offset-2 hover:underline ${confirmClear ? "text-red-deep" : "text-navy"}`}
                      onClick={() => {
                        if (confirmClear) return clearBox();
                        setConfirmClear(true);
                        setTimeout(() => setConfirmClear(false), 3000);
                      }}
                    >
                      {confirmClear ? "Tap again to clear" : "Clear box"}
                    </button>
                  )}
                </span>
              </div>

              <div className="mt-4">
                <label className="text-[15px] font-bold" htmlFor="template">
                  Start from a pack template <span className="font-normal text-navy-soft">(optional)</span>
                </label>
                <select
                  id="template"
                  className="input mt-1.5"
                  value={templateId}
                  onChange={(e) => chooseTemplate(e.target.value)}
                >
                  <option value="">No template</option>
                  {productTemplates.map((t) => (
                    <option key={t.pack_template_id} value={t.pack_template_id}>
                      {t.pack_template_name} ({t.length} × {t.width} × {t.height} in
                      {t.weight ? `, ${t.weight} lb` : ""})
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-sm text-navy-soft">
                  Templates from boxes you packed before. Fills in the products, size and weight.
                </p>
              </div>
              {applied && (
                <div className="mt-3">
                  <Alert tone="info" title={`Template “${applied.name}” applied`} onClose={() => setApplied(null)}>
                    {applied.added.length
                      ? `Added ${applied.added.reduce((sum, a) => sum + a.quantity, 0)} units and set the size and weight. Change anything that's different.`
                      : "Set the size and weight. Change anything that's different."}
                    <span className="mt-1 flex flex-wrap gap-x-4">
                      {applied.added.length > 0 && (
                        <button className="font-bold text-navy underline underline-offset-2" onClick={keepSizeOnly}>
                          Keep size only
                        </button>
                      )}
                      <button className="font-bold text-navy underline underline-offset-2" onClick={undoTemplate}>
                        Undo
                      </button>
                    </span>
                  </Alert>
                </div>
              )}

              <h3 className="mt-6 text-[15px] font-bold">Products in this box</h3>
              {lines.length === 0 ? (
                <div className="mt-2 rounded-[4px] border border-dashed border-[#c5d3dc] bg-sky-wash p-6 text-center text-sm text-navy-soft">
                  Nothing in the box yet. Scan or search for products to add them.
                </div>
              ) : (
                <ul className="mt-2 space-y-3">
                  {lines.map((l) => (
                    <li
                      key={l.sku}
                      className={`rounded-[4px] border border-l-4 border-sky-brand border-l-navy p-3 transition-colors duration-500 ${
                        flash === l.sku ? "bg-sky-brand/60" : "bg-sky-soft"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <ProductThumb src={l.image_url} title={l.title} size={40} />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold">{l.title}</p>
                          <p className="text-xs text-navy-soft">
                            {l.sku} · {l.fnsku}
                          </p>
                          {source && <StockAt line={l} stock={stock} location={source} />}
                        </div>
                        <QuantityPill
                          value={l.quantity}
                          title={l.title}
                          onChange={(n) => updateLine(l.sku, { quantity: n })}
                          onRemove={() => removeLine(l.sku)}
                          trashAtOne={false}
                        />
                        <button
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-navy-soft transition hover:bg-red-soft hover:text-red-deep"
                          onClick={() => removeLine(l.sku)}
                          aria-label={`Remove ${l.title} from the box`}
                          title="Remove from box"
                        >
                          <Icon name="trash" size={18} />
                        </button>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div>
                          <label className="label" htmlFor={`exp-${l.sku}`}>
                            Expires{" "}
                            {l.requiresExpiration ? (
                              <Required />
                            ) : (
                              <span className="font-normal text-navy-soft">(optional)</span>
                            )}
                          </label>
                          <input
                            id={`exp-${l.sku}`}
                            type="date"
                            className={`input ${l.requiresExpiration && !l.expires ? "border-red-brand/60" : ""}`}
                            value={l.expires ?? ""}
                            onChange={(e) => updateLine(l.sku, { expires: e.target.value || null })}
                          />
                          {l.expires && daysUntil(l.expires) < 0 && (
                            <p className="mt-1 text-xs font-semibold text-red-deep">
                              {daysText(daysUntil(l.expires))}. Can’t be packed.
                            </p>
                          )}
                          {l.expires && daysUntil(l.expires) >= 0 && daysUntil(l.expires) < TOO_CLOSE_DAYS && (
                            <p className="mt-1 text-xs font-semibold text-butter">
                              {daysText(daysUntil(l.expires))}. Too close for Amazon.
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="label" htmlFor={`lot-${l.sku}`}>
                            Lot code <span className="font-normal text-navy-soft">(optional)</span>
                          </label>
                          <input
                            id={`lot-${l.sku}`}
                            className="input"
                            value={l.manufacturing_lot_code ?? ""}
                            onChange={(e) =>
                              updateLine(l.sku, { manufacturing_lot_code: e.target.value || null })
                            }
                          />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {lines.length > 0 && locations.length > 0 && (
                <div className="mt-6">
                  <label className="text-[15px] font-bold" htmlFor="source">
                    Taking items from <span className="font-normal text-navy-soft">(optional)</span>
                  </label>
                  <select
                    id="source"
                    className="input mt-1.5"
                    value={sourceId}
                    onChange={(e) => setSourceId(e.target.value)}
                  >
                    <option value="">Not from a location</option>
                    {choices.map((c) => (
                      <option key={c.location.location_id} value={c.location.location_id}>
                        {c.location.location_name}
                        {c.label ? ` · ${c.label}` : ""}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-sm text-navy-soft">
                    {source
                      ? `When you put the box away, its items move from ${source.location_name} to that location.`
                      : "Choose where the items are now, such as where a purchase order was received. Putting the box away then moves them from there."}
                  </p>
                </div>
              )}

              <h3 className="mt-6 text-[15px] font-bold">Box size and weight</h3>
              {fits.length > 0 && !fitHere && (
                <div className="mt-2 space-y-2">
                  {fits.slice(0, 3).map((t) => (
                    <div
                      key={t.pack_template_id}
                      className="flex flex-wrap items-center gap-3 rounded-[4px] border border-l-4 border-sky-brand border-l-navy bg-sky-soft px-4 py-3"
                    >
                      <div className="min-w-[12rem] flex-1">
                        <p className="font-bold">“{t.pack_template_name}” fits these products</p>
                        <p className="text-sm text-navy-soft">
                          {t.length} × {t.width} × {t.height} in{t.weight ? `, about ${t.weight} lb` : ""}
                        </p>
                      </div>
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => {
                          setTemplateId("");
                          setSizeId("");
                          setDims({ length: String(t.length), width: String(t.width), height: String(t.height) });
                          if (t.weight != null) setWeight(String(t.weight));
                        }}
                      >
                        Use this size
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-2">
                <label className="label" htmlFor="box-size">
                  Use a saved box size <span className="font-normal text-navy-soft">(optional)</span>
                </label>
                <select
                  id="box-size"
                  className="input"
                  value={sizeId}
                  onChange={(e) => applyBoxSize(boxSizes.find((b) => b.pack_template_id === e.target.value))}
                >
                  <option value="">{boxSizes.length ? "Choose a box size" : "No box sizes saved yet"}</option>
                  {boxSizes.map((b) => (
                    <option key={b.pack_template_id} value={b.pack_template_id}>
                      {b.pack_template_name} ({b.length} × {b.width} × {b.height} in{b.weight ? `, ${b.weight} lb` : ""})
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-sm text-navy-soft">
                  Or type the measurements.{" "}
                  <button className="font-semibold text-navy underline underline-offset-2" onClick={() => setSizeMode(true)}>
                    Manage box sizes
                  </button>
                </p>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="grid grid-cols-3 gap-2 sm:col-span-2">
                  {(["length", "width", "height"] as const).map((k) => (
                    <MeasureInput
                      key={k}
                      id={k}
                      kind="side"
                      label={`${{ length: "Length", width: "Width", height: "Height" }[k]} (in)`}
                      value={dims[k]}
                      onChange={(v) => {
                        setTemplateId("");
                        setSizeId("");
                        setDims((d) => ({ ...d, [k]: v }));
                      }}
                    />
                  ))}
                </div>
                <MeasureInput id="weight" kind="weight" label="Weight (lb)" value={weight} onChange={setWeight}>
                  {fitHere?.weight != null && !weight.trim() && (
                    <p className="mt-1 text-xs font-semibold text-navy">
                      Weigh the box. “{fitHere.pack_template_name}” expects about {fitHere.weight} lb.
                    </p>
                  )}
                </MeasureInput>
                <div>
                  <label className="label" htmlFor="notes">
                    Notes <span className="font-normal text-navy-soft">(optional)</span>
                  </label>
                  <input
                    id="notes"
                    className="input"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>
              </div>

              {lines.length > 0 && sizeMissing.length > 0 && (
                <p className="mt-3 flex items-start gap-2 text-sm text-butter">
                  <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                  No {sizeMissing.join(" or ")} yet. You can seal now, but you’ll need them before this box can ship.
                </p>
              )}
              {sizeBlockers.map((w) => (
                <p key={w} className="mt-2 flex items-start gap-2 text-sm font-semibold text-red-deep">
                  <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                  {w}
                </p>
              ))}
              {sizeNotes.map((w) => (
                <p key={w} className="mt-2 text-sm text-butter">
                  {w}
                </p>
              ))}

              <TemplateMatch
                match={match}
                draft={newTemplate}
                onSave={saveTemplate}
                weight={lb(weight)}
                acceptedId={acceptedId}
                onAccept={setAcceptedId}
              />

              <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-4">
                <p className={`min-w-[14rem] flex-1 text-sm ${blocked ? "font-semibold text-red-deep" : "text-navy-soft"}`}>
                  {hint}
                </p>
                <button
                  className="btn-ghost"
                  disabled={!lines.length}
                  onClick={() => {
                    saveFnskuPrint(lines);
                    window.open("/labels/fnsku", "_blank");
                  }}
                >
                  <Icon name="printer" />
                  Print FNSKU labels ({units})
                </button>
                <button className="btn-accent" disabled={!canSave} onClick={seal}>
                  <Icon name="printer" />
                  {saving ? "Sealing…" : "Seal box and print label"}
                </button>
              </div>
              {error && <p className="mt-2 text-sm text-red-brand">{error}</p>}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

/** "48 on hand" for warehouse stock, "12 at Amazon" for FBA items, or nothing when unknown. */
function stockText(inv: InventoryItem) {
  if (inv.quantity != null) return `${inv.quantity} on hand`;
  if (inv.amazon_fulfillable != null) return `${inv.amazon_fulfillable} at Amazon`;
  return null;
}

/** Tells the packer whether this box matches one of the account's pack templates. */
function TemplateMatch({
  match,
  draft,
  onSave,
  weight,
  acceptedId,
  onAccept,
}: {
  match: MatchResult;
  draft: NewPackTemplate;
  onSave: (template: NewPackTemplate) => Promise<PackTemplate>;
  weight: number | null;
  acceptedId: string | null;
  onAccept: (id: string | null) => void;
}) {
  const [saved, setSaved] = useState<PackTemplate | null>(null);
  const [showSave, setShowSave] = useState(false);
  if (match.kind === "empty") return null;

  if (match.kind === "weightOff") {
    const t = match.template;
    const linked = acceptedId === t.pack_template_id;
    return (
      <div role="status" className="mt-5 rounded-[4px] border border-l-4 border-butter-edge bg-butter-soft px-4 py-3">
        <p className="font-bold text-butter-ink">
          {linked ? `Linked to “${t.pack_template_name}”` : `Weight differs from “${t.pack_template_name}”`}
        </p>
        <p className="text-sm text-navy-soft">
          {linked
            ? `The box keeps its own weight (${weight} lb). That’s what goes to Amazon.`
            : `Same products and size, but it expects about ${t.weight} lb and this box is ${weight} lb. Check nothing is missing.`}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          {linked ? (
            <button className="text-sm font-bold text-navy underline underline-offset-2" onClick={() => onAccept(null)}>
              Unlink
            </button>
          ) : (
            <button className="btn-primary btn-sm" onClick={() => onAccept(t.pack_template_id)}>
              Use “{t.pack_template_name}” anyway
            </button>
          )}
          {!linked && !showSave && (
            <button className="text-sm font-semibold text-navy underline underline-offset-2" onClick={() => setShowSave(true)}>
              Save as a new template instead
            </button>
          )}
        </div>
        {saved && <p className="mt-2 text-sm font-bold">Saved “{saved.pack_template_name}”.</p>}
        {!linked && showSave && (
          <SaveTemplateForm draft={draft} onSave={async (n) => setSaved({ ...(await onSave(n)), items: n.items })} />
        )}
      </div>
    );
  }

  if (match.kind === "incomplete") {
    return (
      <p className="mt-5 flex items-center gap-2 text-sm text-navy-soft">
        <Icon name="info" size={16} />
        Add the {match.missing.join(" and ")} to check this box against your pack templates.
      </p>
    );
  }

  if (match.kind === "match") {
    const t = match.template;
    return (
      <div role="status" className="mt-5 flex items-start gap-3 rounded-[4px] border border-l-4 border-sky-brand border-l-navy bg-sky-soft px-4 py-3">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-navy text-white">
          <Icon name="check" size={15} />
        </span>
        <div className="min-w-0">
          {saved?.pack_template_id === t.pack_template_id && (
            <p className="text-sm font-bold text-navy-soft">Template saved.</p>
          )}
          <p className="font-bold">Matches pack template “{t.pack_template_name}”</p>
          <p className="text-sm text-navy-soft">
            Same box size, SKUs and quantities, and the weight is within {WEIGHT_TOLERANCE_LB} lb of {t.weight} lb.
            The box will be saved with this template.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div role="status" className="mt-5 rounded-[4px] border border-dashed border-[#b9c8d2] bg-sky-wash px-4 py-3">
      <p className="font-bold">No pack template matches this box</p>
      <p className="text-sm text-navy-soft">
        None of your templates has this size, weight and these products. Save it as a template to reuse it next time.
      </p>
      {saved && (
        <p className="mt-2 text-sm font-bold">
          Saved “{saved.pack_template_name}”{saved.items?.length ? "" : " (size and weight only)"}.
        </p>
      )}
      <SaveTemplateForm draft={draft} onSave={async (t) => setSaved({ ...(await onSave(t)), items: t.items })} />
    </div>
  );
}

/**
 * Names and creates a pack template from the box being packed. With products
 * in the box, it asks whether the template keeps them or only the size.
 */
function SaveTemplateForm({
  draft,
  onSave,
}: {
  draft: NewPackTemplate;
  onSave: (template: NewPackTemplate) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(draft.pack_template_name);
  const [withProducts, setWithProducts] = useState(true);
  const sizeName = `Box ${draft.length} × ${draft.width} × ${draft.height} in`;
  const template: NewPackTemplate = { ...draft, pack_template_name: name.trim(), items: withProducts ? draft.items : [] };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCall, setShowCall] = useState(false);

  if (!open) {
    return (
      <button
        className="btn-primary btn-sm mt-3"
        onClick={() => {
          setName(withProducts ? draft.pack_template_name : sizeName);
          setOpen(true);
        }}
      >
        <Icon name="plus" size={16} />
        Save as pack template
      </button>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave(template);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save the template");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-2">
      {(draft.items ?? []).length > 0 && (
        <fieldset>
          <legend className="label">What should the template keep?</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {[
              { value: false, label: "Size and weight only" },
              { value: true, label: "Size, weight and products" },
            ].map((o) => (
              <label key={o.label} className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="template-keeps"
                  className="accent-navy"
                  checked={withProducts === o.value}
                  onChange={() => {
                    setWithProducts(o.value);
                    // Swap the suggested name too, unless it was edited
                    if (name === draft.pack_template_name || name === sizeName) {
                      setName(o.value ? draft.pack_template_name : sizeName);
                    }
                  }}
                />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="label" htmlFor="template-name">
        Template name
        <Required />
      </label>
      <input
        id="template-name"
        className="input"
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && name.trim() && save()}
      />
      <p className="text-sm text-navy-soft">
        {draft.length} × {draft.width} × {draft.height} in{draft.weight ? `, ${draft.weight} lb` : ""}
        {withProducts && (draft.items ?? []).length > 0 &&
          `, ${(draft.items ?? []).map((i) => `${i.quantity} × ${i.sku}`).join(", ")}`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary btn-sm" disabled={!name.trim() || busy} onClick={save}>
          {busy ? "Saving…" : "Save template"}
        </button>
        <button className="btn-ghost btn-sm" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
        {IS_DEMO && (
          <button
            className="ml-auto text-sm font-semibold text-navy-soft underline-offset-2 hover:underline"
            onClick={() => setShowCall((v) => !v)}
          >
            {showCall ? "Hide" : "Show"} the ScanPower API call
          </button>
        )}
      </div>
      {showCall && (
        <div className="rounded-[3px] border border-line bg-white p-3 text-xs">
          <p className="mb-1 font-mono font-semibold">POST /v3/pack-template</p>
          <pre className="max-h-56 overflow-auto font-mono text-[11px] leading-relaxed text-navy-soft">
            {JSON.stringify(createPackTemplateBody(template), null, 2)}
          </pre>
        </div>
      )}
      {error && <p className="text-sm text-red-brand">{error}</p>}
    </div>
  );
}

/** A readable default name, like "12 × Insulated Water Bottle 32 oz, Sage". */
function suggestTemplateName(lines: { quantity: number; title: string }[]) {
  const name = lines.map((l) => `${l.quantity} × ${l.title}`).join(" + ");
  return name.length > 80 ? `${name.slice(0, 78).trimEnd()}…` : name;
}

/** How many of a product the chosen location has, next to the product in the box. */
function StockAt({ line, stock, location }: { line: Line; stock: ItemLocation[]; location: Location }) {
  const have = stock
    .filter((r) => r.location_id === location.location_id && r.sku === line.sku)
    .reduce((sum, r) => sum + r.fulfillable, 0);
  if (have >= line.quantity) {
    return (
      <p className="mt-0.5 text-xs font-semibold text-navy">
        {have} at {location.location_name}
      </p>
    );
  }
  return (
    <p className="mt-0.5 text-xs font-semibold text-red-deep">
      {have ? `Only ${have}` : "None"} at {location.location_name}
    </p>
  );
}
