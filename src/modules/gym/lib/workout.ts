export type Variant = {
  id: string;
  exercise: string;
  muscle_group: string;
  equipment: string;
  load_basis: string;
  location: string;
  tracking: "strength" | "duration" | "cardio";
  supports_distance: boolean;
};
export type Target = {
  number?: number;
  weight_kg?: number | string | null;
  reps?: number | null;
  seconds?: number | null;
  distance_km?: number | string | null;
  done?: boolean;
};
export type Exercise = {
  variant_id: string;
  sets: Target[];
  rest_seconds: number;
};
export type Content = {
  name: string;
  notes?: string | null;
  exercises: Exercise[];
};
export type Routine = { id: string; revision: number; content: Content };
export type Workout = {
  id: string;
  workout_date: string;
  name: string | null;
  source: string;
  status: "draft" | "in_progress" | "completed" | "cancelled";
  revision: number;
  started_at: string | null;
  completed_at: string | null;
  notes: string | null;
  routine_snapshot: {
    routine_id?: string;
    content?: Content;
    session_content?: Content;
    history_edit?: { edited: boolean };
  };
  content: Content;
  sets: (Target & {
    id: string;
    variant_id: string;
    position: number | null;
  })[];
};
export type LocalDraft = {
  userId: string;
  workoutId: string;
  revision: number;
  content: Content;
  restUntil: number | null;
  dirty: boolean;
  startRequest?: {
    id: string;
    workout_date: string;
    routine_id: string;
    routine_revision: number;
    planned_content: Content;
    started_at: string;
  };
  pendingAction?: "complete" | "cancel";
};

export const muscleColors: Record<string, string> = {
  Peito: "#80b7ff",
  Costas: "#f8b56d",
  Pernas: "#8ce2b4",
  Ombros: "#bf9cf6",
  Bíceps: "#ef9cca",
  Tríceps: "#f78d8d",
  Antebraço: "#74d6e5",
  Abdômen: "#e8d67d",
  Cardio: "#c0c8d7",
};

export function workoutFromStart(
  request: NonNullable<LocalDraft["startRequest"]>,
): Workout {
  return {
    id: request.id,
    workout_date: request.workout_date,
    name: request.planned_content.name,
    source: "app",
    status: "in_progress",
    revision: 0,
    started_at: request.started_at,
    completed_at: null,
    notes: request.planned_content.notes || null,
    routine_snapshot: {
      routine_id: request.routine_id,
      content: structuredClone(request.planned_content),
    },
    content: {
      ...request.planned_content,
      exercises: request.planned_content.exercises.map((exercise) => ({
        ...exercise,
        sets: [],
      })),
    },
    sets: [],
  };
}

