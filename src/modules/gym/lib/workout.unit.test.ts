import { describe, expect, it } from "vitest";
import {
  completedContent,
  contentKey,
  draftFromWorkout,
  historyExercises,
  localDate,
  validTarget,
  type LocalDraft,
  type Variant,
  type Workout,
} from "./workout";

describe("workout recovery", () => {
  it("shows imported cardio beside the original strength sets without creating kg/repetition records", () => {
    const strength = {
      variant_id: "strength",
      number: 1,
      weight_kg: "30",
      reps: 10,
    };
    const cardio = {
      variant_id: "cardio",
      rest_seconds: 0,
      sets: [{ number: 1, seconds: 1800 }],
    };
    const workout = {
      source: "whatsapp",
      sets: [strength],
      content: {
        name: "Treino importado",
        exercises: [
          { variant_id: "strength", rest_seconds: 90, sets: [strength] },
          cardio,
        ],
      },
    } as Workout;
    const result = historyExercises(workout);
    expect(result).toHaveLength(2);
    expect(result[0].sets).toEqual([strength]);
    expect(result[1]).toEqual(cardio);
    expect(result[1].sets[0].weight_kg).toBeUndefined();
  });
  const variant = { tracking: "strength", load_basis: "total" } as Variant;
  it("allows an unspecified planned load and requires an actual load", () => {
    expect(validTarget({ reps: 10, weight_kg: null }, variant, true)).toBe(
      true,
    );
    expect(validTarget({ reps: 10, weight_kg: null }, variant)).toBe(false);
    expect(validTarget({ reps: 10, weight_kg: 13.633 }, variant)).toBe(false);
    expect(validTarget({ reps: 10, weight_kg: 13.6 }, variant)).toBe(true);
    expect(
      validTarget(
        { reps: 10, weight_kg: 0 },
        { ...variant, load_basis: "adicional" },
      ),
    ).toBe(true);
  });
  it("retains the original set number when only the second set is performed", () => {
    const draft = {
      content: {
        name: "A",
        exercises: [
          {
            variant_id: "one",
            rest_seconds: 90,
            sets: [
              { number: 1, reps: 10, done: false },
              { number: 2, reps: 8, weight_kg: 30, done: true },
            ],
          },
        ],
      },
    } as LocalDraft;
    expect(completedContent(draft).exercises[0].sets).toEqual([
      { number: 2, reps: 8, weight_kg: 30 },
    ]);
  });
  it("merges saved sets with unperformed targets on another device", () => {
    const workout = {
      id: "w",
      revision: 3,
      name: "A",
      routine_snapshot: {
        content: {
          name: "A",
          exercises: [
            {
              variant_id: "v",
              rest_seconds: 90,
              sets: [
                { number: 1, reps: 10, weight_kg: 20 },
                { number: 2, reps: 10, weight_kg: 30 },
              ],
            },
          ],
        },
      },
      content: {
        name: "A",
        exercises: [
          {
            variant_id: "v",
            rest_seconds: 90,
            sets: [{ number: 2, reps: 8, weight_kg: "32" }],
          },
        ],
      },
    } as Workout;
    const draft = draftFromWorkout(workout, "person");
    expect(
      draft.content.exercises[0].sets.map((set) => [
        set.number,
        set.done,
        set.weight_kg,
      ]),
    ).toEqual([
      [1, false, 20],
      [2, true, "32"],
    ]);
    expect(contentKey(completedContent(draft))).toBe(
      contentKey(workout.content),
    );
  });
  it("formats the workout day in Sao Paulo rather than UTC", () => {
    expect(localDate(new Date("2026-11-23T01:30:00Z"))).toBe("2026-11-22");
  });
});
