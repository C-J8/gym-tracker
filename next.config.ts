import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.GYM_PUBLIC_MODE === "true" ? "standalone" : undefined,
  async headers() {
    return [
      {
        source: "/academia/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        source: "/academia/version.json",
        headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }],
      },
      {
        source: "/academia/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          { key: "Service-Worker-Allowed", value: "/academia" },
        ],
      },
    ];
  },
  // A development session must not replace the prepared daily-use build.
  distDir:
    process.env.GYM_MODE === "daily"
      ? ".next-daily"
      : process.env.GYM_MODE === "gym-app"
        ? ".next-gym"
        : process.env.GYM_MODE === "gym-test"
          ? ".next-gym-test"
          : ".next",
};

export default nextConfig;
