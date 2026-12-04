import { describe, expect, it } from "vitest";
import {
  activeOfflineKey,
  clearOfflineData,
  readOfflineData,
  saveOfflineData,
  type GymData,
} from "./offline";
import { gymPublicPath } from "./public-access";

function storage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}
const now = Date.parse("2026-11-25T12:00:00Z");
const data: GymData = {
  person: {
    id: "owner",
    display_name: "Pessoa",
    session_expires_at: "2026-11-26T12:00:00Z",
  },
  catalog: [],
  routines: [],
  workouts: [],
};

describe("offline account data", () => {
  it("restores only the active account within its authenticated session lifetime", () => {
    const store = storage();
    saveOfflineData(data, store, now);
    expect(readOfflineData(store, now)).toEqual(data);
    expect(readOfflineData(store, now + 86400_000)).toBeNull();
    store.setItem(activeOfflineKey, "someone-else");
    expect(readOfflineData(store, now)).toBeNull();
    saveOfflineData(
      {
        ...data,
        person: {
          ...data.person,
          id: "new-owner",
          session_expires_at: "invalid",
        },
      },
      store,
      now,
    );
    expect(store.getItem(activeOfflineKey)).toBeNull();
  });
  it("removes offline access on logout and rejects corrupted storage", () => {
    const store = storage();
    saveOfflineData(data, store, now);
    clearOfflineData("owner", store);
    expect(readOfflineData(store, now)).toBeNull();
    store.setItem(activeOfflineKey, "owner");
    store.setItem("gym:offline:data:v1:owner", "invalid");
    expect(readOfflineData(store, now)).toBeNull();
  });
});
describe("hosted app boundary", () => {
  it("allows the app shell, its assets and authenticated API surface", () => {
    for (const pathname of [
      "/academia",
      "/academia/manifest.webmanifest",
      "/academia/version.json",
      "/academia/sw.js",
      "/_next/static/chunks/app.js",
      "/api/academia/me",
    ])
      expect(gymPublicPath(pathname)).toBe(true);
  });
  it("does not expose Planner, its actions, system status or the desktop dashboard", () => {
    for (const pathname of [
      "/semana",
      "/dia",
      "/atividades",
      "/api/status",
      "/api/health",
      "/academia/administracao",
      "/academia-extra",
      "/academia%2fadministracao",
    ])
      expect(gymPublicPath(pathname)).toBe(false);
  });
});
