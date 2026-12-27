"use client";

import { FormEvent, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, Loader2, MoreHorizontal, Pencil, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { normalizeIndianPhone } from "../../lib/crm/lead-import";
import { createClient } from "../../lib/supabase/client";

export type BusinessPhone = {
  id: string;
  phone_raw: string;
  phone_normalized: string;
  label: string;
  is_primary: boolean;
  consented_to_call: boolean;
  consented_at: string | null;
  consent_source: string | null;
  do_not_contact: boolean;
};

export type BusinessProfile = {
  id: string;
  company_name: string;
  branch_name: string;
  area: string;
  city: string;
  district: string;
  state: string;
  country: string;
  category: string;
  website: string | null;
  notes: string;
  source: string;
  business_phone_numbers: BusinessPhone[];
};

type DraftPhone = Pick<BusinessPhone, "phone_raw" | "phone_normalized" | "label" | "is_primary"> & { id?: string };
type Mode = "edit" | "consent" | "delete" | null;
const profileFields = [
  ["company_name", "Business name"], ["branch_name", "Branch"], ["category", "Category"],
  ["area", "Area"], ["city", "City"], ["district", "District"], ["state", "State"],
  ["country", "Country"], ["website", "Website"],
] as const;
type ProfileField = typeof profileFields[number][0] | "notes";
type DraftProfile = Record<ProfileField, string>;

function draftProfile(business: BusinessProfile | null): DraftProfile {
  return {
    company_name: business?.company_name ?? "", branch_name: business?.branch_name ?? "",
    category: business?.category ?? "", area: business?.area ?? "", city: business?.city ?? "",
    district: business?.district ?? "", state: business?.state ?? "", country: business?.country ?? "India",
    website: business?.website ?? "", notes: business?.notes ?? "",
  };
}

function normalizePhone(raw: string) {
  const india = normalizeIndianPhone(raw);
  if (india) return india;
  const compact = raw.trim().replace(/[\s()-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

export function BusinessActions({ business, client, onChanged }: {
  business: BusinessProfile | null;
  client: ReturnType<typeof createClient>;
  onChanged: (message: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [profile, setProfile] = useState<DraftProfile>(() => draftProfile(business));
  const [phones, setPhones] = useState<DraftPhone[]>([]);
  const [selectedPhoneId, setSelectedPhoneId] = useState("");
  const [consentStatus, setConsentStatus] = useState<"none" | "consented" | "dnc">("none");
  const [consentSource, setConsentSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const openEditor = () => {
    setProfile(draftProfile(business));
    setPhones((business?.business_phone_numbers ?? []).map((phone) => ({
      id: phone.id, phone_raw: phone.phone_raw, phone_normalized: phone.phone_normalized,
      label: phone.label, is_primary: phone.is_primary,
    })));
    setError("");
    setMode("edit");
  };
  const selectPhone = (id: string) => {
    const phone = business?.business_phone_numbers.find((item) => item.id === id);
    setSelectedPhoneId(id);
    setConsentStatus(phone?.do_not_contact ? "dnc" : phone?.consented_to_call ? "consented" : "none");
    setConsentSource("");
    setConfirmed(false);
  };
  const openConsent = () => {
    selectPhone(business?.business_phone_numbers.find((phone) => phone.is_primary)?.id ?? business?.business_phone_numbers[0]?.id ?? "");
    setError("");
    setMode("consent");
  };
  const openDelete = () => { setConfirmed(false); setError(""); setMode("delete"); };

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!profile.company_name.trim()) return setError("Business name is required.");
    const normalized = phones.map((phone) => ({ ...phone, phone_raw: phone.phone_raw.trim(), phone_normalized: normalizePhone(phone.phone_raw) }));
    if (normalized.some((phone) => !phone.phone_normalized)) return setError("Enter valid phone numbers in E.164 format.");
    if (normalized.length && normalized.filter((phone) => phone.is_primary).length !== 1) return setError("Choose one primary phone number.");
    if (new Set(normalized.map((phone) => phone.phone_normalized)).size !== normalized.length) return setError("The same phone number appears twice.");
    setBusy(true); setError("");
    try {
      const { error: saveError } = await client.rpc("crm_save_owned_business_profile", {
        p_business_id: business?.id ?? null,
        p_profile: Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value.trim()])),
        p_phones: normalized,
      });
      if (saveError) throw saveError;
      setMode(null);
      await onChanged(business ? "Business profile updated." : "Business profile added.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save the business profile."); }
    finally { setBusy(false); }
  };

  const saveConsent = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!selectedPhoneId || !confirmed || consentSource.trim().length < 5) return setError("Select a phone, confirm the change, and record a consent source (at least 5 characters).");
    setBusy(true); setError("");
    try {
      const { error: saveError } = await client.rpc("crm_set_business_phone_consent", {
        p_phone_id: selectedPhoneId,
        p_consented: consentStatus === "consented",
        p_do_not_contact: consentStatus === "dnc",
        p_source: consentSource.trim(),
      });
      if (saveError) throw saveError;
      setMode(null);
      await onChanged("Phone consent status updated and recorded.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not update consent."); }
    finally { setBusy(false); }
  };

  const deleteProfile = async () => {
    if (!business || !confirmed || busy) return;
    setBusy(true); setError("");
    try {
      const { error: deleteError } = await client.rpc("crm_archive_owned_business_profile", { p_business_id: business.id });
      if (deleteError) throw deleteError;
      setMode(null);
      await onChanged("Business profile removed from active leads. Call history was preserved.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not remove the business profile."); }
    finally { setBusy(false); }
  };

  return <>
    {business ? <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button type="button" aria-label={`Actions for ${business.company_name}`} className="rounded-md border border-line p-2 text-muted hover:bg-paper hover:text-ink focus:outline-none focus:ring-2 focus:ring-accent"><MoreHorizontal size={17} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-44 rounded-lg border border-line bg-panel p-1 text-sm text-ink shadow-xl">
        <DropdownMenu.Item onSelect={openEditor} className="flex cursor-pointer items-center gap-2 rounded px-3 py-2 outline-none data-[highlighted]:bg-paper"><Pencil size={14} />Edit profile</DropdownMenu.Item>
        <DropdownMenu.Item onSelect={openConsent} className="flex cursor-pointer items-center gap-2 rounded px-3 py-2 outline-none data-[highlighted]:bg-paper"><ShieldCheck size={14} />Manage consent</DropdownMenu.Item>
        <DropdownMenu.Separator className="my-1 h-px bg-line" />
        <DropdownMenu.Item onSelect={openDelete} className="flex cursor-pointer items-center gap-2 rounded px-3 py-2 text-danger outline-none data-[highlighted]:bg-rose-400/10"><Trash2 size={14} />Delete profile</DropdownMenu.Item>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root> : <button type="button" onClick={openEditor} className="inline-flex items-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-onaccent"><Plus size={15} />Add business</button>}

    <Dialog.Root open={mode !== null} onOpenChange={(open) => { if (!open && !busy) setMode(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(95vw,640px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-line bg-panel p-5 shadow-2xl">
          <div className="mb-4 flex items-start justify-between gap-3"><div><Dialog.Title className="text-lg font-semibold">{mode === "edit" ? business ? "Edit business profile" : "Add business" : mode === "consent" ? "Manage phone consent" : "Delete business profile"}</Dialog.Title><Dialog.Description className="mt-1 text-xs text-muted">{mode === "edit" ? "Save business details and phone numbers together." : mode === "consent" ? "Consent is recorded separately for each phone number." : "Remove this profile from active leads while keeping call history and audit records."}</Dialog.Description></div><Dialog.Close disabled={busy} aria-label="Close" className="rounded p-1 text-muted hover:text-ink"><X size={18} /></Dialog.Close></div>
          {error && <p role="alert" className="mb-4 rounded border border-rose-400/40 bg-rose-400/10 p-3 text-xs text-danger">{error}</p>}
          {mode === "edit" && <form onSubmit={(event) => void saveProfile(event)}>
            <div className="grid gap-3 sm:grid-cols-2">{profileFields.map(([key, label]) => <label key={key} className="block text-xs text-muted">{label}<input required={key === "company_name"} type="text" maxLength={key === "company_name" ? 200 : 500} value={profile[key]} onChange={(event) => setProfile((current) => ({ ...current, [key]: event.target.value }))} className="input mt-1 w-full" /></label>)}</div>
            <label className="mt-3 block text-xs text-muted">Notes<textarea maxLength={5000} rows={3} value={profile.notes} onChange={(event) => setProfile((current) => ({ ...current, notes: event.target.value }))} className="input mt-1 w-full" /></label>
            <div className="mt-5 border-t border-line pt-4"><div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-medium">Phone numbers</h3><button type="button" onClick={() => setPhones((current) => [...current, { phone_raw: "", phone_normalized: "", label: "main", is_primary: current.length === 0 }])} className="text-xs text-accent">+ Add phone</button></div>
              <p className="mb-3 text-xs text-muted">Changing a number revokes its previous call consent. Existing numbers stay linked to call history.</p>
              <div className="space-y-2">{phones.map((phone, index) => <div key={phone.id ?? `new-${index}`} className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-paper p-2"><label className="min-w-44 flex-1 text-[11px] text-muted">Phone<input inputMode="tel" required value={phone.phone_raw} onChange={(event) => setPhones((current) => current.map((item, i) => i === index ? { ...item, phone_raw: event.target.value } : item))} placeholder="+91…" className="input mt-1 w-full" /></label><label className="w-28 text-[11px] text-muted">Label<input value={phone.label} onChange={(event) => setPhones((current) => current.map((item, i) => i === index ? { ...item, label: event.target.value } : item))} className="input mt-1 w-full" /></label><label className="flex items-center gap-1 pb-2 text-xs"><input type="radio" name="primary-phone" checked={phone.is_primary} onChange={() => setPhones((current) => current.map((item, i) => ({ ...item, is_primary: i === index })))} />Primary</label>{!phone.id && <button type="button" aria-label="Remove new phone" onClick={() => setPhones((current) => current.filter((_, i) => i !== index).map((item, i, all) => all.some((entry) => entry.is_primary) ? item : { ...item, is_primary: i === 0 }))} className="pb-2 text-danger"><Trash2 size={15} /></button>}</div>)}{!phones.length && <p className="rounded border border-line p-3 text-xs text-muted">No phone number. This business will remain ineligible for calls.</p>}</div>
            </div>
            <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setMode(null)} disabled={busy} className="rounded border border-line px-4 py-2 text-sm">Cancel</button><button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded bg-accent px-4 py-2 text-sm font-medium text-onaccent">{busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}Save profile</button></div>
          </form>}
          {mode === "consent" && <form onSubmit={(event) => void saveConsent(event)} className="space-y-4">
            {business?.business_phone_numbers.length ? <><label className="block text-xs text-muted">Phone number<select value={selectedPhoneId} onChange={(event) => selectPhone(event.target.value)} className="input mt-1 w-full">{business.business_phone_numbers.map((phone) => <option key={phone.id} value={phone.id}>{phone.phone_normalized}{phone.is_primary ? " · Primary" : ""}</option>)}</select></label><div className="rounded border border-line bg-paper p-3 text-xs text-muted">Current: {business.business_phone_numbers.find((phone) => phone.id === selectedPhoneId)?.do_not_contact ? "Do not contact" : business.business_phone_numbers.find((phone) => phone.id === selectedPhoneId)?.consented_to_call ? "Consented" : "Not consented"}. {business.business_phone_numbers.find((phone) => phone.id === selectedPhoneId)?.consent_source ?? "No source recorded."}</div><label className="block text-xs text-muted">New status<select value={consentStatus} onChange={(event) => setConsentStatus(event.target.value as typeof consentStatus)} className="input mt-1 w-full"><option value="none">Not consented</option><option value="consented">Consented to calls</option><option value="dnc">Do not contact</option></select></label><label className="block text-xs text-muted">Source / evidence<input required minLength={5} maxLength={300} value={consentSource} onChange={(event) => setConsentSource(event.target.value)} placeholder="For example: recipient confirmed during a conversation" className="input mt-1 w-full" /></label><label className="flex items-start gap-2 text-xs text-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5" />I verified this status with the recipient or their documented request.</label><button type="submit" disabled={busy || !confirmed} className="inline-flex items-center gap-2 rounded bg-accent px-4 py-2 text-sm font-medium text-onaccent disabled:opacity-50">{busy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}Save consent status</button></> : <p className="text-sm text-muted">Add a phone number in Edit profile before recording consent.</p>}
          </form>}
          {mode === "delete" && <div className="space-y-4 text-sm"><p>Delete <strong>{business?.company_name}</strong> from active leads? Linked phone numbers and legacy leads will be blocked from calls; call history and recordings will remain available.</p><label className="flex items-start gap-2 text-xs text-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5" />I understand this profile will disappear from the active Leads page.</label><div className="flex justify-end gap-2"><button type="button" onClick={() => setMode(null)} disabled={busy} className="rounded border border-line px-4 py-2 text-sm">Cancel</button><button type="button" onClick={() => void deleteProfile()} disabled={!confirmed || busy} className="inline-flex items-center gap-2 rounded bg-rose-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{busy ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}Delete profile</button></div></div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
