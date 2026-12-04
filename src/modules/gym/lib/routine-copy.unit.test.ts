import { expect, it } from "vitest";
import { routineCopy } from "./routine-copy";
import type { Routine } from "./workout";

it("makes an independent unsaved routine while preserving targets, order, equipment identity and rest", () => {
  const source: Routine = {
    id: "original",
    revision: 7,
    content: {
      name: "Superior A",
      notes: "Nota",
      exercises: [
        {
          variant_id: "machine",
          rest_seconds: 90,
          sets: [{ number: 2, weight_kg: 30, reps: 8, done: true }],
        },
        {
          variant_id: "cardio",
          rest_seconds: 0,
          sets: [{ seconds: 1200, distance_km: 2.5 }],
        },
      ],
    },
  };
  const copy = routineCopy(source, "new-id");
  expect(copy.id).toBe("new-id");
  expect(copy.revision).toBe(0);
  expect(copy.content.name).toBe("Superior A (cópia)");
  expect(copy.content.exercises.map((row) => row.variant_id)).toEqual([
    "machine",
    "cardio",
  ]);
  expect(copy.content.exercises[0].sets[0]).toEqual({
    number: 2,
    weight_kg: 30,
    reps: 8,
  });
  expect(copy.content.exercises[1].sets[0]).toEqual({
    seconds: 1200,
    distance_km: 2.5,
  });
  copy.content.exercises[0].sets[0].weight_kg = 99;
  expect(source.content.exercises[0].sets[0].weight_kg).toBe(30);
  expect(source.revision).toBe(7);
});
