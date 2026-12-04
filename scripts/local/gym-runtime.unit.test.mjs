import { describe, expect, it } from "vitest";
import { gymRuntimeConfig } from "../../deployment/gym/runtime-config.mjs";

const database = "postgresql://synthetic:qa%40pass@localhost:5432/gym_test";
const environment = {
  GYM_DATABASE_URL: database,
  RENDER_EXTERNAL_URL: "https://academia-piloto.onrender.com",
  PORT: "10000",
};

describe("hosted Academia startup", () => {
  it("uses the Render origin and port without altering encoded database passwords", () => {
    expect(gymRuntimeConfig(environment)).toEqual({
      database,
      origin: environment.RENDER_EXTERNAL_URL,
      port: 10000,
    });
  });

  it("allows an explicit custom HTTPS domain", () => {
    expect(
      gymRuntimeConfig({
        ...environment,
        GYM_PUBLIC_ORIGIN: "https://academia.example.com",
      }).origin,
    ).toBe("https://academia.example.com");
  });

  it("retains the Railway fallback and local default port", () => {
    expect(
      gymRuntimeConfig({
        GYM_DATABASE_URL: database,
        RAILWAY_PUBLIC_DOMAIN: "academia.up.railway.app",
      }),
    ).toEqual({
      database,
      origin: "https://academia.up.railway.app",
      port: 3000,
    });
  });

  it.each([
    "",
    "invalid-origin-with-private-value",
    "http://academia-piloto.onrender.com",
    "https://academia-piloto.onrender.com/",
    "https://academia-piloto.onrender.com/academia",
    "https://user:private-value@academia-piloto.onrender.com",
    "https://academia-piloto.onrender.com?secret=private-value",
  ])(
    "rejects unsafe or noncanonical origins without printing them: %s",
    (origin) => {
      expect(() =>
        gymRuntimeConfig({ ...environment, RENDER_EXTERNAL_URL: origin }),
      ).toThrow(
        "Configure GYM_PUBLIC_ORIGIN com a origem HTTPS do app, sem caminho ou barra final.",
      );
    },
  );

  it("permits HTTP only on explicitly enabled test loopback", () => {
    const local = {
      ...environment,
      RENDER_EXTERNAL_URL: "http://127.0.0.1:3000",
    };
    expect(() => gymRuntimeConfig(local)).toThrow("GYM_PUBLIC_ORIGIN");
    expect(
      gymRuntimeConfig({ ...local, GYM_ALLOW_LOCAL_HTTP: "true" }).origin,
    ).toBe(local.RENDER_EXTERNAL_URL);
    expect(() =>
      gymRuntimeConfig({
        ...local,
        GYM_ALLOW_LOCAL_HTTP: "true",
        RENDER_EXTERNAL_URL: "ftp://localhost",
      }),
    ).toThrow("GYM_PUBLIC_ORIGIN");
  });

  it.each(["0", "1023", "65536", "3000.5", "not-a-port"])(
    "rejects invalid port %s",
    (port) => {
      expect(() => gymRuntimeConfig({ ...environment, PORT: port })).toThrow(
        "PORT inválida.",
      );
    },
  );

  it("rejects missing or non-PostgreSQL databases", () => {
    for (const value of [undefined, "sqlite:///private-value.sqlite"])
      expect(() =>
        gymRuntimeConfig({ ...environment, GYM_DATABASE_URL: value }),
      ).toThrow(
        "Configure GYM_DATABASE_URL com o banco exclusivo da Academia.",
      );
  });
});
