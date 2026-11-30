"use client";

import { useEffect, useRef } from "react";

/*
 * Handheld and Zebra-style scanners "type" a barcode very fast and press
 * Enter. This catches those bursts anywhere on the page, so a scan still
 * counts when the cursor is in another field or on a button. Anything typed
 * into that field by the burst is put back the way it was.
 *
 * People type far slower than a scanner, so normal typing is left alone.
 */

/** Gap between keys, in milliseconds, that still counts as one scanner burst. */
const MAX_GAP_MS = 50;
const MIN_LENGTH = 4;

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isField(el: Element | null): el is Field {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** Puts a field's value back in a way React notices. */
function restore(el: Field, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/**
 * Calls onScan with each scanner burst. Skipped while the cursor is in the
 * element with ownFieldId, which handles its own scans.
 */
export function useScannerKeys(onScan: (code: string) => void, ownFieldId: string) {
  const latest = useRef(onScan);
  latest.current = onScan;

  useEffect(() => {
    let buffer = "";
    let lastKey = 0;
    let before: { el: Field; value: string } | null = null;

    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (active?.id === ownFieldId) {
        buffer = "";
        return;
      }
      const now = performance.now();
      if (now - lastKey > MAX_GAP_MS) {
        buffer = "";
        before = null;
      }
      lastKey = now;

      if (e.key === "Enter") {
        if (buffer.length >= MIN_LENGTH) {
          // Stop the Enter from pressing a button or submitting the field it landed in
          e.preventDefault();
          e.stopPropagation();
          if (before) restore(before.el, before.value);
          latest.current(buffer);
        }
        buffer = "";
        before = null;
        return;
      }
      if (e.key.length === 1) {
        if (!buffer) before = isField(active) ? { el: active, value: active.value } : null;
        buffer += e.key;
      }
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ownFieldId]);
}
