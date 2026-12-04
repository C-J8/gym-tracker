import { describe, expect, it } from "vitest";
import {
  formatSyncTime,
  hasPendingWorkout,
  readSyncOverview,
  recordSyncConfirmation,
  syncKey,
} from "./sync-status";
import type { GymData } from "./offline";
import type { LocalDraft, Workout } from "./workout";
import { eventDraftKey, eventKey } from "./events";
import { weekCopyKey } from "./week-copy";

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
const content = {
  name: "Superior",
  notes: null,
  exercises: [
    {
      variant_id: "machine",
      rest_seconds: 90,
      sets: [{ number: 2, weight_kg: 30, reps: 8 }],
    },
  ],
};
const data: GymData = {
  person: {
    id: "owner",
    display_name: "Pessoa",
    session_expires_at: "2026-12-05T00:00:00Z",
  },
  catalog: [],
  routines: [{ id: "routine", revision: 1, content }],
  workouts: [
    {
      id: "record",
      name: "Superior",
      notes: null,
      workout_date: "2026-12-01",
      source: "app",
      content,
      sets: [],
    } as unknown as Workout,
  ],
};
const draft = {
  userId: "owner",
  workoutId: "workout",
  revision: 1,
  content,
  dirty: true,
  restUntil: null,
} as LocalDraft;

