import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const configDir =
  typeof __dirname !== "undefined" ? __dirname : path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(configDir, "../..");

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
  },
  serverExternalPackages: ["bun:sqlite", "node:sqlite", "postgres", "pg"],
  outputFileTracingIncludes: {
    "/*": ["./app/fonts/**/*"],
  },
};

export default nextConfig;
