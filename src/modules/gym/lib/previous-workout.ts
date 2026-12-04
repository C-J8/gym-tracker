import {
  historyExercises,
  localDate,
  type Exercise,
  type Variant,
  type Workout,
} from "./workout";
import { variantKey } from "./catalog";

export function previousExercise(
  workouts: Workout[],
  catalog: Variant[],
  variant: Variant,
  currentId: string,
  before: string = localDate(),
): { workout: Workout; exercise: Exercise } | null {
  const candidates = workouts
    .filter(
      (workout) =>
        workout.id !== currentId &&
        workout.status === "completed" &&
        workout.workout_date <= before,
    )
    .sort(
      (a, b) =>
        b.workout_date.localeCompare(a.workout_date) ||
        (b.started_at || b.completed_at || "").localeCompare(
          a.started_at || a.completed_at || "",
        ),
    );
  for (const workout of candidates) {
    const exercise = historyExercises(workout).find((entry) => {
      const candidate = catalog.find((item) => item.id === entry.variant_id);
      return (
        candidate &&
        variantKey(candidate) === variantKey(variant) &&
        entry.sets.length > 0
      );
    });
    if (exercise) return { workout, exercise };
  }
  return null;
}

/** Copy targets only into unperformed matching series; never marks one as done. */
export function copyPreviousSets(
  current: Exercise,
  previous: Exercise,
): Exercise {
  return {
    ...current,
    sets: current.sets.map((set, index) => {
      if (set.done) return set;
      const number = set.number || index + 1;
      const old = previous.sets.find(
        (entry, position) => (entry.number || position + 1) === number,
      );
      return old
        ? {
            number,
            weight_kg: old.weight_kg ?? null,
            reps: old.reps ?? null,
            seconds: old.seconds ?? null,
            distance_km: old.distance_km ?? null,
            done: false,
          }
        : set;
    }),
  };
}
