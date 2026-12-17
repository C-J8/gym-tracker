"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  completedContent,
  plannedContent,
  contentKey,
  defaultSets,
  draftFromWorkout,
  duration,
  formatDate,
  formatSet,
  GymError,
  gymRequest,
  historyExercises,
  localDate,
  muscleColors,
  validTarget,
  workoutFromStart,
  type LocalDraft,
  type Content,
  type Routine,
  type Target,
  type Workout,
} from "../lib/workout";
import { Muscles, WorkoutCard, SetFields } from "./shared-components";
import { RoutineBuilder } from "./routine-builder";
import { PasswordChange } from "./password-change";
import { HistoryView } from "./history-view";
import { AppInstall } from "./app-install";
import { Registration } from "./registration";
import { useAppUpdate } from "./use-app-update";
import { useRestAlarm } from "./use-rest-alarm";
import { normalizeCatalog } from "../lib/catalog";
import { loadGymData } from "../lib/load-data";
import { previousExercise, copyPreviousSets } from "../lib/previous-workout";
import { hasPendingWorkout, recordSyncConfirmation } from "../lib/sync-status";
import { useSyncOverview, SyncPreview, SyncStatus } from "./sync-status";
import { WeeklyPlanner } from "./weekly-planner";
import { CopyWeek } from "./copy-week";
import { GroupsView } from "./groups-view";
import { EventsView } from "./events-view";
import {
  HomeOverview,
  FriendsActivity,
  RecordsView,
  ProfileEditor,
} from "./personal-views";
import {
  cacheAgendaWeek,
  isCalendarDay,
  updateAgendaWorkout,
  mondayOf,
  shiftDay,
  type AgendaWeek,
  type ScheduledDay,
} from "../lib/weekly-plan";
import {
  activeOfflineKey,
  clearOfflineData,
  readOfflineData,
  saveOfflineData,
  type GymData,
  type Person,
} from "../lib/offline";

type Data = GymData;
type SyncState = "saved" | "pending" | "saving" | "conflict" | "error";
const draftKey = (id: string) => `gym:session:v1:${id}`;

function readDraft(userId: string): LocalDraft | null {
  try {
    const value = JSON.parse(localStorage.getItem(draftKey(userId)) || "null");
    return value?.userId === userId &&
      typeof value.workoutId === "string" &&
      Number.isInteger(value.revision) &&
      Array.isArray(value.content?.exercises)
      ? value
      : null;
  } catch {
    return null;
  }
}

