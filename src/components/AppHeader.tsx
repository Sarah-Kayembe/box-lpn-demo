"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { currentUsername, signOut } from "@/lib/current-user";
import { IS_DEMO } from "@/lib/mode";
import { ExpiryBell } from "./ExpiryBell";

const links = [
  { href: "/", label: "Overview" },
  { href: "/pack", label: "Pack a box" },
  { href: "/boxes", label: "Boxes" },
  { href: "/locations", label: "Locations" },
  { href: "/scan", label: "Scan" },
];

export function AppHeader() {
  const pathname = usePathname();
  const onLogin = pathname === "/login";
  const [user, setUser] = useState<string | null>(null);

  useEffect(() => {
    if (!IS_DEMO && !onLogin) currentUsername().then(setUser);
  }, [onLogin]);

  return (
    <header className="sticky top-0 z-20 border-b border-line bg-white/90 backdrop-blur print:hidden">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <LogoMark />
          <span className="text-lg font-bold tracking-tight">BoxTag</span>
        </Link>

        {!onLogin && (
          <nav className="flex flex-wrap gap-1 text-sm">
            {links.map((link) => {
              const active =
                link.href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`rounded-full px-3.5 py-1.5 font-medium transition ${
                    active
                      ? "bg-sky-soft text-navy"
                      : "text-navy-soft hover:bg-sky-wash"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>
        )}

        <div className="ml-auto flex items-center gap-2">
          {!onLogin && <ExpiryBell />}
          {!IS_DEMO && user && (
            <>
              <span
                className="text-sm font-semibold text-navy"
                title="Signed in to ScanPower"
              >
                {user}
              </span>
              <button className="btn-ghost btn-sm" onClick={signOut}>
                Sign out
              </button>
            </>
          )}
          {IS_DEMO ? (
            <span className="inline-flex items-center rounded-full bg-butter px-3 py-1 text-[13px] font-bold text-white">
              Demo data
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full bg-mint px-3 py-1 text-[13px] font-bold text-white">
              Connected to ScanPower
            </span>
          )}
        </div>
      </div>
    </header>
  );
}

function LogoMark() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="2" y="7" width="28" height="20" rx="4" fill="#9BD5F2" />
      <path d="M2 13h28" stroke="#1F2834" strokeWidth="2" />
      <g fill="#1F2834">
        <rect x="7" y="17" width="2" height="6" />
        <rect x="11" y="17" width="1" height="6" />
        <rect x="14" y="17" width="3" height="6" />
        <rect x="19" y="17" width="1" height="6" />
        <rect x="22" y="17" width="2" height="6" />
      </g>
      <circle cx="26" cy="7" r="4" fill="#D64D41" />
    </svg>
  );
}
