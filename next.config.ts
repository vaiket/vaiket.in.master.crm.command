import type { NextConfig } from "next";
const nextConfig: NextConfig = { reactStrictMode: true, experimental: { cpus: 1 }, distDir: process.env.VAIKET_UI_BUILD_DIR || ".next" };
export default nextConfig;
