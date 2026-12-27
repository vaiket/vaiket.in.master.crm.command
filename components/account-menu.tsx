"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Loader2, LogOut, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSupabase } from "./supabase-provider";

export function AccountMenu({ initials = "VA" }: { initials?: string }) {
  const supabase = useSupabase();
  const pathname = usePathname();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const logOut = async () => {
    setSigningOut(true);
    setError("");
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      window.location.replace("/login");
    } catch {
      setError("Could not log out. Please try again.");
      setSigningOut(false);
    }
  };

  return <div ref={rootRef} className="relative ml-1">
    <button ref={triggerRef} type="button" aria-label="Open account menu" aria-expanded={open} aria-controls="account-menu" onClick={() => { setOpen((current) => !current); setError(""); }} className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-paper text-xs font-semibold text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{initials.slice(0, 2).toUpperCase()}</button>
    {open && <div id="account-menu" aria-label="Account options" className="absolute right-0 top-full z-50 mt-2 w-48 rounded-xl border border-line bg-panel p-1.5 shadow-xl">
      <Link href="/profile" onClick={() => setOpen(false)} className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-sm text-ink hover:bg-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"><UserRound size={16} aria-hidden="true" />Profile</Link>
      <div className="my-1 border-t border-line" />
      <button type="button" disabled={signingOut} onClick={() => void logOut()} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-ink hover:bg-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60">{signingOut ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />}{signingOut ? "Logging out…" : "Log out"}</button>
      {error && <p role="alert" className="px-3 py-2 text-xs text-danger">{error}</p>}
    </div>}
  </div>;
}
