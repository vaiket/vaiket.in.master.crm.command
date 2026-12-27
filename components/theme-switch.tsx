"use client";

import { useEffect, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

const modes = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

export function ThemeSwitch() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const Icon = mounted && resolvedTheme === "dark" ? Moon : Sun;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild><button type="button" className="icon-button" aria-label="Choose color theme" title="Choose color theme"><Icon size={17} aria-hidden="true" /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={8} className="z-[70] min-w-40 rounded-lg border border-line bg-panel p-1 text-sm text-ink shadow-soft" aria-label="Color theme">
      {modes.map(({ value, label, icon: ModeIcon }) => <DropdownMenu.Item key={value} onSelect={() => setTheme(value)} className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 outline-none data-[highlighted]:bg-paper"><ModeIcon size={15} aria-hidden="true" /><span className="flex-1">{label}</span>{mounted && theme === value && <Check size={14} className="text-accent" aria-hidden="true" />}</DropdownMenu.Item>)}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