export function GymApp({ hosted = false }: { hosted?: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [booting, setBooting] = useState(true);
  const [setup, setSetup] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [view, setView] = useState(() =>
    typeof window === "undefined"
      ? "home"
      : new URL(window.location.href).searchParams.has("convite")
        ? "groups:join"
        : new URL(window.location.href).searchParams.get("t") || "home",
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [manualSyncing, setManualSyncing] = useState(false);
  const [draft, setDraft] = useState<LocalDraft | null>(null);
  const currentDraft = useRef<LocalDraft | null>(null);
  const [syncState, setSyncState] = useState<SyncState>("saved");
  const [exerciseIndex, setExerciseIndex] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const restAlarm = useRestAlarm(
    draft,
    data?.person.id,
    clock,
    offline,
    booting,
  );
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const syncFlight = useRef<Promise<boolean> | null>(null);
  const syncGeneration = useRef(0);
  const navigationDepth = useRef(0);
  const verifiedOwner = useRef<string | null>(null);
  const reconnectFlight = useRef<Promise<boolean> | null>(null);
  const lastReconnect = useRef(0);
  const workoutChanges = useRef(0);
  const syncOverview = useSyncOverview(data, draft);
  const confirmSync = useCallback((owner: string) => {
    if (verifiedOwner.current !== owner) return;
    const local =
      currentDraft.current?.userId === owner
        ? currentDraft.current
        : readDraft(owner);
    if (hasPendingWorkout(local)) return;
    try {
      if (!local && localStorage.getItem(draftKey(owner))) return;
      recordSyncConfirmation(owner);
    } catch {
      /* Keep the previous confirmed time if storage is unavailable. */
    }
  }, []);
  const updateBlocked =
    busy ||
    booting ||
    !!draft ||
    view.startsWith("builder") ||
    view.startsWith("record-editor:") ||
    view.startsWith("agenda-edit:") ||
    view.startsWith("agenda-copy:") ||
    view.startsWith("event-new:") ||
    view.startsWith("event-edit:") ||
    view === "profile-edit" ||
    view === "groups:new" ||
    view === "groups:join" ||
    view.startsWith("share:") ||
    view.startsWith("group-share:") ||
    view === "password" ||
    registering ||
    recovering;
  const updates = useAppUpdate(updateBlocked);

  const storeDraft = useCallback((next: LocalDraft | null) => {
    currentDraft.current = next;
    setDraft(next);
    if (next) {
      try {
        localStorage.setItem(draftKey(next.userId), JSON.stringify(next));
      } catch {
        setError(
          "O navegador não conseguiu guardar o treino neste aparelho. Mantenha a página aberta até sincronizar.",
        );
      }
      if (next.startRequest)
        setData((previous) =>
          previous &&
          !previous.workouts.some((workout) => workout.id === next.workoutId)
            ? {
                ...previous,
                workouts: [
                  workoutFromStart(next.startRequest!),
                  ...previous.workouts,
                ],
              }
            : previous,
        );
    }
  }, []);

  const go = useCallback(
    (target: string, replace = false, options?: { scroll?: boolean }) => {
      const url = new URL(window.location.href);
      if (target !== "groups:join") url.searchParams.delete("convite");
      if (target === "home") url.searchParams.delete("t");
      else url.searchParams.set("t", target);
      if (replace) window.history.replaceState(null, "", url);
      else {
        window.history.pushState(null, "", url);
        navigationDepth.current++;
      }
      setView(target);
      setError("");
      setNotice("");
      setCancelConfirm(false);
      setDeleteConfirm(null);
      if (options?.scroll !== false)
        window.scrollTo({ top: 0, behavior: "instant" });
    },
    [],
  );

  const refresh = useCallback(async () => {
    const person = await gymRequest<Person>("me");
    verifiedOwner.current = person.id;
    const result = await loadGymData(person);
    const [agenda] = Object.values(result.agenda);
    const cached = readOfflineData();
    setData((previous) => ({
      ...result,
      agenda: cacheAgendaWeek(
        previous?.person.id === person.id
          ? previous.agenda
          : cached?.person.id === person.id
            ? cached.agenda
            : undefined,
        agenda,
      ),
    }));
    setOffline(false);
    confirmSync(person.id);
    return result;
  }, [confirmSync]);

  const loadAgenda = useCallback(
    async (start: string): Promise<AgendaWeek> => {
      const owner = verifiedOwner.current;
      const generation = syncGeneration.current;
      let week: AgendaWeek | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const changes = workoutChanges.current;
        const received = await gymRequest<AgendaWeek>(`schedule/week/${start}`);
        if (changes === workoutChanges.current) {
          week = received;
          break;
        }
      }
      if (!week)
        throw new GymError(
          "Seus registros mudaram. Tente carregar a semana novamente.",
          409,
        );
      if (
        !owner ||
        generation !== syncGeneration.current ||
        verifiedOwner.current !== owner
      )
        throw new GymError("Entre novamente para carregar sua agenda.", 401);
      const loadedWeek = week;
      setData((previous) =>
        previous?.person.id === owner
          ? {
              ...previous,
              agenda: cacheAgendaWeek(previous.agenda, loadedWeek),
            }
          : previous,
      );
      confirmSync(owner);
      return week;
    },
    [confirmSync],
  );

  async function agendaChanged(row: ScheduledDay, removed = false) {
    setData((previous) =>
      previous
        ? {
            ...previous,
            agenda: Object.fromEntries(
              Object.entries(previous.agenda || {}).map(([key, week]) => {
                const days = week.days.filter((item) => item.id !== row.id);
                if (!removed && row.day >= key && row.day < shiftDay(key, 7))
                  days.push(row);
                return [key, { ...week, days }];
              }),
            ),
          }
        : previous,
    );
    await loadAgenda(mondayOf(row.day)).catch(() => {});
    go(`agenda:${row.day}`, true, { scroll: row.day !== view.split(":")[1] });
    setNotice(removed ? "Planejamento removido." : "Planejamento salvo.");
  }

  const boot = useCallback(async () => {
    try {
      const result = await refresh();
      if (currentDraft.current?.userId !== result.person.id) {
        currentDraft.current = null;
        setDraft(null);
      }
      const local = readDraft(result.person.id);
      if (local) {
        if (local.startRequest) {
          storeDraft(local);
          setSyncState("pending");
          return true;
        }
        const remote =
          result.workouts.find((item) => item.id === local.workoutId) ||
          (await gymRequest<Workout>(`workouts/${local.workoutId}`));
        if (remote.status === "completed" || remote.status === "cancelled") {
          if (
            local.dirty &&
            contentKey(remote.content) !== contentKey(completedContent(local))
          ) {
            storeDraft(local);
            setSyncState("conflict");
            return false;
          } else {
            localStorage.removeItem(draftKey(local.userId));
            storeDraft(null);
            setSyncState("saved");
          }
        } else if (remote.revision !== local.revision) {
          if (
            contentKey(remote.content) ===
              contentKey(completedContent(local)) &&
            (!remote.routine_snapshot.session_content ||
              contentKey(remote.routine_snapshot.session_content) ===
                contentKey(plannedContent(local)))
          ) {
            storeDraft({
              ...local,
              revision: remote.revision,
              dirty: !remote.routine_snapshot.session_content,
            });
            setSyncState("saved");
          } else {
            storeDraft(local);
            setSyncState("conflict");
            return false;
          }
        } else {
          storeDraft(local);
          setSyncState(local.dirty ? "pending" : "saved");
        }
      }
      confirmSync(result.person.id);
      return true;
    } catch (cause) {
      if (cause instanceof GymError && cause.status === 401) {
        clearOfflineData();
        verifiedOwner.current = null;
        setData(null);
        syncGeneration.current++;
        currentDraft.current = null;
        setDraft(null);
        try {
          await gymRequest("auth/setup");
          setSetup(true);
        } catch {
          setSetup(false);
        }
      } else {
        const cached =
          cause instanceof GymError && [0, 503].includes(cause.status)
            ? readOfflineData()
            : null;
        if (
          cached &&
          (!verifiedOwner.current || verifiedOwner.current === cached.person.id)
        ) {
          setData({ ...cached, catalog: normalizeCatalog(cached.catalog) });
          setOffline(true);
          const local = readDraft(cached.person.id);
          if (local) {
            storeDraft(local);
            setSyncState(
              local.dirty || local.pendingAction ? "pending" : "saved",
            );
          }
          setError("");
        } else
          setError(
            cause instanceof Error
              ? cause.message
              : "Não foi possível abrir seus treinos.",
          );
      }
      return false;
    } finally {
      setBooting(false);
    }
  }, [refresh, storeDraft, confirmSync]);

  useEffect(() => {
    const pop = () => {
      navigationDepth.current = Math.max(0, navigationDepth.current - 1);
      setView(new URL(window.location.href).searchParams.get("t") || "home");
      setError("");
      setDeleteConfirm(null);
    };
    window.addEventListener("popstate", pop);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the authenticated server state and this browser's draft after the initial fetch.
    void boot();
    return () => window.removeEventListener("popstate", pop);
  }, [boot]);

  useEffect(() => {
    if (!data) return;
    try {
      saveOfflineData(data);
    } catch {
      queueMicrotask(() =>
        setError(
          "Não foi possível preparar os dados para abrir sem internet neste aparelho.",
        ),
      );
    }
  }, [data]);

  const synchronize = useCallback(async (): Promise<boolean> => {
    if (syncFlight.current) return syncFlight.current;
    const generation = syncGeneration.current;
    const operation = (async () => {
      const initial = currentDraft.current;
      if (!initial) return true;
      try {
        const person = await gymRequest<Person>("me");
        if (generation !== syncGeneration.current) return false;
        if (person.id !== initial.userId) {
          clearOfflineData(initial.userId);
          window.dispatchEvent(new Event("gym:auth-expired"));
          return false;
        }
        verifiedOwner.current = person.id;
        setOffline(false);
      } catch {
        setOffline(true);
        setSyncState("error");
        return false;
      }
      while (
        currentDraft.current &&
        (currentDraft.current.dirty ||
          currentDraft.current.startRequest ||
          currentDraft.current.pendingAction)
      ) {
        const snapshot = structuredClone(currentDraft.current);
        if (snapshot.startRequest) {
          try {
            const started = await gymRequest<Workout>(
              "workouts",
              "POST",
              snapshot.startRequest,
            );
            if (generation !== syncGeneration.current || !currentDraft.current)
              return false;
            const next = {
              ...currentDraft.current,
              revision: started.revision,
              dirty: true,
            };
            delete next.startRequest;
            storeDraft(next);
            setData((previous) =>
              previous
                ? {
                    ...previous,
                    workouts: [
                      started,
                      ...previous.workouts.filter(
                        (item) => item.id !== started.id,
                      ),
                    ],
                  }
                : previous,
            );
            continue;
          } catch (cause) {
            setSyncState("error");
            if (cause instanceof GymError && [0, 503].includes(cause.status))
              setOffline(true);
            else
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Não foi possível sincronizar o início do treino.",
              );
            return false;
          }
        }
        const content = completedContent(snapshot);
        const planned = plannedContent(snapshot);
        setSyncState("saving");
        let remote: Workout;
        try {
          remote = await gymRequest<Workout>(
            `workouts/${snapshot.workoutId}`,
            "PUT",
            { revision: snapshot.revision, content, planned_content: planned },
          );
        } catch (cause) {
          if (cause instanceof GymError && cause.status === 409) {
            try {
              remote = await gymRequest<Workout>(
                `workouts/${snapshot.workoutId}`,
              );
              if (
                (remote.status === "cancelled" &&
                  snapshot.pendingAction !== "cancel") ||
                contentKey(remote.content) !== contentKey(content) ||
                !remote.routine_snapshot.session_content ||
                contentKey(remote.routine_snapshot.session_content) !==
                  contentKey(planned)
              ) {
                setSyncState("conflict");
                return false;
              }
            } catch {
              setSyncState("error");
              return false;
            }
          } else {
            setSyncState("error");
            if (cause instanceof GymError && [0, 503].includes(cause.status))
              setOffline(true);
            if (cause instanceof GymError && cause.status === 401)
              setError(
                "Sua sessão expirou. Entre novamente para sincronizar; o treino foi mantido neste aparelho.",
              );
            return false;
          }
        }
        if (generation !== syncGeneration.current) return false;
        const latest = currentDraft.current;
        if (!latest || latest.workoutId !== snapshot.workoutId) return false;
        const dirty =
          contentKey(completedContent(latest)) !== contentKey(content) ||
          contentKey(plannedContent(latest)) !== contentKey(planned);
        storeDraft({ ...latest, revision: remote.revision, dirty });
        setData((previous) =>
          previous
            ? {
                ...previous,
                workouts: [
                  remote,
                  ...previous.workouts.filter((item) => item.id !== remote.id),
                ],
              }
            : previous,
        );
        if (!dirty && latest.pendingAction) {
          try {
            const action = latest.pendingAction;
            const finished = await gymRequest<Workout>(
              `workouts/${latest.workoutId}/${action}`,
              "POST",
            );
            if (generation !== syncGeneration.current) return false;
            localStorage.removeItem(draftKey(latest.userId));
            storeDraft(null);
            workoutChanges.current++;
            setData((previous) =>
              previous
                ? {
                    ...previous,
                    workouts: [
                      finished,
                      ...previous.workouts.filter(
                        (item) => item.id !== finished.id,
                      ),
                    ],
                    agenda: updateAgendaWorkout(
                      previous.agenda,
                      finished,
                      finished.id,
                    ),
                  }
                : previous,
            );
            go(action === "complete" ? `detail:${finished.id}` : "routines");
            setNotice(
              action === "complete"
                ? "Treino concluído e salvo no histórico."
                : "Treino cancelado.",
            );
          } catch {
            setSyncState("error");
            return false;
          }
        }
      }
      setSyncState("saved");
      confirmSync(initial.userId);
      return true;
    })();
    syncFlight.current = operation;
    try {
      return await operation;
    } finally {
      syncFlight.current = null;
    }
  }, [go, storeDraft, confirmSync]);

  async function syncNow() {
    if (busy || booting || manualSyncing || syncState === "conflict" || !data)
      return;
    const owner = data.person.id;
    const generation = syncGeneration.current;
    setManualSyncing(true);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (
        !(await boot()) ||
        generation !== syncGeneration.current ||
        verifiedOwner.current !== owner
      )
        return;
      if (await synchronize()) setNotice("Dados do servidor atualizados.");
    } finally {
      setManualSyncing(false);
      setBusy(false);
    }
  }

  const canSync = data !== null && !offline && syncState !== "conflict";
  const authenticated = data !== null;
  useEffect(() => {
    const expired = () => {
      if (!authenticated) return;
      clearOfflineData(data?.person.id);
      verifiedOwner.current = null;
      syncGeneration.current++;
      currentDraft.current = null;
      setDraft(null);
      setData(null);
      setSetup(false);
      setBooting(false);
      setError(
        "Sua sessão expirou. Entre novamente para continuar; os rascunhos foram mantidos neste aparelho.",
      );
    };
    window.addEventListener("gym:auth-expired", expired);
    const switched = (event: StorageEvent) => {
      if (
        event.key === activeOfflineKey &&
        event.newValue !== data?.person.id
      ) {
        syncGeneration.current++;
        currentDraft.current = null;
        setDraft(null);
        setData(null);
        verifiedOwner.current = null;
      }
    };
    window.addEventListener("storage", switched);
    return () => {
      window.removeEventListener("gym:auth-expired", expired);
      window.removeEventListener("storage", switched);
    };
  }, [authenticated, data?.person.id]);
  useEffect(() => {
    if (
      (!draft?.dirty && !draft?.pendingAction && !draft?.startRequest) ||
      !canSync
    )
      return;
    const timeout = window.setTimeout(() => void synchronize(), 800);
    return () => window.clearTimeout(timeout);
  }, [draft, canSync, synchronize]);

  useEffect(() => {
    const retry = (force = false) => {
      if (
        busy ||
        booting ||
        syncState === "conflict" ||
        syncFlight.current ||
        reconnectFlight.current
      )
        return;
      if (!force && !offline && !hasPendingWorkout(currentDraft.current))
        return;
      if (!force && Date.now() - lastReconnect.current < 15_000) return;
      lastReconnect.current = Date.now();
      reconnectFlight.current = boot()
        .then((ready) => (ready ? synchronize() : false))
        .finally(() => {
          reconnectFlight.current = null;
        });
    };
    const online = () => retry(true);
    const resume = () => {
      if (
        document.visibilityState === "visible" &&
        navigator.onLine &&
        Date.now() - lastReconnect.current >= 15_000
      )
        retry(true);
    };
    const retryPending = () => {
      if (document.visibilityState === "visible" && navigator.onLine) retry();
    };
    const disconnected = () => setOffline(true);
    window.addEventListener("online", online);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("offline", disconnected);
    const retryTimer = window.setInterval(retryPending, 30_000);
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (currentDraft.current?.dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("offline", disconnected);
      window.clearInterval(retryTimer);
      window.clearInterval(tick);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [boot, synchronize, syncState, offline, busy, booting]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    const credentials = {
      login: fields.get("login"),
      password: fields.get("password"),
    };
    try {
      if (setup) await gymRequest("auth/setup", "POST", credentials);
      await gymRequest("auth/login", "POST", credentials);
      setSetup(false);
      setBooting(true);
      await boot();
      setRecovering(false);
      setShowPassword(false);
      go(
        new URL(window.location.href).searchParams.has("convite")
          ? "groups:join"
          : "home",
        true,
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível entrar.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function start(routine: Routine) {
    if (!data) return;
    if (draft) {
      go("session");
      return;
    }
    setBusy(true);
    setError("");
    const request: NonNullable<LocalDraft["startRequest"]> = {
      id: crypto.randomUUID(),
      routine_id: routine.id,
      workout_date: localDate(),
      routine_revision: routine.revision,
      planned_content: structuredClone(routine.content),
      started_at: new Date().toISOString(),
    };
    const local = draftFromWorkout(workoutFromStart(request), data.person.id);
    storeDraft({ ...local, startRequest: request, dirty: true });
    setSyncState("pending");
    setExerciseIndex(0);
    go("session");
    try {
      if (!(await synchronize()))
        setNotice(
          "Treino guardado neste aparelho. A sincroniza\u00e7\u00e3o continua quando houver conex\u00e3o.",
        );
    } finally {
      setBusy(false);
    }
  }

  function editSet(index: number, patch: Partial<Target>) {
    const current = currentDraft.current;
    if (!current || busy || current.pendingAction) return;
    const next = structuredClone(current);
    const exercise = next.content.exercises[exerciseIndex];
    const variant = data?.catalog.find(
      (item) => item.id === exercise.variant_id,
    );
    Object.assign(exercise.sets[index], patch);
    if (variant && !validTarget(exercise.sets[index], variant))
      exercise.sets[index].done = false;
    next.dirty = true;
    storeDraft(next);
    if (syncState !== "conflict") setSyncState("pending");
  }

  async function editSession(content: Content, original: Content) {
    const current = currentDraft.current;
    if (!current || busy || current.pendingAction || syncState === "conflict")
      throw new Error(
        "Resolva a sincronização do treino antes de aplicar a edição.",
      );
    if (contentKey(plannedContent(current)) !== contentKey(original))
      throw new Error(
        "O treino mudou durante a edição. Volte ao treino e abra o editor novamente.",
      );
    const selected = current.content.exercises[exerciseIndex]?.variant_id;
    const next = structuredClone(content);
    for (const exercise of next.exercises) {
      const variant = data?.catalog.find(
        (item) => item.id === exercise.variant_id,
      );
      const previous = current.content.exercises.find(
        (item) => item.variant_id === exercise.variant_id,
      );
      exercise.sets = exercise.sets.map((set, index) => ({
        ...set,
        done:
          !!previous?.sets.find(
            (item) => item.number === (set.number || index + 1),
          )?.done &&
          !!variant &&
          validTarget(set, variant),
      }));
    }
    storeDraft({ ...current, content: next, dirty: true });
    setExerciseIndex(
      Math.max(
        0,
        next.exercises.findIndex((item) => item.variant_id === selected),
      ),
    );
    setSyncState("pending");
    go("session", true);
    setNotice("Treino atual atualizado. As séries realizadas foram mantidas.");
  }

  function toggleSet(index: number) {
    const current = currentDraft.current;
    if (!current || !data || busy || current.pendingAction) return;
    const next = structuredClone(current);
    const exercise = next.content.exercises[exerciseIndex];
    const variant = data.catalog.find(
      (item) => item.id === exercise.variant_id,
    )!;
    const set = exercise.sets[index];
    if (!set.done && !validTarget(set, variant)) {
      setError(
        "Confira a carga e as repetições ou o tempo antes de marcar como realizado.",
      );
      return;
    }
    set.done = !set.done;
    if (set.done) {
      restAlarm.armAudio();
      next.restUntil = exercise.rest_seconds
        ? Date.now() + exercise.rest_seconds * 1000
        : null;
    }
    next.dirty = true;
    storeDraft(next);
    setError("");
    if (syncState !== "conflict") setSyncState("pending");
  }

  async function finish(action: "complete" | "cancel") {
    const current = currentDraft.current;
    if (!current || !data) return;
    setBusy(true);
    setError("");
    try {
      if (syncState === "conflict")
        throw Error(
          "Resolva a diferen\u00e7a entre as vers\u00f5es antes de finalizar.",
        );
      if (
        action === "complete" &&
        !current.content.exercises.some((exercise) =>
          exercise.sets.some((set) => set.done),
        )
      )
        throw Error(
          "Registre ao menos uma s\u00e9rie ou etapa antes de concluir.",
        );
      storeDraft({ ...current, pendingAction: action });
      if (!(await synchronize()))
        setNotice(
          "Treino guardado neste aparelho. A finaliza\u00e7\u00e3o ser\u00e1 sincronizada quando houver conex\u00e3o.",
        );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "N\u00e3o foi poss\u00edvel finalizar.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecordedWorkout(record: Workout) {
    if (busy || !data) return;
    setBusy(true);
    setError("");
    try {
      await gymRequest(`workouts/${record.id}`, "DELETE", {
        revision: record.revision,
      });
      workoutChanges.current++;
      setData((previous) =>
        previous
          ? {
              ...previous,
              workouts: previous.workouts.filter(
                (item) => item.id !== record.id,
              ),
              agenda: updateAgendaWorkout(previous.agenda, null, record.id),
            }
          : previous,
      );
      if (currentDraft.current?.workoutId === record.id) {
        syncGeneration.current++;
        storeDraft(null);
        try {
          localStorage.removeItem(draftKey(data.person.id));
        } catch {
          /* Server deletion was already confirmed. */
        }
      }
      go("history");
      setNotice("Treino excluído.");
    } catch (cause) {
      if (cause instanceof GymError && [0, 503].includes(cause.status))
        setOffline(true);
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível excluir o treino.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function loadRemoteVersion() {
    if (!draft || !data) return;
    setBusy(true);
    try {
      const remote = await gymRequest<Workout>(`workouts/${draft.workoutId}`);
      localStorage.setItem(
        `${draftKey(data.person.id)}:previous`,
        JSON.stringify(draft),
      );
      syncGeneration.current++;
      if (["completed", "cancelled"].includes(remote.status)) {
        localStorage.removeItem(draftKey(data.person.id));
        storeDraft(null);
        go("history");
      } else {
        storeDraft(draftFromWorkout(remote, data.person.id));
        setExerciseIndex(0);
      }
      setSyncState("saved");
      setError("");
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível atualizar.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    if (draft?.dirty) {
      setError("Sincronize o treino pendente antes de sair.");
      return;
    }
    setBusy(true);
    try {
      await gymRequest("auth/logout", "POST");
      syncGeneration.current++;
      clearOfflineData(data?.person.id);
      setData(null);
      currentDraft.current = null;
      verifiedOwner.current = null;
      setDraft(null);
      go("home", true);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível sair.",
      );
    } finally {
      setBusy(false);
    }
  }

  const catalog = data?.catalog || [];
  const variantFor = (id: string) => catalog.find((item) => item.id === id);
  const completed =
    data?.workouts.filter((item) => item.status === "completed") || [];
  const trainingDays = [...new Set(completed.map((item) => item.workout_date))]
    .sort()
    .reverse();
  const totalDays = trainingDays.length;
  const active =
    data?.workouts.filter(
      (item) => item.status === "in_progress" && item.source === "app",
    ) || [];
  const detail = view.startsWith("detail:")
    ? data?.workouts.find((item) => item.id === view.slice(7)) ||
      Object.values(data?.agenda || {})
        .flatMap((week) => week.workouts)
        .find((item) => item.id === view.slice(7))
    : null;
  const workout = draft
    ? data?.workouts.find((item) => item.id === draft.workoutId)
    : null;
  const exercise = draft?.content.exercises[exerciseIndex];
  const variant = exercise ? variantFor(exercise.variant_id) : null;
  const previous =
    variant && draft && data
      ? previousExercise(
          data.workouts,
          catalog,
          variant,
          draft.workoutId,
          workout?.workout_date || draft.startRequest?.workout_date,
        )
      : null;
  const editingRecord = view.startsWith("record-editor:")
    ? [
        ...(data?.workouts || []),
        ...Object.values(data?.agenda || {}).flatMap((week) => week.workouts),
      ].find((item) => item.id === view.slice("record-editor:".length))
    : null;
  const rest = draft?.restUntil
    ? Math.max(0, Math.ceil((draft.restUntil - clock) / 1000))
    : 0;
  const elapsed = workout?.started_at
    ? Math.max(
        0,
        Math.floor((clock - new Date(workout.started_at).getTime()) / 1000),
      )
    : 0;
  const doneCount =
    draft?.content.exercises.reduce(
      (sum, item) => sum + item.sets.filter((set) => set.done).length,
      0,
    ) || 0;
  const totalCount =
    draft?.content.exercises.reduce((sum, item) => sum + item.sets.length, 0) ||
    0;
  const baseView =
    view.startsWith("group") || view.startsWith("share:")
      ? "groups"
      : view.startsWith("event")
        ? "events"
        : view === "records"
          ? "history"
          : view === "profile-edit"
            ? "profile"
            : view.startsWith("agenda")
              ? "agenda"
              : view === "password" || view === "sync"
                ? "profile"
                : view === "session" || view.startsWith("builder")
                  ? "routines"
                  : view.startsWith("detail:") ||
                      view.startsWith("record-editor:") ||
                      view === "recent" ||
                      view === "days"
                    ? "history"
                    : view;

  const syncText: Record<SyncState, string> = {
    saved: "Salvo",
    pending: "Salvo neste aparelho · pendente",
    saving: "Sincronizando…",
    error: "Salvo neste aparelho · sem sincronizar",
    conflict: "Há alterações em outro aparelho",
  };

  return (
    <div className="gym-app">
      <div className="gym-shell">
        <header className="gym-header">
          <div className="gym-header-brand">
            <span className="gym-brand-mark" aria-hidden="true">
              A
            </span>
            <strong>Academia</strong>
          </div>
          {data ? (
            <span className="gym-account">{data.person.display_name}</span>
          ) : (
            !hosted && <Link href="/semana">Planner</Link>
          )}
        </header>
        <main className="gym-main">
          {updates.available && (
            <section
              className="gym-card gym-app-update"
              role="status"
              aria-label="Atualização do app"
            >
              <h2>Atualização disponível</h2>
              <p>
                {updateBlocked
                  ? "Finalize seu treino ou salve o que está editando antes de atualizar."
                  : "Há uma nova versão do app. Atualize para receber as melhorias."}
              </p>
              <button
                className="gym-primary"
                disabled={
                  updateBlocked ||
                  updates.status === "updating" ||
                  updates.status === "checking"
                }
                onClick={() => void updates.apply()}
              >
                {updates.status === "updating"
                  ? "Atualizando…"
                  : "Atualizar app"}
              </button>
              {updates.status === "offline" && (
                <p>Conecte-se ao servidor para atualizar.</p>
              )}
            </section>
          )}
          {offline && data && view !== "sync" && (
            <div className="gym-sync pending" role="status">
              Sem conexão. Você pode treinar; seus registros ficam neste
              aparelho até sincronizar.
              <button
                className="gym-text-button"
                disabled={busy || booting}
                onClick={() => void syncNow()}
              >
                Tentar conectar
              </button>
            </div>
          )}
          {data && view !== "home" && (
            <button
              className="gym-back"
              onClick={() => {
                if (navigationDepth.current > 0) window.history.back();
                else go(baseView === view ? "home" : baseView, true);
              }}
            >
              ‹ Voltar
            </button>
          )}
          {error && (
            <div className="gym-alert" role="alert">
              {error}
              {!data && !booting && (
                <button
                  className="gym-text-button"
                  onClick={() => {
                    setBooting(true);
                    setError("");
                    void boot();
                  }}
                >
                  Tentar novamente
                </button>
              )}
            </div>
          )}
          {notice && (
            <p className="gym-notice" role="status">
              {notice}
            </p>
          )}
          {booting ? (
            <p role="status">Abrindo seus treinos…</p>
          ) : !data && registering ? (
            <Registration
              onCancel={() => {
                setRegistering(false);
                setError("");
              }}
              onRegistered={async () => {
                setRegistering(false);
                setSetup(false);
                setRecovering(false);
                setShowPassword(false);
                setBooting(true);
                await boot();
                go(
                  new URL(window.location.href).searchParams.has("convite")
                    ? "groups:join"
                    : "home",
                  true,
                );
                setNotice(
                  "Conta criada. Monte sua primeira ficha para começar.",
                );
              }}
            />
          ) : !data && recovering ? (
            <div className="gym-login gym-stack">
              <div>
                <p className="gym-eyebrow">Seu acesso</p>
                <h1>Recuperar senha</h1>
              </div>
              <p>
                {hosted ? (
                  "Solicite a redefinição ao administrador do app. O acesso ao seu histórico será preservado."
                ) : (
                  <>
                    Neste computador, abra <strong>Recuperar senha.cmd</strong>{" "}
                    na pasta do projeto. Escolha uma nova senha e confirme
                    quando o programa pedir.
                  </>
                )}
              </p>
              <p>
                A digitação fica oculta. Seu histórico e suas fichas serão
                preservados.
              </p>
              <button
                className="gym-primary"
                onClick={() => {
                  setRecovering(false);
                  setError("");
                }}
              >
                Voltar ao login
              </button>
            </div>
          ) : !data ? (
            <div className="gym-login">
              <p className="gym-eyebrow">Seu ritmo, sua constância</p>
              <h1>{setup ? "Crie seu acesso" : "Bom ter você aqui"}</h1>
              <p>
                {setup
                  ? "Escolha um login e uma senha para acessar o seu histórico e registrar novos treinos."
                  : "Entre para continuar de onde parou."}
              </p>
              <form onSubmit={login} className="gym-form">
                <label>
                  Login
                  <input
                    name="login"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    minLength={3}
                    maxLength={120}
                  />
                </label>
                <label>
                  Senha
                  <input
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={setup ? "new-password" : "current-password"}
                    required
                    minLength={setup ? 8 : 1}
                    maxLength={256}
                  />
                </label>
                <button
                  type="button"
                  className="gym-text-button"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? "Ocultar senha" : "Mostrar senha"}
                </button>
                {setup && (
                  <p className="gym-muted">
                    Use pelo menos 8 caracteres na senha.
                  </p>
                )}
                <div className="gym-login-actions">
                  <button className="gym-primary" disabled={busy}>
                    {busy
                      ? "Aguarde…"
                      : setup
                        ? "Criar acesso e entrar"
                        : "Entrar"}
                  </button>
                  {!setup && (
                    <button
                      type="button"
                      className="gym-primary gym-register-button"
                      disabled={busy}
                      onClick={() => {
                        setRegistering(true);
                        setRecovering(false);
                        setShowPassword(false);
                        setError("");
                      }}
                    >
                      Criar conta
                    </button>
                  )}
                </div>
              </form>
              {!setup && (
                <button
                  type="button"
                  className="gym-text-button"
                  onClick={() => {
                    setRecovering(true);
                    setShowPassword(false);
                    setError("");
                  }}
                >
                  Esqueci minha senha
                </button>
              )}
            </div>
          ) : (
            <>
              {draft && view !== "sync" && (
                <div className={`gym-sync ${syncState}`} role="status">
                  <span>{syncText[syncState]}</span>
                  {["error", "pending"].includes(syncState) && (
                    <button onClick={() => void synchronize()} disabled={busy}>
                      Sincronizar
                    </button>
                  )}
                  {syncState === "conflict" && (
                    <>
                      <p>
                        O servidor tem outra versão. Seu rascunho local foi
                        preservado. Carregar o servidor substitui os campos
                        desta tela e guarda uma cópia local anterior.
                      </p>
                      <button
                        onClick={() => void loadRemoteVersion()}
                        disabled={busy}
                      >
                        Carregar versão do servidor
                      </button>
                    </>
                  )}
                </div>
              )}
              {draft?.pendingAction && view !== "sync" && (
                <div className="gym-sync pending" role="status">
                  <span>
                    {draft.pendingAction === "complete"
                      ? "Conclusão"
                      : "Cancelamento"}{" "}
                    aguardando sincronização.
                  </span>
                  <button
                    onClick={() => {
                      const next = { ...draft };
                      delete next.pendingAction;
                      storeDraft(next);
                    }}
                  >
                    Continuar editando
                  </button>
                </div>
              )}
              {view === "home" && (
                <div className="gym-stack">
                  <div>
                    <p className="gym-eyebrow">{formatDate(localDate())}</p>
                    <h1>Olá, {data.person.display_name.split(" ")[0]}</h1>
                    <p>Seu próximo passo começa aqui.</p>
                  </div>
                  {draft && (
                    <section className="gym-hero">
                      <div>
                        <p className="gym-eyebrow">
                          {draft
                            ? "Treino em andamento"
                            : "Seu espaço de treino"}
                        </p>
                        <h2>
                          {draft?.content.name || "Uma série de cada vez"}
                        </h2>
                        <p>
                          {draft
                            ? `${doneCount} registros realizados`
                            : "Monte sua ficha e acompanhe cada treino."}
                        </p>
                      </div>
                      <button
                        className="gym-primary"
                        onClick={() => go(draft ? "session" : "routines")}
                      >
                        {draft ? "Retomar treino" : "Meus treinos"}
                      </button>
                    </section>
                  )}
                  <HomeOverview
                    data={data}
                    onGo={go}
                    onStart={start}
                    active={!!draft}
                    busy={busy}
                  />
                  <div className="gym-stats">
                    <button
                      type="button"
                      onClick={() => go("days")}
                      aria-label="Ver dias de treino"
                    >
                      <strong>{totalDays}</strong>
                      <span>Dias de treino</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => go("history")}
                      aria-label="Ver sessões concluídas"
                    >
                      <strong>{completed.length}</strong>
                      <span>Sessões concluídas</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => go("routines")}
                      aria-label="Ver fichas"
                    >
                      <strong>{data.routines.length}</strong>
                      <span>Fichas</span>
                    </button>
                  </div>
                  <div className="gym-heading-row">
                    <h2>Última atividade</h2>
                    <button
                      className="gym-text-button"
                      onClick={() => go("history")}
                    >
                      Ver histórico
                    </button>
                  </div>
                  {completed[0] ? (
                    <WorkoutCard
                      workout={completed[0]}
                      catalog={catalog}
                      onClick={() => go(`detail:${completed[0].id}`)}
                    />
                  ) : (
                    <p className="gym-empty">
                      Seus treinos concluídos aparecerão aqui.
                    </p>
                  )}
                  {syncOverview && (
                    <SyncPreview
                      overview={syncOverview}
                      offline={offline}
                      syncing={manualSyncing || syncState === "saving"}
                      conflict={syncState === "conflict"}
                      onOpen={() => go("sync")}
                    />
                  )}
                  <FriendsActivity key={data.person.id} onGo={go} />
                </div>
              )}
              {(view.startsWith("groups") ||
                view.startsWith("group:") ||
                view.startsWith("group-share:") ||
                view.startsWith("share:")) && (
                <GroupsView
                  key={`${data.person.id}:${view}`}
                  view={view}
                  owner={data.person.id}
                  shareWorkoutName={data.person.share_workout_name !== false}
                  workouts={[
                    ...new Map(
                      [
                        ...data.workouts,
                        ...Object.values(data.agenda || {}).flatMap(
                          (week) => week.workouts,
                        ),
                      ].map((row) => [row.id, row]),
                    ).values(),
                  ]}
                  onGo={go}
                />
              )}
              {(view.startsWith("event") ||
                view.startsWith("group-events:")) && (
                <EventsView
                  key={`${data.person.id}:${view}`}
                  view={view}
                  owner={data.person.id}
                  onGo={go}
                />
              )}
              {view === "records" && (
                <RecordsView
                  key={data.person.id}
                  onOpen={async (id) => {
                    const owner = data.person.id;
                    const record = await gymRequest<Workout>(`workouts/${id}`);
                    if (verifiedOwner.current !== owner)
                      throw new Error("Entre novamente para abrir o registro.");
                    setData((previous) =>
                      previous?.person.id === owner
                        ? {
                            ...previous,
                            workouts: [
                              ...previous.workouts.filter(
                                (row) => row.id !== id,
                              ),
                              record,
                            ].sort(
                              (left, right) =>
                                right.workout_date.localeCompare(
                                  left.workout_date,
                                ) ||
                                (
                                  right.started_at ||
                                  right.completed_at ||
                                  ""
                                ).localeCompare(
                                  left.started_at || left.completed_at || "",
                                ),
                            ),
                          }
                        : previous,
                    );
                    go(`detail:${id}`);
                  }}
                />
              )}
              {view === "profile-edit" && (
                <ProfileEditor
                  key={data.person.id}
                  person={data.person}
                  onGo={go}
                  onSaved={(person) => {
                    setData((previous) =>
                      previous?.person.id === person.id
                        ? { ...previous, person }
                        : previous,
                    );
                    confirmSync(person.id);
                  }}
                />
              )}
              {view.startsWith("agenda-copy:") && (
                <CopyWeek
                  key={`${data.person.id}:${view}`}
                  data={data}
                  sourceWeek={mondayOf(
                    isCalendarDay(view.slice(12))
                      ? view.slice(12)
                      : localDate(),
                  )}
                  onLoad={loadAgenda}
                  onGo={go}
                  onCopied={async (result) => {
                    const owner = data.person.id;
                    try {
                      await loadAgenda(result.week_start);
                    } catch {
                      setData((previous) => {
                        if (previous?.person.id !== owner) return previous;
                        const agenda = { ...previous.agenda };
                        delete agenda[result.week_start];
                        return { ...previous, agenda };
                      });
                    }
                    if (verifiedOwner.current !== owner) return;
                    go(`agenda:${result.week_start}`, true);
                    setNotice(
                      `Semana copiada: ${result.copied_count} ${result.copied_count === 1 ? "dia planejado" : "dias planejados"}.`,
                    );
                  }}
                />
              )}
              {view.startsWith("agenda") &&
                !view.startsWith("agenda-copy:") && (
                  <WeeklyPlanner
                    data={data}
                    day={
                      isCalendarDay(view.split(":")[1] || "")
                        ? view.split(":")[1]
                        : localDate()
                    }
                    editing={view.startsWith("agenda-edit:")}
                    offline={offline}
                    starting={busy}
                    activeWorkout={!!draft}
                    onGo={go}
                    onLoad={loadAgenda}
                    onChanged={agendaChanged}
                    onStart={start}
                  />
                )}
              {view === "routines" && (
                <div className="gym-stack">
                  <div>
                    <p className="gym-eyebrow">Sua ficha, do seu jeito</p>
                    <h1>Escolha o treino</h1>
                  </div>
                  {draft && (
                    <button
                      className="gym-hero gym-resume"
                      onClick={() => go("session")}
                    >
                      <strong>{draft.content.name}</strong>
                      <span>Retomar treino em andamento</span>
                    </button>
                  )}
                  {!draft &&
                    active.map((item) => (
                      <button
                        className="gym-card gym-card-button"
                        key={item.id}
                        onClick={() => {
                          storeDraft(draftFromWorkout(item, data.person.id));
                          setExerciseIndex(0);
                          setSyncState("saved");
                          go("session");
                        }}
                      >
                        <strong>{item.name}</strong>
                        <span>Retomar · {formatDate(item.workout_date)}</span>
                      </button>
                    ))}
                  {data.routines.map((routine) => (
                    <article className="gym-card" key={routine.id}>
                      <h2>{routine.content.name}</h2>
                      <Muscles
                        ids={routine.content.exercises.map(
                          (item) => item.variant_id,
                        )}
                        catalog={catalog}
                      />
                      <p>
                        {routine.content.exercises.length} exercícios ·{" "}
                        {routine.content.exercises.reduce(
                          (sum, item) => sum + item.sets.length,
                          0,
                        )}{" "}
                        séries
                      </p>
                      <div className="gym-actions">
                        <button
                          className="gym-primary"
                          onClick={() => void start(routine)}
                          disabled={busy || !!draft}
                        >
                          Iniciar treino
                        </button>
                        <button
                          className="gym-secondary"
                          onClick={() => go(`builder:${routine.id}`)}
                        >
                          Editar
                        </button>
                        <button
                          className="gym-secondary"
                          onClick={() => go(`builder:copy:${routine.id}`)}
                        >
                          Duplicar
                        </button>
                      </div>
                    </article>
                  ))}
                  {!data.routines.length && (
                    <p className="gym-empty">
                      Crie sua primeira ficha escolhendo exercícios e aparelhos.
                    </p>
                  )}
                  <button
                    className="gym-secondary"
                    onClick={() => go("builder:new")}
                  >
                    + Criar treino
                  </button>
                </div>
              )}
              {view.startsWith("builder:copy:") &&
              !data.routines.some((item) => item.id === view.slice(13)) ? (
                <p>Ficha de origem não encontrada.</p>
              ) : (
                view.startsWith("builder:") && (
                  <RoutineBuilder
                    key={view}
                    userId={data.person.id}
                    catalog={catalog}
                    routine={data.routines.find(
                      (item) => item.id === view.slice(8),
                    )}
                    duplicateOf={
                      view.startsWith("builder:copy:")
                        ? data.routines.find(
                            (item) => item.id === view.slice(13),
                          )
                        : undefined
                    }
                    onSaved={async () => {
                      await refresh();
                      go("routines");
                      setNotice(
                        view.startsWith("builder:copy:")
                          ? "Cópia da ficha salva."
                          : "Ficha salva.",
                      );
                    }}
                    onCancel={() => go("routines")}
                  />
                )
              )}
              {view === "session-editor" && draft && (
                <RoutineBuilder
                  key={`session:${draft.workoutId}`}
                  userId={data.person.id}
                  session={draft}
                  catalog={catalog}
                  onSessionSaved={editSession}
                  onSaved={async () => {}}
                  onCancel={() => go("session", true)}
                />
              )}
              {view === "session" &&
                (!draft || !exercise || !variant ? (
                  <div className="gym-stack">
                    <h1>Seus treinos</h1>
                    <p>Nenhum treino aberto neste aparelho.</p>
                    <button
                      className="gym-primary"
                      onClick={() => go("routines")}
                    >
                      Escolher treino
                    </button>
                  </div>
                ) : (
                  <div className="gym-stack">
                    <div>
                      <p className="gym-eyebrow">Treino em andamento</p>
                      <h1>{draft.content.name}</h1>
                      <button
                        className="gym-secondary"
                        disabled={
                          busy ||
                          !!draft.pendingAction ||
                          syncState === "conflict"
                        }
                        onClick={() => go("session-editor")}
                      >
                        Editar treino atual
                      </button>
                      <div className="gym-session-meta">
                        <span>{duration(elapsed)}</span>
                        <span>
                          {doneCount}/{totalCount} realizados
                        </span>
                      </div>
                    </div>
                    <label>
                      Exercício
                      <select
                        aria-label="Exercício em andamento"
                        value={exerciseIndex}
                        onChange={(event) => {
                          setExerciseIndex(Number(event.target.value));
                          setError("");
                        }}
                      >
                        {draft.content.exercises.map((item, index) => (
                          <option key={item.variant_id} value={index}>
                            {index + 1}. {variantFor(item.variant_id)?.exercise}{" "}
                            · {variantFor(item.variant_id)?.equipment}
                          </option>
                        ))}
                      </select>
                    </label>
                    <section className="gym-card">
                      <span
                        className="gym-muscle"
                        style={{ color: muscleColors[variant.muscle_group] }}
                      >
                        {variant.muscle_group}
                      </span>
                      <h2>{variant.exercise}</h2>
                      <p>
                        {variant.equipment}
                        {variant.location
                          ? ` · ${variant.location}`
                          : ""} ·{" "}
                        {variant.tracking === "cardio"
                          ? "minutos"
                          : variant.tracking === "duration"
                            ? "segundos"
                            : variant.load_basis === "por_halter"
                              ? "kg por halter"
                              : variant.load_basis === "adicional"
                                ? "carga adicional"
                                : "kg totais"}
                      </p>
                      {previous ? (
                        <div
                          className="gym-previous"
                          aria-label="Último treino deste exercício"
                        >
                          <strong>
                            Último treino ·{" "}
                            {formatDate(previous.workout.workout_date)}
                          </strong>
                          <ol>
                            {previous.exercise.sets.map((set, index) => (
                              <li key={set.number || index}>
                                Série {set.number || index + 1}:{" "}
                                {formatSet(set, variant)}
                              </li>
                            ))}
                          </ol>
                          <button
                            type="button"
                            className="gym-secondary"
                            disabled={
                              busy ||
                              !!draft.pendingAction ||
                              exercise.sets.every((set) => set.done)
                            }
                            onClick={() => {
                              const next = structuredClone(
                                currentDraft.current!,
                              );
                              next.content.exercises[exerciseIndex] =
                                copyPreviousSets(
                                  next.content.exercises[exerciseIndex],
                                  previous.exercise,
                                );
                              next.dirty = true;
                              storeDraft(next);
                              if (syncState !== "conflict")
                                setSyncState("pending");
                            }}
                          >
                            Usar nas séries pendentes
                          </button>
                        </div>
                      ) : (
                        <p className="gym-muted">
                          Ainda não há treino anterior deste exercício neste
                          aparelho.
                        </p>
                      )}
                      <div className="gym-set-list">
                        {exercise.sets.map((set, index) => (
                          <div
                            className={`gym-set ${set.done ? "done" : ""}`}
                            key={set.number || index}
                          >
                            <span className="gym-set-number">
                              {set.number || index + 1}
                            </span>
                            <SetFields
                              set={set}
                              variant={variant}
                              onChange={(patch) => editSet(index, patch)}
                              disabled={busy || !!draft.pendingAction}
                            />
                            <label className="gym-done">
                              <input
                                type="checkbox"
                                checked={!!set.done}
                                disabled={busy || !!draft.pendingAction}
                                onChange={() => toggleSet(index)}
                                aria-label={`Série ${set.number || index + 1} realizada`}
                              />
                              <span aria-hidden="true">✓</span>
                            </label>
                          </div>
                        ))}
                      </div>
                      <button
                        className="gym-text-button"
                        disabled={
                          busy ||
                          !!draft.pendingAction ||
                          exercise.sets.length >= 50
                        }
                        onClick={() => {
                          const next = structuredClone(draft);
                          const sets =
                            next.content.exercises[exerciseIndex].sets;
                          const number =
                            Math.max(0, ...sets.map((set) => set.number || 0)) +
                            1;
                          if (number > 50) return;
                          sets.push({
                            ...(sets.at(-1) || defaultSets(variant)[0]),
                            number,
                            done: false,
                          });
                          next.dirty = true;
                          storeDraft(next);
                        }}
                      >
                        + Adicionar série
                      </button>
                    </section>
                    <div className="gym-rest">
                      <div>
                        <span>Descanso</span>
                        <strong aria-label="Tempo restante de descanso">
                          {String(Math.floor(rest / 60)).padStart(2, "0")}:
                          {String(rest % 60).padStart(2, "0")}
                        </strong>
                      </div>
                      <button
                        className="gym-secondary"
                        onClick={() =>
                          storeDraft({ ...draft, restUntil: null })
                        }
                      >
                        Pular
                      </button>
                    </div>
                    {restAlarm.finished && (
                      <p className="gym-alert" role="alert">
                        Descanso concluído. Você já pode começar a próxima
                        série.
                      </p>
                    )}
                    <div className="gym-stack" aria-label="Avisos do descanso">
                      {restAlarm.active ? (
                        <>
                          <p>
                            Aviso do descanso ativado neste aparelho, inclusive
                            com a tela bloqueada.
                          </p>
                          <button
                            className="gym-text-button"
                            disabled={restAlarm.working}
                            onClick={() => void restAlarm.disable()}
                          >
                            Desativar aviso do descanso
                          </button>
                        </>
                      ) : restAlarm.supported && restAlarm.available ? (
                        <button
                          className="gym-secondary"
                          disabled={restAlarm.working}
                          onClick={() => void restAlarm.activate()}
                        >
                          {restAlarm.working
                            ? "Ativando…"
                            : "Ativar aviso do descanso"}
                        </button>
                      ) : (
                        <p className="gym-muted">
                          O fim do descanso é avisado na tela. Ative
                          notificações num navegador compatível para receber com
                          a tela bloqueada.
                        </p>
                      )}
                      {restAlarm.message && (
                        <p role="status">{restAlarm.message}</p>
                      )}
                    </div>
                    <div className="gym-actions">
                      <button
                        className="gym-secondary"
                        disabled={exerciseIndex === 0}
                        onClick={() => setExerciseIndex((index) => index - 1)}
                      >
                        Anterior
                      </button>
                      <button
                        className="gym-secondary"
                        disabled={
                          exerciseIndex === draft.content.exercises.length - 1
                        }
                        onClick={() => setExerciseIndex((index) => index + 1)}
                      >
                        Próximo exercício
                      </button>
                    </div>
                    <button
                      className="gym-primary"
                      disabled={
                        busy ||
                        !!draft.pendingAction ||
                        syncState === "conflict"
                      }
                      onClick={() => void finish("complete")}
                    >
                      {busy ? "Salvando…" : "Concluir treino"}
                    </button>
                    {cancelConfirm ? (
                      <div className="gym-alert">
                        <p>
                          Cancelar este treino? Ele ficará fora do histórico de
                          treinos concluídos.
                        </p>
                        <div className="gym-actions">
                          <button
                            className="gym-danger"
                            disabled={busy}
                            onClick={() => void finish("cancel")}
                          >
                            Sim, cancelar
                          </button>
                          <button
                            className="gym-secondary"
                            onClick={() => setCancelConfirm(false)}
                          >
                            Continuar treino
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="gym-text-button gym-danger-text"
                        disabled={busy}
                        onClick={() => setCancelConfirm(true)}
                      >
                        Cancelar treino
                      </button>
                    )}
                  </div>
                ))}
              {view === "days" && (
                <div className="gym-stack">
                  <div>
                    <p className="gym-eyebrow">Sua frequência</p>
                    <h1>Dias de treino</h1>
                    <p>{totalDays} dias com treinos concluídos.</p>
                  </div>
                  {trainingDays.map((day) => {
                    const sessions = completed.filter(
                      (item) => item.workout_date === day,
                    );
                    return (
                      <section
                        className="gym-stack"
                        key={day}
                        aria-label={formatDate(day)}
                      >
                        <div>
                          <h2>{formatDate(day)}</h2>
                          <p>
                            {sessions.length}{" "}
                            {sessions.length === 1
                              ? "sessão concluída"
                              : "sessões concluídas"}
                          </p>
                        </div>
                        {sessions.map((item) => (
                          <WorkoutCard
                            key={item.id}
                            workout={item}
                            catalog={catalog}
                            onClick={() => go(`detail:${item.id}`)}
                          />
                        ))}
                      </section>
                    );
                  })}
                  {!trainingDays.length && (
                    <p className="gym-empty">
                      Nenhum dia de treino registrado ainda.
                    </p>
                  )}
                </div>
              )}
              {view === "history" && (
                <div className="gym-stack">
                  <div>
                    <p className="gym-eyebrow">Cada treino conta</p>
                    <h1>Histórico</h1>
                  </div>
                  <button
                    className="gym-secondary"
                    onClick={() => go("recent")}
                  >
                    Últimos treinos por músculo
                  </button>
                  <button
                    className="gym-secondary"
                    onClick={() => go("records")}
                  >
                    Recordes pessoais
                  </button>
                  {completed.map((item) => (
                    <WorkoutCard
                      workout={item}
                      key={item.id}
                      catalog={catalog}
                      onClick={() => go(`detail:${item.id}`)}
                    />
                  ))}
                  {!completed.length && (
                    <p className="gym-empty">Nenhum treino concluído ainda.</p>
                  )}
                </div>
              )}
              {view === "recent" && (
                <HistoryView workouts={completed} catalog={catalog} />
              )}
              {view.startsWith("record-editor:") &&
                (editingRecord ? (
                  <RoutineBuilder
                    key={editingRecord.id}
                    userId={data.person.id}
                    record={editingRecord}
                    catalog={catalog}
                    onSaved={async () => {
                      await refresh();
                      const updated = await gymRequest<Workout>(
                        `workouts/${editingRecord.id}`,
                      );
                      workoutChanges.current++;
                      setData((previous) =>
                        previous
                          ? {
                              ...previous,
                              workouts: [
                                updated,
                                ...previous.workouts.filter(
                                  (item) => item.id !== updated.id,
                                ),
                              ],
                              agenda: updateAgendaWorkout(
                                previous.agenda,
                                updated,
                                updated.id,
                              ),
                            }
                          : previous,
                      );
                      go(`detail:${editingRecord.id}`, true);
                      setNotice("Registro atualizado.");
                    }}
                    onCancel={() => go(`detail:${editingRecord.id}`, true)}
                  />
                ) : (
                  <p>Treino não encontrado.</p>
                ))}
              {view.startsWith("detail:") &&
                (detail ? (
                  <div className="gym-stack">
                    <div>
                      <p className="gym-eyebrow">
                        {formatDate(detail.workout_date)}
                      </p>
                      <h1>{detail.name || "Treino"}</h1>
                      <p>
                        {detail.source === "app"
                          ? "Treino registrado no app"
                          : "Histórico importado"}
                      </p>
                    </div>
                    <Muscles
                      ids={historyExercises(detail).map(
                        (item) => item.variant_id,
                      )}
                      catalog={catalog}
                    />
                    {detail.content.notes && <p>{detail.content.notes}</p>}
                    {historyExercises(detail).map((item) => (
                      <section className="gym-card" key={item.variant_id}>
                        <h2>
                          {variantFor(item.variant_id)?.exercise || "Exercício"}
                        </h2>
                        <p>
                          {variantFor(item.variant_id)?.equipment}
                          {variantFor(item.variant_id)?.location
                            ? ` · ${variantFor(item.variant_id)?.location}`
                            : ""}
                        </p>
                        <ol className="gym-recorded-sets">
                          {item.sets.map((set, index) => (
                            <li key={set.number || index}>
                              <span>Série {set.number || index + 1}</span>
                              <strong>
                                {formatSet(set, variantFor(item.variant_id))}
                              </strong>
                            </li>
                          ))}
                        </ol>
                      </section>
                    ))}
                    {detail.status === "completed" && (
                      <button
                        className="gym-primary"
                        disabled={busy || offline}
                        onClick={() => go(`share:${detail.id}`)}
                      >
                        Compartilhar no grupo
                      </button>
                    )}
                    {detail.status === "completed" && (
                      <button
                        className="gym-secondary"
                        disabled={busy || offline}
                        onClick={() => go(`record-editor:${detail.id}`)}
                      >
                        Editar registro
                      </button>
                    )}
                    {deleteConfirm === detail.id ? (
                      <section
                        className="gym-card gym-stack"
                        aria-labelledby="gym-delete-title"
                      >
                        <h2 id="gym-delete-title">Excluir este treino?</h2>
                        <p>
                          Ele deixará de aparecer no histórico, nos gráficos e
                          na contagem de dias.
                        </p>
                        <div className="gym-actions">
                          <button
                            className="gym-secondary"
                            disabled={busy}
                            onClick={() => setDeleteConfirm(null)}
                          >
                            Manter treino
                          </button>
                          <button
                            className="gym-danger"
                            disabled={busy || offline}
                            onClick={() => void deleteRecordedWorkout(detail)}
                          >
                            {busy ? "Excluindo…" : "Confirmar exclusão"}
                          </button>
                        </div>
                      </section>
                    ) : (
                      <button
                        className="gym-secondary gym-danger-text"
                        disabled={busy || offline}
                        onClick={() => setDeleteConfirm(detail.id)}
                      >
                        Excluir treino
                      </button>
                    )}
                    {offline && (
                      <p>
                        Conecte este aparelho ao computador para excluir o
                        treino.
                      </p>
                    )}
                  </div>
                ) : (
                  <p>Treino não encontrado.</p>
                ))}
              {view === "profile" && (
                <div className="gym-stack">
                  <div>
                    <p className="gym-eyebrow">Seu espaço</p>
                    <h1>Perfil</h1>
                  </div>
                  <section className="gym-card">
                    <h2>{data.person.display_name}</h2>
                    <p>Seus treinos e fichas são privados.</p>
                    <p>
                      {totalDays} dias de treino · {completed.length} sessões
                      concluídas
                    </p>
                  </section>
                  <button
                    className="gym-secondary"
                    onClick={() => go("groups")}
                  >
                    Meus grupos
                  </button>
                  <button
                    className="gym-secondary"
                    onClick={() => go("profile-edit")}
                  >
                    Editar perfil e preferências
                  </button>
                  <button
                    className="gym-secondary"
                    onClick={() => go("events")}
                  >
                    Meus eventos e desafios
                  </button>
                  {!hosted && (
                    <Link href="/semana" className="gym-secondary">
                      Abrir Planner
                    </Link>
                  )}
                  <section
                    className="gym-card gym-stack"
                    aria-label="Versão do app"
                  >
                    <div>
                      <h2>Atualizações</h2>
                      <p>Versão {updates.version}</p>
                      {updates.status === "current" && (
                        <p>Seu app está atualizado.</p>
                      )}
                      {updates.status === "offline" && (
                        <p>
                          Não foi possível verificar. Conecte-se ao servidor e
                          tente novamente.
                        </p>
                      )}
                    </div>
                    <button
                      className="gym-secondary"
                      disabled={
                        updates.status === "checking" ||
                        updates.status === "updating"
                      }
                      onClick={() => void updates.check(true)}
                    >
                      {updates.status === "checking"
                        ? "Verificando…"
                        : "Verificar atualizações"}
                    </button>
                  </section>
                  <button className="gym-secondary" onClick={() => go("sync")}>
                    Sincronização
                  </button>
                  <button
                    className="gym-secondary"
                    onClick={() => go("password")}
                  >
                    Alterar senha
                  </button>
                  <button
                    className="gym-secondary"
                    disabled={busy}
                    onClick={() => void logout()}
                  >
                    Sair da conta
                  </button>
                  {error.includes("expirou") && (
                    <button
                      className="gym-secondary"
                      onClick={() => {
                        setData(null);
                        currentDraft.current = null;
                        setDraft(null);
                      }}
                    >
                      Entrar novamente
                    </button>
                  )}
                </div>
              )}
              {view === "password" && (
                <PasswordChange
                  onCancel={() => go("profile")}
                  onChanged={() => {
                    clearOfflineData(data.person.id);
                    syncGeneration.current++;
                    currentDraft.current = null;
                    setDraft(null);
                    setData(null);
                    setSetup(false);
                    setShowPassword(false);
                    go("home", true);
                    setNotice(
                      "Senha alterada. Entre novamente com a nova senha.",
                    );
                  }}
                />
              )}
              {view === "sync" && syncOverview && (
                <SyncStatus
                  overview={syncOverview}
                  offline={offline}
                  syncing={manualSyncing || syncState === "saving"}
                  conflict={syncState === "conflict"}
                  draft={draft?.userId === data.person.id ? draft : null}
                  busy={busy || booting}
                  onSync={() => void syncNow()}
                  onOpen={go}
                />
              )}
            </>
          )}
          <AppInstall show={!!data && view === "profile"} />
        </main>
        {data && (
          <nav className="gym-bottom-nav" aria-label="Navegação da Academia">
            {[
              ["home", "Início", "⌂"],
              ["routines", "Treino", "≡"],
              ["agenda", "Agenda", "▦"],
              ["history", "Histórico", "▥"],
              ["profile", "Perfil", "○"],
            ].map(([id, label, symbol]) => (
              <button
                key={id}
                aria-current={baseView === id ? "page" : undefined}
                onClick={() => go(id)}
              >
                <span aria-hidden="true">{symbol}</span>
                {label}
              </button>
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}
