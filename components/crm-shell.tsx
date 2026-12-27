"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity, Bot, BriefcaseBusiness, CalendarClock, ChevronDown, ChevronLeft,
  ChevronRight, FileText, LayoutDashboard, ListFilter, Menu, MessageCircle,
  Phone, Search, Settings2, ShieldCheck, Sparkles, Users, X,
  type LucideIcon,
} from "lucide-react";
import { ThemeSwitch } from "./theme-switch";

type NavItem = { label: string; href: string; icon: LucideIcon };
const groups: { id: string; label: string; items: NavItem[] }[] = [
  { id: "workspace", label: "Workspace", items: [
    { label: "Dashboard", href: "/", icon: LayoutDashboard },
    { label: "Leads", href: "/leads", icon: Users },
    { label: "Customer 360°", href: "/customers", icon: Users },
    { label: "Contacts", href: "/contacts", icon: Users },
    { label: "Sales Pipeline", href: "/sales-pipeline", icon: BriefcaseBusiness },
    { label: "Smart Lists", href: "/smart-lists", icon: ListFilter },
    { label: "Follow-ups", href: "/follow-ups", icon: CalendarClock },
  ] },
  { id: "ai", label: "AI & calling", items: [
    { label: "AI Agents", href: "/ai-agents", icon: Bot },
    { label: "Live Calling", href: "/live-calling", icon: Phone },
    { label: "Calling Queue", href: "/calling-queue", icon: Phone },
    { label: "Campaigns", href: "/campaigns", icon: Activity },
    { label: "Call History", href: "/call-history", icon: FileText },
    { label: "Recordings", href: "/recordings", icon: FileText },
  ] },
  { id: "tools", label: "Tools & insights", items: [
    { label: "Verification Centre", href: "/verification-centre", icon: ShieldCheck },
    { label: "WhatsApp", href: "/whatsapp", icon: MessageCircle },
    { label: "Knowledge Base", href: "/knowledge-base", icon: FileText },
    { label: "Knowledge Editor", href: "/knowledge-base/editor", icon: FileText },
    { label: "Analytics", href: "/analytics", icon: Activity },
    { label: "Integrations", href: "/integrations", icon: Settings2 },
  ] },
];

const allItems: NavItem[] = [...groups.flatMap((group) => group.items), { label: "Settings", href: "/settings", icon: Settings2 }];