export function localDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
}
export function duration(seconds: number) {
  const value = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(value / 60),
    rest = value % 60;
  return minutes ? `${minutes} min${rest ? ` ${rest} s` : ""}` : `${rest} s`;
}
export function formatSet(target: Target, variant?: Variant) {
  if (target.seconds != null)
    return `${duration(target.seconds)}${target.distance_km != null ? ` · ${Number(target.distance_km).toLocaleString("pt-BR")} km` : ""}`;
  const load = Number(target.weight_kg);
  const text =
    variant?.load_basis === "adicional"
      ? load
        ? `PC + ${load} kg`
        : "Peso corporal"
      : `${load.toLocaleString("pt-BR")} kg`;
  return `${text} × ${target.reps}`;
}
export function defaultSets(variant: Variant): Target[] {
  if (variant.tracking === "cardio")
    return [
      {
        number: 1,
        seconds: 1200,
        ...(variant.supports_distance ? { distance_km: null } : {}),
      },
    ];
  return Array.from({ length: 3 }, (_, index) =>
    variant.tracking === "duration"
      ? { number: index + 1, seconds: 60 }
      : {
          number: index + 1,
          weight_kg: variant.load_basis === "adicional" ? 0 : null,
          reps: 10,
        },
  );
}
export function validTarget(target: Target, variant: Variant, planned = false) {
  if (variant.tracking === "strength") {
    const weight = target.weight_kg == null ? null : Number(target.weight_kg);
    return (
      Number.isInteger(target.reps) &&
      target.reps! > 0 &&
      target.reps! <= 200 &&
      ((planned && weight === null) ||
        (weight !== null &&
          Number.isFinite(weight) &&
          Math.abs(weight * 100 - Math.round(weight * 100)) < 1e-7 &&
          weight <= 500 &&
          (weight >= 0.1 ||
            (weight === 0 && variant.load_basis === "adicional"))))
    );
  }
  return (
    Number.isInteger(target.seconds) &&
    target.seconds! > 0 &&
    target.seconds! <= 86400 &&
    (target.distance_km == null ||
      (variant.supports_distance &&
        Number.isFinite(Number(target.distance_km)) &&
        Math.abs(
          Number(target.distance_km) * 1000 -
            Math.round(Number(target.distance_km) * 1000),
        ) < 1e-7 &&
        Number(target.distance_km) >= 0 &&
        Number(target.distance_km) <= 1000))
  );
}
export function completedContent(draft: LocalDraft): Content {
  return {
    ...draft.content,
    exercises: draft.content.exercises.map((exercise) => ({
      ...exercise,
      sets: exercise.sets
        .filter((set) => set.done)
        .map((set) => {
          const entry = { ...set };
          delete entry.done;
          return entry;
        }),
    })),
  };
}
/** Targets and structure for this session; performed sets are sent separately. */
export function plannedContent(draft: LocalDraft): Content {
  return {
    ...draft.content,
    exercises: draft.content.exercises.map((exercise) => ({
      ...exercise,
      sets: exercise.sets.map((set) => {
        const target = { ...set };
        delete target.done;
        return target;
      }),
    })),
  };
}
export function contentKey(content: Content) {
  return JSON.stringify({
    name: content.name,
    notes: content.notes || null,
    exercises: (content.exercises || []).map((exercise) => ({
      variant_id: exercise.variant_id,
      rest_seconds: exercise.rest_seconds ?? 90,
      sets: exercise.sets
        .map((set, index) => ({
          number: set.number || index + 1,
          weight_kg: set.weight_kg == null ? null : Number(set.weight_kg),
          reps: set.reps ?? null,
          seconds: set.seconds ?? null,
          distance_km: set.distance_km == null ? null : Number(set.distance_km),
        }))
        .sort((a, b) => a.number - b.number),
    })),
  });
}
export function draftFromWorkout(workout: Workout, userId: string): LocalDraft {
  const plan =
    workout.routine_snapshot.session_content ||
    workout.routine_snapshot.content;
  const exercises = workout.content.exercises?.length
    ? workout.content.exercises
    : plan?.exercises || [];
  return {
    userId,
    workoutId: workout.id,
    revision: workout.revision,
    restUntil: null,
    dirty: false,
    content: {
      name: workout.name || plan?.name || "Treino",
      notes: workout.content.notes || plan?.notes,
      exercises: exercises.map((exercise) => {
        const planned =
          plan?.exercises.find(
            (item) => item.variant_id === exercise.variant_id,
          )?.sets || [];
        const actual = exercise.sets;
        const numbers = [
          ...new Set([
            ...planned.map((set, index) => set.number || index + 1),
            ...actual.map((set, index) => set.number || index + 1),
          ]),
        ].sort((a, b) => a - b);
        return {
          ...exercise,
          sets: numbers.map((number) => {
            const recorded = actual.find(
              (set, index) => (set.number || index + 1) === number,
            );
            return {
              ...(planned.find(
                (set, index) => (set.number || index + 1) === number,
              ) || {}),
              ...recorded,
              number,
              done: !!recorded,
            };
          }),
        };
      }),
    },
  };
}
export function historyExercises(workout: Workout): Exercise[] {
  if (
    workout.source === "app" ||
    workout.routine_snapshot?.history_edit?.edited
  )
    return workout.content.exercises || [];
  const grouped = new Map<string, Exercise>();
  for (const set of workout.sets) {
    if (!grouped.has(set.variant_id))
      grouped.set(set.variant_id, {
        variant_id: set.variant_id,
        rest_seconds: 90,
        sets: [],
      });
    grouped.get(set.variant_id)!.sets.push(set);
  }
  const timed = (workout.content.exercises || []).filter((exercise) =>
    exercise.sets.some((set) => set.seconds != null),
  );
  return [...grouped.values(), ...timed];
}

export function contentFromHistory(workout: Workout): Content {
  return {
    name: workout.name || "Treino",
    notes: workout.notes || workout.content.notes || null,
    exercises: historyExercises(workout).map((exercise) => ({
      variant_id: exercise.variant_id,
      rest_seconds: exercise.rest_seconds ?? 90,
      sets: exercise.sets.map((set, index) => ({
        number: set.number || index + 1,
        weight_kg: set.weight_kg ?? null,
        reps: set.reps ?? null,
        seconds: set.seconds ?? null,
        distance_km: set.distance_km ?? null,
      })),
    })),
  };
}

export class GymError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function gymRequest<T>(
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/academia/${path}`, {
      method,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  } catch {
    throw new GymError("Sem conexão. Seus registros locais foram mantidos.", 0);
  }
  if (response.status === 204) return undefined as T;
  if (
    response.status === 401 &&
    path !== "auth/login" &&
    typeof window !== "undefined"
  ) {
    window.dispatchEvent(new Event("gym:auth-expired"));
  }
  const unavailable =
    "Não foi possível conectar ao servidor de treinos. Tente novamente em instantes. Seus registros locais foram mantidos.";
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    // Gateways can return an empty body or HTML while the server is stopped.
  }
  if (!response.ok) {
    const detail =
      payload && typeof payload === "object" && "detail" in payload
        ? payload.detail
        : undefined;
    const disconnected = [502, 503, 504].includes(response.status);
    throw new GymError(
      disconnected
        ? unavailable
        : typeof detail === "string"
          ? detail
          : response.status === 401
            ? "Sua sessão expirou. Entre novamente."
            : response.status >= 500
              ? unavailable
              : "Confira os campos e tente novamente.",
      disconnected ? 503 : response.status,
    );
  }
  if (!payload || typeof payload !== "object")
    throw new GymError(unavailable, 503);
  return payload as T;
}
