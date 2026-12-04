import {
  historyExercises,
  type Routine,
  type Variant,
  type Workout,
} from "./workout";

export type ScheduledDay = {
  id: string;
  day: string;
  kind: "routine" | "cardio" | "rest";
  routine_id: string | null;
  notes: string | null;
  revision: number;
};
export type AgendaWeek = {
  week_start: string;
  days: ScheduledDay[];
  workouts: Workout[];
};
export type ScheduleDraft = ScheduledDay & { original_day: string };
export const agendaDraftKey = (owner: string, day: string) =>
  `gym:agenda:v1:${owner}:${day}`;
export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000")) return false;
  const value = new Date(`${day}T12:00:00Z`);
  return (
    Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === day
  );
}
export function shiftDay(day: string, offset: number): string {
  const value = new Date(`${day}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return shiftDay(day, -((weekday + 6) % 7));
}
export function weekDays(day: string): string[] {
  const start = mondayOf(day);
  return Array.from({ length: 7 }, (_, index) => shiftDay(start, index));
}
export function scheduleKey(
  entry: Pick<ScheduledDay, "day" | "kind" | "routine_id" | "notes">,
): string {
  return JSON.stringify([
    entry.day,
    entry.kind,
    entry.routine_id || null,
    entry.notes?.trim() || null,
  ]);
}
export function routineHasCardio(
  routine: Routine,
  catalog: Variant[],
): boolean {
  return routine.content.exercises.some((exercise) =>
    catalog.some(
      (variant) =>
        variant.id === exercise.variant_id && variant.tracking === "cardio",
    ),
  );
}
export function workoutHasCardio(
  workout: Workout,
  catalog: Variant[],
): boolean {
  return historyExercises(workout).some(
    (exercise) =>
      catalog.some(
        (variant) =>
          variant.id === exercise.variant_id && variant.tracking === "cardio",
      ) && exercise.sets.some((set) => Number(set.seconds) > 0),
  );
}
export function matchedWorkouts(
  entry: ScheduledDay,
  workouts: Workout[],
  catalog: Variant[],
): Workout[] {
  if (entry.kind === "rest") return [];
  return workouts.filter(
    (workout) =>
      workout.status === "completed" &&
      workout.workout_date === entry.day &&
      (!entry.routine_id ||
        workout.routine_snapshot.routine_id === entry.routine_id) &&
      (entry.kind === "cardio"
        ? workoutHasCardio(workout, catalog)
        : !!entry.routine_id),
  );
}
export function cacheAgendaWeek(
  cache: Record<string, AgendaWeek> = {},
  week: AgendaWeek,
): Record<string, AgendaWeek> {
  const next = { ...cache };
  delete next[week.week_start];
  next[week.week_start] = week;
  return Object.fromEntries(Object.entries(next).slice(-8));
}

export function updateAgendaWorkout(
  cache: Record<string, AgendaWeek> = {},
  workout: Workout | null,
  id: string,
): Record<string, AgendaWeek> {
  return Object.fromEntries(
    Object.entries(cache).map(([start, week]) => {
      const workouts = week.workouts.filter((row) => row.id !== id);
      if (
        workout?.status === "completed" &&
        workout.workout_date >= start &&
        workout.workout_date < shiftDay(start, 7)
      )
        workouts.push(workout);
      return [start, { ...week, workouts }];
    }),
  );
}
export function scheduleName(
  entry: Pick<ScheduledDay, "kind" | "routine_id">,
  routines: Routine[],
): string {
  if (entry.kind === "rest") return "Descanso";
  return (
    routines.find((routine) => routine.id === entry.routine_id)?.content.name ||
    (entry.kind === "cardio" ? "Cardio" : "Ficha indisponível")
  );
}
