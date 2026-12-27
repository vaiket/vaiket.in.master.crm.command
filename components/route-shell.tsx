"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CrmShell } from "./crm-shell";

export function RouteShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // The dashboard and login already own their specialized outer layouts.
  if (pathname === "/" || pathname === "/login") return children;
  return <CrmShell>{children}</CrmShell>;
}
