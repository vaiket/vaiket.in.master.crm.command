"use client";
import { createContext, useContext, useMemo } from "react";
import { createClient } from "../lib/supabase/client";
const SupabaseContext = createContext<ReturnType<typeof createClient> | null>(null);
export function SupabaseProvider({ children }: { children: React.ReactNode }) { const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)); const client = useMemo(() => configured ? createClient() : null, [configured]); return <SupabaseContext.Provider value={client}>{children}</SupabaseContext.Provider>; }
export function useSupabase() { const client = useContext(SupabaseContext); if (!client) throw new Error("useSupabase must be used inside SupabaseProvider"); return client; }
