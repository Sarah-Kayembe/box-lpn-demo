"use client";

import { useEffect, useRef, useState } from "react";
import { getBarcodeReader, PRODUCT_FORMATS } from "@/lib/barcode-reader";
import { Icon } from "./Icon";

/*
 * Phone camera scanning for packing. It keeps scanning until stopped and
 * passes on each barcode it reads. An item held in front of the camera counts
 * once: the same barcode only counts again after it has left the view, so the
 * packer moves each item past the camera.
 */

/** How long a barcode must be out of view before it can count again. */
const GONE_MS = 900;

function cameraProblem(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access is blocked. Allow the camera for this site in your browser settings, then try again.";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "Another app is using the camera. Close it and try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this device.";
  return "The camera couldn’t start. Try again, or use a scanner instead.";
}

export function PackCamera({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [lastRead, setLastRead] = useState<string | null>(null);
  const latest = useRef(onCode);
  latest.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let running = true;
    let lastCode = "";
    let lastSeen = 0;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!running || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const reader = await getBarcodeReader(PRODUCT_FORMATS);
        const tick = async () => {
          if (!running || !video.current) return;
          const found = await reader.detect(video.current).catch(() => []);
          const code = found[0]?.rawValue;
          const now = performance.now();
          if (code && running) {
            const stillInView = code === lastCode && now - lastSeen < GONE_MS;
            lastSeen = now;
            if (!stillInView) {
              lastCode = code;
              setLastRead(code);
              latest.current(code);
            }
          }
          setTimeout(tick, 120);
        };
        tick();
      } catch (e) {
        setProblem(cameraProblem(e));
      }
    })();

    return () => {
      running = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="mt-3 overflow-hidden rounded-[6px] border border-line bg-navy">
      {problem ? (
        <p className="bg-white p-4 text-sm font-semibold text-red-deep">{problem}</p>
      ) : (
        <div className="relative overflow-hidden">
          <video ref={video} className="aspect-[4/3] w-full object-cover" muted playsInline />
          {/* A guide box so people know where to hold the barcode */}
          <div className="pointer-events-none absolute inset-x-[12%] top-1/2 h-[28%] -translate-y-1/2 rounded-md border-2 border-white/90 shadow-[0_0_0_9999px_rgba(31,40,52,0.35)]" />
        </div>
      )}
      <div className="flex items-center gap-3 bg-white px-3 py-2">
        <p className="min-w-0 flex-1 truncate text-sm text-navy-soft">
          {lastRead ? (
            <>
              Last scan: <span className="font-mono font-semibold text-navy">{lastRead}</span>
            </>
          ) : (
            "Hold each product’s barcode inside the box, then move it away. Each one adds 1."
          )}
        </p>
        <button className="btn-ghost btn-sm" onClick={onClose}>
          <Icon name="close" size={16} />
          Stop
        </button>
      </div>
    </div>
  );
}
