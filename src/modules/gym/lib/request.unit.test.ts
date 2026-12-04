import { afterEach, describe, expect, it, vi } from "vitest";
import { GymError, gymRequest } from "./workout";

afterEach(() => vi.unstubAllGlobals());

function respond(body: string | null, status: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(body, { status })),
  );
}

describe("Gym responses during a server outage", () => {
  it.each([
    [502, ""],
    [503, "<html>Unavailable</html>"],
    [504, '{"detail":"internal gateway diagnostic"}'],
    [200, ""],
    [200, '{"id":'],
    [200, "<html>Unavailable</html>"],
    [200, "null"],
    [200, '"Unavailable"'],
  ])(
    "treats HTTP %i with %j as unavailable for offline recovery",
    async (status, body) => {
      respond(body, status);
      await expect(gymRequest("me")).rejects.toMatchObject({
        name: "Error",
        status: 503,
        message: expect.stringContaining("registros locais foram mantidos"),
      });
    },
  );

  it("does not report a save as successful when its response is truncated", async () => {
    respond('{"revision":', 200);
    await expect(
      gymRequest("workouts/test", "PUT", { revision: 2 }),
    ).rejects.toBeInstanceOf(GymError);
  });

  it("expires authentication even when the 401 response has no JSON body", async () => {
    const browser = new EventTarget();
    const expired = vi.fn();
    browser.addEventListener("gym:auth-expired", expired);
    vi.stubGlobal("window", browser);
    respond("", 401);
    await expect(gymRequest("me")).rejects.toMatchObject({
      status: 401,
      message: "Sua sessão expirou. Entre novamente.",
    });
    expect(expired).toHaveBeenCalledOnce();
  });

  it("does not expire an existing session on a failed login attempt", async () => {
    const browser = new EventTarget();
    const expired = vi.fn();
    browser.addEventListener("gym:auth-expired", expired);
    vi.stubGlobal("window", browser);
    respond('{"detail":"Login ou senha inválidos."}', 401);
    await expect(gymRequest("auth/login", "POST")).rejects.toMatchObject({
      status: 401,
      message: "Login ou senha inválidos.",
    });
    expect(expired).not.toHaveBeenCalled();
  });

  it("keeps conflict and validation errors distinct from offline failures", async () => {
    respond('{"detail":"Há alterações em outro aparelho."}', 409);
    await expect(gymRequest("workouts/test", "PUT")).rejects.toMatchObject({
      status: 409,
      message: "Há alterações em outro aparelho.",
    });
    respond('{"detail":[{"type":"missing"}]}', 422);
    await expect(gymRequest("routines", "PUT")).rejects.toMatchObject({
      status: 422,
      message: "Confira os campos e tente novamente.",
    });
  });

  it("accepts valid data and successful operations with no content", async () => {
    respond('{"id":"owner"}', 200);
    await expect(gymRequest("me")).resolves.toEqual({ id: "owner" });
    respond("[]", 200);
    await expect(gymRequest("workouts")).resolves.toEqual([]);
    respond(null, 204);
    await expect(gymRequest("auth/logout", "POST")).resolves.toBeUndefined();
  });
});
