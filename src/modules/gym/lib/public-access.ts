/** A hosted Gym instance must never expose the unauthenticated local Planner. */
export function gymPublicPath(pathname: string): boolean {
  return (
    pathname === "/academia" ||
    [
      "/academia/manifest.webmanifest",
      "/academia/version.json",
      "/academia/sw.js",
      "/academia/icon-192.png",
      "/academia/icon-512.png",
      "/academia/icon.svg",
    ].includes(pathname) ||
    pathname.startsWith("/api/academia/") ||
    pathname.startsWith("/_next/static/")
  );
}
