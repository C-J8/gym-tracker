import { describe, expect, it, vi } from "vitest";
import { proxyGymRequest } from "./proxy";

describe("Gym browser boundary", () => {
  it("forwards only a validated workout cursor", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const fetcher = vi.fn().mockImplementation(async () => Response.json([]));
    const request = (before: string) =>
      new Request(
        `https://gym.example/api/academia/workouts?before=${before}`,
        { headers: { cookie: "gym_access=token" } },
      );
    expect(
      (await proxyGymRequest(request(id), ["workouts"], { fetch: fetcher }))
        .status,
    ).toBe(200);
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("before")).toBe(
      id,
    );
    expect(
      (
        await proxyGymRequest(request("invalid"), ["workouts"], {
          fetch: fetcher,
        })
      ).status,
    ).toBe(422);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("requires authentication and same-origin writes for every group route", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [method, path] of [
      ["GET", "groups"],
      ["GET", `groups/${id}`],
      ["GET", `groups/${id}/events`],
      ["GET", "events"],
      ["GET", `events/${id}`],
      ["GET", "records"],
      ["GET", "social/activity"],
      ["POST", "schedule/copy-week"],
      ["PUT", "me"],
      ["PUT", `events/${id}`],
      ["DELETE", `events/${id}`],
      ["POST", `events/${id}/join`],
      ["POST", `events/${id}/leave`],
      ["POST", "groups"],
      ["POST", "groups/join"],
      ["POST", `groups/${id}/invite`],
      ["POST", `groups/${id}/leave`],
      ["DELETE", `groups/${id}`],
      ["PUT", `groups/${id}/checkins/${id}`],
      ["DELETE", `groups/${id}/checkins/${id}`],
    ]) {
      const fetcher = vi.fn(async () => Response.json({ ok: true }));
      const url = `https://gym.example/api/academia/${path}`;
      expect(
        (
          await proxyGymRequest(
            new Request(url, {
              method,
              headers: { origin: "https://gym.example" },
            }),
            path.split("/"),
            { fetch: fetcher },
          )
        ).status,
      ).toBe(401);
      expect(fetcher).not.toHaveBeenCalled();
      if (method !== "GET")
        expect(
          (
            await proxyGymRequest(
              new Request(url, {
                method,
                headers: {
                  origin: "https://evil.example",
                  cookie: "gym_access=token",
                },
              }),
              path.split("/"),
              { fetch: fetcher },
            )
          ).status,
        ).toBe(403);
      expect(
        (
          await proxyGymRequest(
            new Request(url, {
              method,
              headers: {
                origin: "https://gym.example",
                cookie: "gym_access=token",
              },
            }),
            path.split("/"),
            { fetch: fetcher },
          )
        ).status,
      ).toBe(200);
    }
  });
  it("protects weekly planning and keeps its mutations under same-origin checks", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ week_start: "2026-11-30", days: [], workouts: [] }),
      );
    const request = new Request(
      "https://gym.example/api/academia/schedule/week/2026-11-30",
      { headers: { cookie: "gym_access=token" } },
    );
    expect(
      (
        await proxyGymRequest(request, ["schedule", "week", "2026-11-30"], {
          fetch: fetcher,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await proxyGymRequest(
          new Request(request.url),
          ["schedule", "week", "2026-11-30"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(401);
    const write = (origin: string) =>
      new Request(`https://gym.example/api/academia/schedule/${id}`, {
        method: "PUT",
        headers: {
          origin,
          cookie: "gym_access=token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ revision: 0, day: "2026-12-03", kind: "rest" }),
      });
    expect(
      (
        await proxyGymRequest(
          write("https://elsewhere.example"),
          ["schedule", id],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await proxyGymRequest(write("https://gym.example"), ["schedule", id], {
          fetch: fetcher,
        })
      ).status,
    ).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("forwards completed history edits only with authentication and a valid origin", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ id, revision: 4 }));
    const request = (
      origin = "https://gym.example",
      cookie = "gym_access=token",
    ) =>
      new Request(`https://gym.example/api/academia/workouts/${id}/history`, {
        method: "PUT",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 3,
          workout_date: "2026-11-24",
          content: { name: "A", exercises: [] },
        }),
      });
    const response = await proxyGymRequest(
      request(),
      ["workouts", id, "history"],
      { fetch: fetcher },
    );
    expect(response.status).toBe(200);
    expect(fetcher.mock.calls[0][1].method).toBe("PUT");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).workout_date).toBe(
      "2026-11-24",
    );
    expect(
      (
        await proxyGymRequest(
          request("https://elsewhere.example"),
          ["workouts", id, "history"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await proxyGymRequest(
          request("https://gym.example", ""),
          ["workouts", id, "history"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("allows signup without a prior cookie and keeps the new session token HttpOnly", async () => {
    const token = "r".repeat(40);
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { access_token: token, expires_in: 86400 },
          { status: 201 },
        ),
      );
    const request = (origin = "https://gym.example") =>
      new Request("http://localhost:3000/api/academia/auth/register", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          display_name: "Nova pessoa",
          login: "nova",
          password: "senha de teste",
        }),
      });
    const response = await proxyGymRequest(request(), ["auth", "register"], {
      fetch: fetcher,
      publicOrigin: "https://gym.example",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ authenticated: true });
    expect(response.headers.get("Set-Cookie")).toContain(
      "HttpOnly; SameSite=Strict",
    );
    expect(response.headers.get("Set-Cookie")).toContain("; Secure");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(
      (
        await proxyGymRequest(
          request("https://elsewhere.example"),
          ["auth", "register"],
          { fetch: fetcher, publicOrigin: "https://gym.example" },
        )
      ).status,
    ).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("forwards authenticated same-origin workout deletion without allowing other delete routes", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const request = (
      origin = "https://gym.example",
      cookie = "gym_access=test-token",
    ) =>
      new Request(`https://gym.example/api/academia/workouts/${id}`, {
        method: "DELETE",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ revision: 3 }),
      });
    const valid = await proxyGymRequest(request(), ["workouts", id], {
      fetch: fetcher,
    });
    expect(valid.status).toBe(204);
    expect(fetcher.mock.calls[0][1].method).toBe("DELETE");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ revision: 3 });
    expect(
      (
        await proxyGymRequest(
          request("https://elsewhere.example"),
          ["workouts", id],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await proxyGymRequest(
          request("https://gym.example", ""),
          ["workouts", id],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(401);
    expect(
      (await proxyGymRequest(request(), ["routines", id], { fetch: fetcher }))
        .status,
    ).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("uses the configured HTTPS origin behind a proxy and rejects forged forwarded hosts", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ access_token: "a".repeat(40), expires_in: 86400 }),
      );
    const request = (origin: string) =>
      new Request("http://localhost:3000/api/academia/auth/login", {
        method: "POST",
        headers: {
          origin,
          host: "localhost:3000",
          "x-forwarded-host": "forged.example",
        },
      });
    const options = { fetch: fetcher, publicOrigin: "https://gym.example" };
    const valid = await proxyGymRequest(
      request("https://gym.example"),
      ["auth", "login"],
      options,
    );
    expect(valid.status).toBe(200);
    expect(valid.headers.get("Set-Cookie")).toContain("; Secure");
    const invalid = await proxyGymRequest(
      request("https://forged.example"),
      ["auth", "login"],
      options,
    );
    expect(invalid.status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("requires authentication for password changes and clears the cookie only after success", async () => {
    const request = () =>
      new Request("http://localhost/api/academia/auth/password", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          cookie: "gym_access=test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          current_password: "old test password",
          new_password: "new test password",
        }),
      });
    const success = await proxyGymRequest(request(), ["auth", "password"], {
      fetch: vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    });
    expect(success.status).toBe(204);
    expect(success.headers.get("Set-Cookie")).toContain("Max-Age=0");
    const failure = await proxyGymRequest(request(), ["auth", "password"], {
      fetch: vi
        .fn()
        .mockResolvedValue(
          Response.json({ detail: "Senha atual inválida." }, { status: 422 }),
        ),
    });
    expect(failure.status).toBe(422);
    expect(failure.headers.has("Set-Cookie")).toBe(false);
    const unauthenticated = new Request(
      "http://localhost/api/academia/auth/password",
      { method: "POST", headers: { origin: "http://localhost" } },
    );
    expect(
      (await proxyGymRequest(unauthenticated, ["auth", "password"])).status,
    ).toBe(401);
  });
  it("uses the browser host when Next normalizes its internal URL to localhost", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ available: true }));
    const response = await proxyGymRequest(
      new Request("http://localhost:3001/api/academia/auth/setup", {
        headers: { host: "127.0.0.1:3001", origin: "http://127.0.0.1:3001" },
        method: "POST",
      }),
      ["auth", "setup"],
      { fetch: fetcher, setupKey: "server-only" },
    );
    expect(response.status).toBe(200);
  });
  it("rejects cross-origin writes before reaching the API", async () => {
    const fetcher = vi.fn();
    const response = await proxyGymRequest(
      new Request("http://localhost/api/academia/auth/login", {
        method: "POST",
        headers: { origin: "https://elsewhere.example" },
      }),
      ["auth", "login"],
      { fetch: fetcher },
    );
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps bearer credentials out of JavaScript and private data out of shared caches", async () => {
    const token = "a".repeat(40);
    const response = await proxyGymRequest(
      new Request("https://app.example/api/academia/auth/login", {
        method: "POST",
        headers: {
          origin: "https://app.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ login: "test", password: "test-only" }),
      }),
      ["auth", "login"],
      {
        fetch: vi
          .fn()
          .mockResolvedValue(
            Response.json({ access_token: token, expires_in: 86400 }),
          ),
      },
    );
    expect(await response.json()).toEqual({ authenticated: true });
    expect(response.headers.get("Set-Cookie")).toContain(
      "HttpOnly; SameSite=Strict",
    );
    expect(response.headers.get("Set-Cookie")).toContain("Secure");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("requires login, limits paths and never forwards a client setup key", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ available: true }));
    expect(
      (
        await proxyGymRequest(
          new Request("http://localhost/api/academia/me"),
          ["me"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await proxyGymRequest(
          new Request("http://localhost/api/academia/docs"),
          ["docs"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await proxyGymRequest(
          new Request("http://localhost/api/academia/auth/setup", {
            headers: { "X-App-Setup-Key": "forged" },
          }),
          ["auth", "setup"],
          { fetch: fetcher },
        )
      ).status,
    ).toBe(404);
    await proxyGymRequest(
      new Request("http://localhost/api/academia/auth/setup"),
      ["auth", "setup"],
      { fetch: fetcher, setupKey: "server-only" },
    );
    expect(fetcher.mock.calls[0][1].headers.get("X-App-Setup-Key")).toBe(
      "server-only",
    );
  });
  it("reports a disconnected server without exposing its internal error", async () => {
    const response = await proxyGymRequest(
      new Request("http://localhost/api/academia/me", {
        headers: { cookie: "gym_access=token" },
      }),
      ["me"],
      {
        fetch: vi
          .fn()
          .mockRejectedValue(Error("private database connection string")),
      },
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("connection string");
  });
});
