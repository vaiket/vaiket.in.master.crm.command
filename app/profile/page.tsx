import { redirect } from "next/navigation";
import { createClient } from "../../lib/supabase/server";

export default async function ProfilePage() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) redirect("/login");

  const rawName = user.user_metadata?.full_name;
  const name = typeof rawName === "string" ? rawName.trim() : "";
  const email = user.email ?? "No work email on this account";
  const initials = (name || user.email || "VA")
    .split(/[\s@.]+/).filter(Boolean).slice(0, 2)
    .map((part) => part[0]).join("").toUpperCase();

  return <main className="min-h-full bg-paper p-5 text-ink sm:p-8">
    <div className="mx-auto max-w-3xl">
      <p className="text-xs font-medium uppercase tracking-widest text-accent">Account</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Your profile</h1>
      <p className="mt-2 text-sm text-muted">Details from your signed-in Vaiket account.</p>

      <section aria-label="Your account details" className="mt-7 overflow-hidden rounded-2xl border border-line bg-panel shadow-sm">
        <div className="flex items-center gap-4 border-b border-line p-6">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent/15 text-base font-semibold text-accent" aria-hidden="true">{initials}</span>
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{name || "Name not set"}</p>
            <p className="truncate text-sm text-muted">{email}</p>
          </div>
        </div>
        <dl className="divide-y divide-line px-6">
          <div className="grid gap-1 py-5 sm:grid-cols-[160px_1fr] sm:gap-4"><dt className="text-xs font-medium text-muted">Display name</dt><dd className="break-words text-sm">{name || "Name not set"}</dd></div>
          <div className="grid gap-1 py-5 sm:grid-cols-[160px_1fr] sm:gap-4"><dt className="text-xs font-medium text-muted">Work email</dt><dd className="break-all text-sm">{email}</dd></div>
        </dl>
      </section>
    </div>
  </main>;
}