describe("account synchronization overview", () => {
  it("shows pending week copies as manual confirmations, isolated by owner", () => {
    const store = storage();
    const pending = {
      id: "copy",
      source_week: "2026-11-30",
      destination_week: "2026-12-07",
      days: [
        {
          source_id: "plan",
          source_revision: 1,
          destination_id: null,
          destination_revision: 0,
        },
      ],
    };
    store.setItem(
      weekCopyKey("owner", pending.source_week),
      JSON.stringify(pending),
    );
    store.setItem(
      weekCopyKey("other", pending.source_week),
      JSON.stringify(pending),
    );
    const overview = readSyncOverview(data, null, store);
    expect(overview.pendingWorkout).toBe(false);
    expect(overview.localRecords).toHaveLength(1);
    expect(overview.localRecords[0]).toMatchObject({
      kind: "week-copy",
      target: "agenda-copy:2026-11-30",
    });
  });
  it("lists only changed event drafts for this owner and keeps manual saving separate", () => {
    const store = storage();
    const form = {
      id: "event",
      revision: 0,
      group_id: null,
      title: "",
      description: null,
      theme: "custom" as const,
      starts_on: "2026-12-03",
      ends_on: "2026-12-09",
      goal_type: null,
      goal_target: null,
      target: "event-new:personal",
    };
    const key = eventDraftKey("owner", form.target);
    store.setItem(key, JSON.stringify({ ...form, original: eventKey(form) }));
    expect(readSyncOverview(data, null, store).localRecords).toEqual([]);
    store.setItem(
      key,
      JSON.stringify({
        ...form,
        title: "Semana leve",
        original: eventKey(form),
      }),
    );
    store.setItem(eventDraftKey("other", form.target), store.getItem(key)!);
    store.setItem(key + ":previous", store.getItem(key)!);
    expect(readSyncOverview(data, null, store).localRecords).toEqual([
      { key, name: "Semana leve", kind: "event", target: form.target },
    ]);
    expect(readSyncOverview(data, null, store).pendingWorkout).toBe(false);
  });
  it("counts changed agenda drafts separately and opens the original day after rescheduling", () => {
    const store = storage();
    const plan = {
      id: "plan",
      revision: 1,
      day: "2026-12-03",
      kind: "routine" as const,
      routine_id: "routine",
      notes: null,
    };
    const withAgenda = {
      ...data,
      agenda: {
        "2026-11-30": { week_start: "2026-11-30", days: [plan], workouts: [] },
      },
    };
    const key = "gym:agenda:v1:owner:2026-12-03";
    store.setItem(key, JSON.stringify({ ...plan, original_day: plan.day }));
    expect(readSyncOverview(withAgenda, null, store).localRecords).toEqual([]);
    store.setItem(
      key,
      JSON.stringify({ ...plan, original_day: plan.day, day: "2026-12-08" }),
    );
    expect(
      readSyncOverview(withAgenda, null, store).localRecords[0],
    ).toMatchObject({ kind: "agenda", target: "agenda-edit:2026-12-03" });
    expect(readSyncOverview(withAgenda, null, store).pendingWorkout).toBe(
      false,
    );
    store.setItem(`${key}:previous`, "preserved backup");
    expect(readSyncOverview(withAgenda, null, store).unreadable).toBe(0);
  });
  it("counts one pending workout regardless of queued start, set edits and completion", () => {
    const pending = {
      ...draft,
      startRequest: {} as NonNullable<LocalDraft["startRequest"]>,
      pendingAction: "complete" as const,
    };
    expect(hasPendingWorkout(pending)).toBe(true);
    expect(readSyncOverview(data, pending, storage()).pendingWorkout).toBe(
      true,
    );
    expect(
      readSyncOverview(data, { ...draft, dirty: false }, storage())
        .pendingWorkout,
    ).toBe(false);
  });
  it("counts only changed editor drafts, ignoring blank forms, saved records and conflict backups", () => {
    const store = storage();
    store.setItem(
      "gym:routine:v1:owner:new",
      JSON.stringify({
        id: "new",
        revision: 0,
        content: { name: "", exercises: [] },
      }),
    );
    store.setItem(
      "gym:routine:v1:owner:routine",
      JSON.stringify(data.routines[0]),
    );
    store.setItem(
      "gym:history-edit:v1:owner:record",
      JSON.stringify({
        id: "record",
        revision: 1,
        content,
        workout_date: "2026-12-01",
      }),
    );
    store.setItem("gym:history-edit:v1:owner:record:previous", "broken backup");
    expect(readSyncOverview(data, null, store).localRecords).toEqual([]);
    store.setItem(
      "gym:routine:v1:owner:new",
      JSON.stringify({
        id: "new",
        revision: 0,
        content: { ...content, name: "Nova ficha" },
      }),
    );
    store.setItem(
      "gym:history-edit:v1:owner:record",
      JSON.stringify({
        id: "record",
        revision: 1,
        content,
        workout_date: "2026-12-02",
      }),
    );
    const overview = readSyncOverview(data, null, store);
    expect(overview.localRecords.map((item) => item.target).sort()).toEqual([
      "builder:new",
      "record-editor:record",
    ]);
    expect(overview.unreadable).toBe(0);
    expect(overview.pendingWorkout).toBe(false);
  });
  it("never shows another account's timestamps, workout queue or editor drafts", () => {
    const store = storage();
    recordSyncConfirmation("other", store, new Date("2026-12-03T12:00:00Z"));
    store.setItem(
      "gym:routine:v1:other:new",
      JSON.stringify({ id: "private", content }),
    );
    const result = readSyncOverview(data, { ...draft, userId: "other" }, store);
    expect(result.lastSyncedAt).toBeNull();
    expect(result.localRecords).toEqual([]);
    expect(result.pendingWorkout).toBe(false);
  });
  it("restores confirmations and pending work after reload without treating local writes as acknowledgements", () => {
    const store = storage();
    const at = "2026-12-03T12:00:00.000Z";
    recordSyncConfirmation("owner", store, new Date(at));
    store.setItem("gym:session:v1:owner", JSON.stringify(draft));
    expect(readSyncOverview(data, null, store)).toMatchObject({
      lastSyncedAt: at,
      pendingWorkout: true,
    });
    store.setItem(
      "gym:session:v1:owner",
      JSON.stringify({ ...draft, dirty: false }),
    );
    expect(readSyncOverview(data, null, store)).toMatchObject({
      lastSyncedAt: at,
      pendingWorkout: false,
    });
  });
  it("reports unreadable records and keeps their original data", () => {
    const store = storage();
    store.setItem("gym:session:v1:owner", "broken workout");
    store.setItem("gym:history-edit:v1:owner:record", "broken correction");
    store.setItem(syncKey("owner"), "broken confirmation");
    const result = readSyncOverview(data, null, store);
    expect(result.unreadable).toBe(2);
    expect(result.lastSyncedAt).toBeNull();
    expect(store.getItem("gym:session:v1:owner")).toBe("broken workout");
  });
  it("formats confirmation times in Sao Paulo", () => {
    expect(formatSyncTime("2026-12-04T01:30:00Z")).toContain("03/12/2026");
    expect(formatSyncTime("2026-12-04T01:30:00Z")).toContain("22:30");
    expect(formatSyncTime(null)).toContain("Não registrada");
  });
});
