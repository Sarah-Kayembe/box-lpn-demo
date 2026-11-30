"use client";

import { useState } from "react";
import { fieldNote } from "@/lib/box-size";
import { Required } from "./Required";

/*
 * A box size or weight field. When a number can't be right (too small, too
 * big, not a number) the field turns red with a short note whenever it isn't
 * being typed in, and the number doesn't count until it's fixed. Nothing is
 * shown while typing, so typing 1 on the way to 12 isn't flagged, but a bad
 * number filled in by a template shows right away.
 */
export function MeasureInput({
  id,
  label,
  kind,
  value,
  onChange,
  required = false,
  className = "input",
  children,
}: {
  id: string;
  label: string;
  kind: "side" | "weight";
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const [typing, setTyping] = useState(false);
  const note = typing ? null : fieldNote(value, kind);
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
        {required && <Required />}
      </label>
      <input
        id={id}
        inputMode="decimal"
        className={`${className} ${note ? "!border-red-deep !bg-red-soft" : ""}`}
        aria-invalid={note ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
      />
      {note && (
        <p id={`${id}-note`} className="mt-1 text-xs font-bold text-red-deep">
          {note}
        </p>
      )}
      {children}
    </div>
  );
}
