import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWorkoutHistory } from "./load-data";

afterEach(() => vi.unstubAllGlobals());

describe("complete workout history", () => {
  it("loads records beyond the first 200 and forwards the last record as cursor", async () => {
    const first = Array.from({ length: 200 }, (_, i) => ({
      id: `workout-${i}`,
    }));
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json([{ id: "oldest" }]));
    vi.stubGlobal("fetch", fetcher);
    const records = await loadWorkoutHistory();
    expect(records).toHaveLength(201);
    expect(records.at(-1)?.id).toBe("oldest");
    expect(fetcher.mock.calls[1][0]).toBe(
      "/api/academia/workouts?before=workout-199",
    );
  });

  it("rejects an upstream that repeats the same page instead of looping forever", async () => {
    const page = Array.from({ length: 200 }, (_, i) => ({
      id: `workout-${i}`,
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json(page)),
    );
    await expect(loadWorkoutHistory()).rejects.toMatchObject({ status: 409 });
  });
});
