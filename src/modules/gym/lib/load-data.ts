import { normalizeCatalog } from "./catalog";
import {
  GymError,
  gymRequest,
  localDate,
  type Routine,
  type Variant,
  type Workout,
} from "./workout";
import { mondayOf, type AgendaWeek } from "./weekly-plan";
import type { GymData, Person } from "./offline";

export async function loadWorkoutHistory(): Promise<Workout[]> {
  const workouts: Workout[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  for (;;) {
    const page = await gymRequest<Workout[]>(
      before ? `workouts?before=${encodeURIComponent(before)}` : "workouts",
    );
    for (const workout of page) {
      if (seen.has(workout.id))
        throw new GymError(
          "O histórico mudou durante a consulta. Tente sincronizar novamente.",
          409,
        );
      seen.add(workout.id);
      workouts.push(workout);
    }
    if (page.length < 200) return workouts;
    before = page[page.length - 1].id;
  }
}

export async function loadGymData(
  person: Person,
): Promise<GymData & { agenda: Record<string, AgendaWeek> }> {
  const [catalog, routines, workouts, agenda] = await Promise.all([
    gymRequest<Variant[]>("catalog").then(normalizeCatalog),
    gymRequest<Routine[]>("routines"),
    loadWorkoutHistory(),
    gymRequest<AgendaWeek>(`schedule/week/${mondayOf(localDate())}`),
  ]);
  return {
    person,
    catalog,
    routines,
    workouts,
    agenda: { [agenda.week_start]: agenda },
  };
}