export function CrmShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ workspace: true, ai: true, tools: true });
  const active = [...allItems].sort((a, b) => b.href.length - a.href.length)
    .find((item) => pathname === item.href || (item.href !== "/" && pathname.startsWith(`${item.href}/`)));
  const pageTitle = active?.label ?? "Vaiket AI CRM";

  useEffect(() => {
    try { setCollapsed(window.localStorage.getItem("vaiket-sidebar-collapsed") === "true"); } catch { /* private storage can be unavailable */ }
  }, []);
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      try { window.localStorage.setItem("vaiket-sidebar-collapsed", String(next)); } catch { /* sidebar still works */ }
      return next;
    });
  };

  return <div className="flex h-[100dvh] w-full overflow-hidden bg-paper text-ink">
    {mobileOpen && <button type="button" aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/55 lg:hidden" onClick={() => setMobileOpen(false)} />}
    <aside aria-label="Primary navigation" className={`fixed inset-y-0 left-0 z-40 flex h-[100dvh] w-[248px] shrink-0 flex-col border-r border-line bg-navy transition-[transform,width] duration-200 ease-out lg:relative lg:inset-auto lg:h-full ${mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"} ${collapsed ? "lg:w-16" : "lg:w-[248px]"}`}>
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-line px-3">
        <Link href="/" className={`flex min-w-0 items-center gap-2 rounded-lg p-1.5 ${collapsed ? "lg:mx-auto" : ""}`} title={collapsed ? "Vaiket AI CRM" : undefined} onClick={() => setMobileOpen(false)}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-onaccent"><Sparkles size={17} aria-hidden="true" /></span>
          <span className={`truncate text-sm font-semibold tracking-tight ${collapsed ? "lg:hidden" : ""}`}>Vaiket <span className="text-accent">AI CRM</span></span>
        </Link>
        <button type="button" className="icon-button lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><X size={18} /></button>
      </div>
      <nav aria-label="Workspace" className="crm-scroll min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-3">
        {groups.map((group) => {
          const groupActive = group.items.some((item) => item.href === active?.href);
          return <section key={group.id} className="min-w-0">
            <button type="button" aria-expanded={openGroups[group.id]} onClick={() => setOpenGroups((current) => ({ ...current, [group.id]: !current[group.id] }))} className={`mb-1 flex w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-[10px] font-semibold uppercase tracking-[.12em] text-muted hover:text-ink ${collapsed ? "lg:hidden" : ""} ${groupActive ? "text-accent" : ""}`}>
              {group.label}<ChevronDown size={13} className={`transition-transform ${openGroups[group.id] ? "" : "-rotate-90"}`} aria-hidden="true" />
            </button>
            <div className={`${openGroups[group.id] ? "" : collapsed ? "hidden lg:block" : "hidden"} space-y-0.5`}>
              {group.items.map(({ label, href, icon: Icon }) => <Link key={href} href={href} aria-current={active?.href === href ? "page" : undefined} aria-label={label} title={collapsed ? label : undefined} onClick={() => setMobileOpen(false)} className={`group flex min-h-9 items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${collapsed ? "lg:justify-center lg:px-0" : ""} ${active?.href === href ? "bg-accent/10 text-accent" : "text-muted hover:bg-paper hover:text-ink"}`}>
                <Icon size={17} strokeWidth={1.9} className="shrink-0" aria-hidden="true" /><span className={`truncate ${collapsed ? "lg:hidden" : ""}`}>{label}</span>
              </Link>)}
            </div>
          </section>;
        })}
      </nav>
      <div className="shrink-0 space-y-1 border-t border-line p-2">
        <Link href="/settings" aria-label="Settings" title={collapsed ? "Settings" : undefined} aria-current={active?.href === "/settings" ? "page" : undefined} className={`flex min-h-9 items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium ${collapsed ? "lg:justify-center lg:px-0" : ""} ${active?.href === "/settings" ? "bg-accent/10 text-accent" : "text-muted hover:bg-paper hover:text-ink"}`}><Settings2 size={17} strokeWidth={1.9} /><span className={collapsed ? "lg:hidden" : ""}>Settings</span></Link>
        <button type="button" onClick={toggleCollapsed} className="hidden min-h-9 w-full items-center gap-3 rounded-lg px-3 text-[13px] text-muted hover:bg-paper hover:text-ink lg:flex" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : undefined}>{collapsed ? <ChevronRight size={17} className="mx-auto" /> : <><ChevronLeft size={17} />Collapse sidebar</>}</button>
      </div>
    </aside>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" className="icon-button lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={20} /></button>
          <div className="flex min-w-0 items-center gap-2 text-sm"><span className="hidden text-muted sm:inline">Workspace</span><ChevronRight size={14} className="hidden text-muted sm:inline" /><span className="truncate font-medium">{pageTitle}</span></div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <div className="relative mr-2 hidden w-48 md:block xl:w-64"><Search size={15} className="absolute left-3 top-2.5 text-muted" aria-hidden="true" /><input aria-label="Search CRM" placeholder="Search CRM…" className="input h-9 py-1.5 pl-9" /></div>
          <ThemeSwitch />
          <Link href="/settings" aria-label="Account and settings" title="Account and settings" className="ml-1 flex h-9 w-9 items-center justify-center rounded-full border border-line bg-paper text-xs font-semibold text-accent">VA</Link>
        </div>
      </header>
      <div className="crm-content crm-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">{children}</div>
    </div>
  </div>;
}
