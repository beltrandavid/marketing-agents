import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@marketing-agents/core", "@marketing-agents/db"],
};

export default nextConfig;
