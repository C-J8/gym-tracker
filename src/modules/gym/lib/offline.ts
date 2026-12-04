import type { Routine, Variant, Workout } from "./workout";
import type { AgendaWeek } from "./weekly-plan";

export type Person = {
  id: string;
  display_name: string;
  session_expires_at: string;
  profile_revision?: number;
  weekly_goal?: number;
  share_workout_name?: boolean;
};
export type GymData = {
  person: Person;
  catalog: Variant[];
  routines: Routine[];
  workouts: Workout[];
  agenda?: Record<string, AgendaWeek>;
};
export const activeOfflineKey = "gym:offline:active:v1";
const key = (userId: string) => `gym:offline:data:v1:${userId}`;

export function saveOfflineData(
  data: GymData,
  storage: Storage = localStorage,
  now = Date.now(),
) {
  const expires = Date.parse(data.person.session_expires_at);
  if (!Number.isFinite(expires) || expires <= now) {
    storage.removeItem(activeOfflineKey);
    return;
  }
  const serialized = JSON.stringify({
    version: 1,
    expiresAt: Math.min(expires, now + 86400_000),
    data,
  });
  if (new TextEncoder().encode(serialized).length > 3_000_000)
    throw Error("Dados grandes demais para guardar neste aparelho.");
  storage.setItem(key(data.person.id), serialized);
  storage.setItem(activeOfflineKey, data.person.id);
}

export function readOfflineData(
  storage: Storage = localStorage,
  now = Date.now(),
): GymData | null {
  try {
    const active = storage.getItem(activeOfflineKey);
    if (!active) return null;
    const saved = JSON.parse(storage.getItem(key(active)) || "null");
    if (
      saved?.version !== 1 ||
      saved.expiresAt <= now ||
      !Number.isFinite(saved.expiresAt) ||
      saved.data?.person?.id !== active ||
      !Array.isArray(saved.data.catalog) ||
      !Array.isArray(saved.data.routines) ||
      !Array.isArray(saved.data.workouts)
    )
      return null;
    const agenda = saved.data.agenda;
    if (
      agenda &&
      (typeof agenda !== "object" ||
        Array.isArray(agenda) ||
        !Object.values(agenda).every((value) => {
          const week = value as {
            week_start?: string;
            days?: unknown;
            workouts?: unknown;
          } | null;
          return (
            week &&
            typeof week.week_start === "string" &&
            Array.isArray(week.days) &&
            Array.isArray(week.workouts)
          );
        }))
    )
      return { ...saved.data, agenda: undefined };
    return saved.data;
  } catch {
    return null;
  }
}

export function clearOfflineData(
  userId?: string,
  storage: Storage = localStorage,
) {
  const active = storage.getItem(activeOfflineKey);
  if (userId) storage.removeItem(key(userId));
  if (!userId || active === userId) storage.removeItem(activeOfflineKey);
}
