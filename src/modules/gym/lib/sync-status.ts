import {
  contentFromHistory,
  contentKey,
  formatDate,
  type LocalDraft,
} from "./workout";
import type { GymData } from "./offline";
import { scheduleKey, scheduleName, type ScheduleDraft } from "./weekly-plan";
import { eventKey } from "./events";
import { isCalendarDay } from "./weekly-plan";

export const localRecordsEvent = "gym:local-records-changed";
export const syncKey = (owner: string) => `gym:sync:v1:${owner}`;
export function notifyLocalRecordsChanged() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(localRecordsEvent));
}
export function hasPendingWorkout(draft: LocalDraft | null): boolean {
  return !!(draft?.dirty || draft?.startRequest || draft?.pendingAction);
}
export function recordSyncConfirmation(
  owner: string,
  storage: Storage = localStorage,
  now = new Date(),
) {
  storage.setItem(
    syncKey(owner),
    JSON.stringify({ owner, at: now.toISOString() }),
  );
  notifyLocalRecordsChanged();
}
export type PendingLocalRecord = {
  key: string;
  name: string;
  kind: "routine" | "history" | "agenda" | "event" | "week-copy";
  target: string | null;
};
export type SyncOverview = {
  owner: string;
  lastSyncedAt: string | null;
  pendingWorkout: boolean;
  localRecords: PendingLocalRecord[];
  unreadable: number;
};

export function readSyncOverview(
  data: GymData,
  draft: LocalDraft | null,
  storage: Storage = localStorage,
): SyncOverview {
  const owner = data.person.id;
  const result: SyncOverview = {
    owner,
    lastSyncedAt: null,
    pendingWorkout: draft?.userId === owner && hasPendingWorkout(draft),
    localRecords: [],
    unreadable: 0,
  };
  if (!draft || draft.userId !== owner) {
    try {
      const raw = storage.getItem(`gym:session:v1:${owner}`);
      if (raw) {
        const saved = JSON.parse(raw);
        if (
          saved?.userId !== owner ||
          typeof saved.workoutId !== "string" ||
          !Number.isInteger(saved.revision) ||
          !Array.isArray(saved.content?.exercises)
        )
          throw Error("Treino local inválido");
        result.pendingWorkout = hasPendingWorkout(saved);
      }
    } catch {
      result.unreadable++;
    }
  }
  try {
    const confirmation = JSON.parse(storage.getItem(syncKey(owner)) || "null");
    if (
      confirmation?.owner === owner &&
      typeof confirmation.at === "string" &&
      Number.isFinite(Date.parse(confirmation.at))
    )
      result.lastSyncedAt = confirmation.at;
  } catch {
    /* An unreadable timestamp must not imply synchronization. */
  }
  const routinePrefix = `gym:routine:v1:${owner}:`;
  const historyPrefix = `gym:history-edit:v1:${owner}:`;
  const agendaPrefix = `gym:agenda:v1:${owner}:`;
  const eventPrefix = `gym:event:v1:${owner}:`;
  const weekCopyPrefix = `gym:week-copy:v1:${owner}:`;
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (
        !key ||
        key.endsWith(":previous") ||
        (!key.startsWith(routinePrefix) &&
          !key.startsWith(historyPrefix) &&
          !key.startsWith(agendaPrefix) &&
          !key.startsWith(eventPrefix) &&
          !key.startsWith(weekCopyPrefix))
      )
        continue;
      try {
        const saved = JSON.parse(storage.getItem(key) || "null");
        if (key.startsWith(weekCopyPrefix)) {
          if (
            !saved ||
            typeof saved.id !== "string" ||
            !isCalendarDay(saved.source_week) ||
            !isCalendarDay(saved.destination_week) ||
            !Array.isArray(saved.days) ||
            !saved.days.length ||
            saved.days.length > 7
          )
            throw Error("Cópia de semana inválida");
          result.localRecords.push({
            key,
            name: `Cópia para a semana de ${formatDate(saved.destination_week)}`,
            kind: "week-copy",
            target: `agenda-copy:${saved.source_week}`,
          });
          continue;
        }
        if (key.startsWith(eventPrefix)) {
          if (
            !saved ||
            typeof saved.title !== "string" ||
            typeof saved.original !== "string" ||
            typeof saved.target !== "string" ||
            !/^event-(new|edit):/.test(saved.target)
          )
            throw Error("Evento inválido");
          if (eventKey(saved) !== saved.original)
            result.localRecords.push({
              key,
              name: saved.title.trim() || "Evento sem nome",
              kind: "event",
              target: saved.target,
            });
          continue;
        }
        if (key.startsWith(agendaPrefix)) {
          if (
            !saved ||
            typeof saved.id !== "string" ||
            !Number.isInteger(saved.revision) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(saved.original_day) ||
            !["routine", "cardio", "rest"].includes(saved.kind)
          )
            throw Error("Planejamento inválido");
          const draft = saved as ScheduleDraft;
          const remote = Object.values(data.agenda || {})
            .flatMap((week) => week.days)
            .find((item) => item.id === draft.id);
          const changed = remote
            ? scheduleKey(remote) !== scheduleKey(draft)
            : draft.revision > 0 ||
              draft.kind !== "routine" ||
              !!draft.routine_id ||
              !!draft.notes?.trim();
          if (changed)
            result.localRecords.push({
              key,
              name: `${scheduleName(draft, data.routines)} · ${draft.day}`,
              kind: "agenda",
              target: `agenda-edit:${draft.original_day}`,
            });
          continue;
        }
        if (
          !saved ||
          typeof saved.id !== "string" ||
          typeof saved.content?.name !== "string" ||
          !Array.isArray(saved.content.exercises)
        )
          throw Error("Rascunho inválido");
        const history = key.startsWith(historyPrefix);
        const remote = history
          ? data.workouts.find((item) => item.id === saved.id)
          : data.routines.find((item) => item.id === saved.id);
        const remoteContent = remote
          ? history
            ? contentFromHistory(remote as GymData["workouts"][number])
            : remote.content
          : null;
        const changed = remoteContent
          ? contentKey(saved.content) !== contentKey(remoteContent) ||
            (history &&
              saved.workout_date !==
                (remote as GymData["workouts"][number]).workout_date)
          : !!(
              saved.content.name.trim() ||
              saved.content.notes?.trim() ||
              saved.content.exercises.length
            );
        if (changed)
          result.localRecords.push({
            key,
            name: saved.content.name.trim() || "Sem nome",
            kind: history ? "history" : "routine",
            target: history
              ? remote
                ? `record-editor:${saved.id}`
                : null
              : `builder:${key.slice(routinePrefix.length)}`,
          });
      } catch {
        result.unreadable++;
      }
    }
  } catch {
    result.unreadable++;
  }
  return result;
}

export function formatSyncTime(value: string | null): string {
  return value
    ? new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "America/Sao_Paulo",
      }).format(new Date(value))
    : "Não registrada neste aparelho";
}
