import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: { cpus: 1 },
  serverExternalPackages: ["ws"],
  distDir: process.env.VAIKET_UI_BUILD_DIR || (process.env.NODE_ENV === "development" ? ".next-dev" : ".next"),
};
export default nextConfig;
