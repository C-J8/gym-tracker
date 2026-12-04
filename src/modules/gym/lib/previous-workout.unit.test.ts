import { describe, expect, it } from "vitest";
import { previousExercise, copyPreviousSets } from "./previous-workout";
import {
  contentFromHistory,
  type Exercise,
  type Variant,
  type Workout,
} from "./workout";

const machine = {
  id: "machine",
  exercise: "Desenvolvimento",
  equipment: "Máquina",
  load_basis: "total",
  muscle_group: "Ombros",
  tracking: "strength",
  location: "",
  supports_distance: false,
} as Variant;
const dumbbell = {
  ...machine,
  id: "dumbbell",
  equipment: "Halter",
  load_basis: "por_halter",
} as Variant;
const exercise = {
  variant_id: machine.id,
  rest_seconds: 90,
  sets: [{ number: 2, weight_kg: 30, reps: 8 }],
} as Exercise;
const record = (
  id: string,
  day: string,
  variant = machine,
  status = "completed",
) =>
  ({
    id,
    workout_date: day,
    status,
    source: "app",
    content: {
      name: "A",
      exercises: [{ ...exercise, variant_id: variant.id }],
    },
    sets: [],
  }) as unknown as Workout;

describe("previous exercise reference", () => {
  it("selects the latest completed matching equipment and never a future or current session", () => {
    const workouts = [
      record("older", "2026-01-01"),
      record("latest", "2026-01-03"),
      record("dumbbell", "2026-01-04", dumbbell),
      record("open", "2026-01-05", machine, "in_progress"),
      record("future", "2026-01-07"),
    ];
    expect(
      previousExercise(
        workouts,
        [machine, dumbbell],
        machine,
        "current",
        "2026-01-06",
      )?.workout.id,
    ).toBe("latest");
    expect(
      previousExercise(
        workouts,
        [machine, dumbbell],
        machine,
        "latest",
        "2026-01-06",
      )?.workout.id,
    ).toBe("older");
    expect(
      previousExercise(
        workouts,
        [machine, dumbbell],
        { ...machine, id: "elsewhere", location: "Other gym" },
        "current",
        "2026-01-06",
      ),
    ).toBeNull();
  });
  it("preserves performed sets, series numbers and the plan while copying only pending targets", () => {
    const current = {
      ...exercise,
      sets: [
        { number: 1, weight_kg: 10, reps: 10, done: true },
        { number: 2, weight_kg: 20, reps: 10, done: false },
        { number: 3, weight_kg: 20, reps: 10 },
      ],
    };
    const copied = copyPreviousSets(current, exercise);
    expect(copied.sets[0]).toEqual(current.sets[0]);
    expect(copied.sets[1]).toMatchObject({
      number: 2,
      weight_kg: 30,
      reps: 8,
      done: false,
    });
    expect(copied.sets[2]).toEqual(current.sets[2]);
    expect(current.sets[1].weight_kg).toBe(20);
  });
  it("strips import database fields from editable content and preserves edited cardio", () => {
    const imported = {
      ...record("import", "2026-01-01"),
      source: "whatsapp",
      routine_snapshot: {},
      sets: [
        {
          id: "set",
          variant_id: machine.id,
          number: 2,
          position: 1,
          weight_kg: "30",
          reps: 8,
        },
      ],
    } as Workout;
    const cleaned = contentFromHistory(imported);
    expect(cleaned.exercises[0].sets[0]).toEqual({
      number: 2,
      weight_kg: "30",
      reps: 8,
      seconds: null,
      distance_km: null,
    });
    expect(cleaned.exercises[0].sets[0]).not.toHaveProperty("id");
    imported.routine_snapshot.history_edit = { edited: true };
    imported.content.exercises = [
      {
        variant_id: "cardio",
        rest_seconds: 0,
        sets: [{ number: 1, seconds: 1200 }],
      },
    ];
    expect(contentFromHistory(imported).exercises[0].sets[0].seconds).toBe(
      1200,
    );
  });
});
