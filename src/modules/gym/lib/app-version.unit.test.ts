import { describe, expect, it, vi } from "vitest";
import { readAppVersion } from "./app-version";

describe("public app release check", () => {
  it("always bypasses caches and sends no account credentials", async () => {
    const version = "11111111-1111-4111-8111-111111111111";
    const fetcher = vi.fn().mockResolvedValue(Response.json({ version }));
    await expect(readAppVersion(fetcher)).resolves.toBe(version);
    expect(fetcher).toHaveBeenCalledWith(
      "/academia/version.json",
      expect.objectContaining({ cache: "no-store", credentials: "omit" }),
    );
  });
  it.each([
    new Response("", { status: 502 }),
    new Response("<html>Unavailable</html>"),
    Response.json({ version: "development" }),
    Response.json(null),
  ])("rejects unavailable or malformed release responses", async (response) => {
    await expect(
      readAppVersion(vi.fn().mockResolvedValue(response)),
    ).rejects.toThrow();
  });
});
