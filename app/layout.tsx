import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { SupabaseProvider } from "../components/supabase-provider";
import { RouteShell } from "../components/route-shell";
import { AppThemeProvider } from "../components/theme-provider";
const inter = localFont({ src: "../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", variable: "--font-inter", display: "swap", weight: "100 900" });
const geistMono = localFont({ src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2", variable: "--font-geist-mono", display: "swap", weight: "100 900" });
const devanagari = localFont({ src: "../node_modules/@fontsource-variable/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-wght-normal.woff2", variable: "--font-devanagari", display: "swap", weight: "100 900" });
export const metadata: Metadata = { title: "Vaiket AI CRM", description: "Private intelligence for your customer relationships." };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en" suppressHydrationWarning><body className={`${inter.variable} ${geistMono.variable} ${devanagari.variable}`}><AppThemeProvider><SupabaseProvider><RouteShell>{children}</RouteShell></SupabaseProvider></AppThemeProvider></body></html>; }
