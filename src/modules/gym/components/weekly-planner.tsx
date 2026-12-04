"use client";

import { useEffect, useState } from "react";
import {
  gymRequest,
  GymError,
  formatDate,
  localDate,
  type Routine,
} from "../lib/workout";
import type { GymData } from "../lib/offline";
import {
  agendaDraftKey,
  isCalendarDay,
  matchedWorkouts,
  mondayOf,
  routineHasCardio,
  scheduleKey,
  scheduleName,
  shiftDay,
  weekDays,
  type AgendaWeek,
  type ScheduleDraft,
  type ScheduledDay,
} from "../lib/weekly-plan";
import { notifyLocalRecordsChanged } from "../lib/sync-status";
import { Muscles } from "./shared-components";

type Props = {
  data: GymData;
  day: string;
  editing: boolean;
  offline: boolean;
  starting: boolean;
  activeWorkout: boolean;
  onGo: (
    view: string,
    replace?: boolean,
    options?: { scroll?: boolean },
  ) => void;
  onLoad: (start: string) => Promise<AgendaWeek>;
  onChanged: (row: ScheduledDay, removed?: boolean) => Promise<void>;
  onStart: (routine: Routine) => Promise<void>;
};

export function WeeklyPlanner(props: Props) {
  const { data, day, editing, offline, onGo, onLoad } = props;
  const start = mondayOf(day);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const week = data.agenda?.[start];
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) {
        setLoading(true);
        setError("");
      }
    });
    void onLoad(start)
      .catch(() => {
        if (active)
          setError(
            "Não foi possível atualizar esta semana. O que já foi carregado continua disponível.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [start, onLoad]);
  const days = weekDays(day);
  const actual = week?.workouts || [];
  const planned = week?.days.filter((entry) => entry.kind !== "rest") || [];
  const done = planned.filter(
    (entry) => matchedWorkouts(entry, actual, data.catalog).length > 0,
  ).length;
  const entry = week?.days.find((item) => item.day === day);
  return (
    <div className="gym-stack gym-agenda">
      <div>
        <p className="gym-eyebrow">Um dia de cada vez</p>
        <h1>Agenda semanal</h1>
      </div>
      <div className="gym-week-navigation">
        <button
          className="gym-secondary"
          aria-label="Semana anterior"
          onClick={() => onGo(`agenda:${shiftDay(start, -7)}`, true)}
        >
          ‹
        </button>
        <strong>
          {formatDate(start)} — {formatDate(shiftDay(start, 6))}
        </strong>
        <button
          className="gym-secondary"
          aria-label="Próxima semana"
          onClick={() => onGo(`agenda:${shiftDay(start, 7)}`, true)}
        >
          ›
        </button>
      </div>
      <button className="gym-secondary" onClick={() => onGo("events")}>
        Meus eventos e desafios
      </button>
      <button
        className="gym-secondary"
        onClick={() => onGo(`agenda-copy:${start}`)}
      >
        Copiar semana
      </button>
      <button
        className="gym-text-button"
        onClick={() => onGo(`agenda:${localDate()}`, true)}
      >
        Ir para hoje
      </button>
      {week ? (
        <>
          <section className="gym-card" aria-label="Resumo da semana">
            <h2>
              {done} de {planned.length}{" "}
              {planned.length === 1 ? "treino concluído" : "treinos concluídos"}
            </h2>
            <p>
              {actual.length} sessão
              {actual.length === 1 ? " realizada" : "s realizadas"} na semana.
              Descanso não conta como treino.
            </p>
            {offline && (
              <p>
                Semana carregada neste aparelho. As alterações precisam ser
                salvas com conexão.
              </p>
            )}
          </section>
          {error && (
            <p className="gym-muted" role="status">
              {error}
            </p>
          )}
          <ol className="gym-week-days">
            {days.map((date) => {
              const plannedDay = week.days.find((item) => item.day === date);
              const records = actual.filter(
                (workout) => workout.workout_date === date,
              );
              const completed =
                plannedDay &&
                matchedWorkouts(plannedDay, actual, data.catalog).length > 0;
              const routine = data.routines.find(
                (item) => item.id === plannedDay?.routine_id,
              );
              return (
                <li
                  className={`gym-card gym-agenda-day ${date === localDate() ? "today" : ""}`}
                  key={date}
                >
                  <button
                    type="button"
                    className="gym-agenda-heading"
                    aria-expanded={date === day}
                    onClick={() =>
                      onGo(`agenda:${date}`, true, { scroll: false })
                    }
                  >
                    <time dateTime={date}>
                      {new Intl.DateTimeFormat("pt-BR", {
                        weekday: "long",
                        timeZone: "UTC",
                      }).format(new Date(`${date}T12:00:00Z`))}{" "}
                      · {date.slice(8, 10)}
                    </time>
                    <strong>
                      {plannedDay
                        ? scheduleName(plannedDay, data.routines)
                        : "Sem planejamento"}
                    </strong>
                    <span
                      className={`gym-plan-state ${completed ? "completed" : ""}`}
                    >
                      {completed
                        ? "Concluído"
                        : plannedDay?.kind === "rest"
                          ? "Descanso"
                          : plannedDay
                            ? "Planejado"
                            : records.length
                              ? "Treino realizado"
                              : "Livre"}
                    </span>
                  </button>
                  {routine && (
                    <Muscles
                      ids={routine.content.exercises.map(
                        (exercise) => exercise.variant_id,
                      )}
                      catalog={data.catalog}
                    />
                  )}
                  {date === day && (
                    <div className="gym-stack gym-agenda-details">
                      {plannedDay?.notes && <p>{plannedDay.notes}</p>}
                      {editing ? (
                        <ScheduleEditor key={date} {...props} entry={entry} />
                      ) : (
                        <>
                          <button
                            className="gym-secondary"
                            onClick={() =>
                              onGo(`agenda-edit:${date}`, false, {
                                scroll: false,
                              })
                            }
                          >
                            {plannedDay
                              ? "Editar ou reagendar"
                              : "Planejar dia"}
                          </button>
                          {plannedDay &&
                            plannedDay.kind !== "rest" &&
                            !completed && (
                              <StartPlanned {...props} entry={plannedDay} />
                            )}
                        </>
                      )}
                      {!!records.length && (
                        <div>
                          <h3>Realizado neste dia</h3>
                          {records.map((workout) => (
                            <button
                              key={workout.id}
                              className="gym-text-button"
                              onClick={() => onGo(`detail:${workout.id}`)}
                            >
                              {workout.name || "Treino"} · Ver registro
                            </button>
                          ))}
                        </div>
                      )}
                      {!!records.length &&
                        plannedDay?.kind === "routine" &&
                        !completed && (
                          <p>O treino realizado foi de outra ficha.</p>
                        )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <section className="gym-card">
          <p role="status">
            {loading
              ? "Carregando a semana…"
              : "Esta semana ainda não está disponível neste aparelho. Conecte-se ao servidor para carregá-la."}
          </p>
          {!loading && (
            <button
              className="gym-secondary"
              onClick={() =>
                void onLoad(start).catch(() =>
                  setError("Servidor indisponível."),
                )
              }
            >
              Tentar carregar semana
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function StartPlanned({
  data,
  day,
  starting,
  activeWorkout,
  onStart,
  onGo,
  entry,
}: Props & { entry: ScheduledDay }) {
  const cardioChoices = data.routines.filter((routine) =>
    routineHasCardio(routine, data.catalog),
  );
  const [choice, setChoice] = useState("");
  const routine =
    data.routines.find((item) => item.id === entry.routine_id) ||
    (!entry.routine_id && entry.kind === "cardio"
      ? cardioChoices.find((item) => item.id === choice) || cardioChoices[0]
      : undefined);
  if (day !== localDate())
    return <p>Para treinar hoje, reagende este planejamento para hoje.</p>;
  if (!routine)
    return (
      <>
        <p>
          {entry.kind === "cardio"
            ? "Crie uma ficha com exercícios de cardio para iniciar por aqui."
            : "A ficha deste planejamento não está disponível."}
        </p>
        <button className="gym-secondary" onClick={() => onGo("builder:new")}>
          Criar ficha
        </button>
      </>
    );
  return (
    <>
      {!entry.routine_id && entry.kind === "cardio" && (
        <label>
          Ficha de cardio
          <select
            value={routine.id}
            onChange={(event) => setChoice(event.target.value)}
          >
            {cardioChoices.map((item) => (
              <option key={item.id} value={item.id}>
                {item.content.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        className="gym-primary"
        disabled={starting || activeWorkout}
        onClick={() => void onStart(routine)}
      >
        Iniciar treino de hoje
      </button>
      {activeWorkout && (
        <>
          <p>Finalize o treino em andamento para iniciar outro.</p>
          <button className="gym-secondary" onClick={() => onGo("session")}>
            Abrir treino em andamento
          </button>
        </>
      )}
    </>
  );
}

function ScheduleEditor({
  data,
  day,
  entry,
  onChanged,
  onGo,
  onLoad,
  offline,
}: Props & { entry?: ScheduledDay }) {
  const storageKey = agendaDraftKey(data.person.id, day);
  const [draft, setDraft] = useState<ScheduleDraft>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (
        saved?.original_day === day &&
        isCalendarDay(saved.day) &&
        typeof saved.id === "string" &&
        Number.isInteger(saved.revision) &&
        ["routine", "cardio", "rest"].includes(saved.kind)
      )
        return saved;
    } catch {
      /* Keep the form usable if the stored draft is unreadable. */
    }
    return {
      ...(entry || {
        id: crypto.randomUUID(),
        day,
        kind: "routine",
        routine_id: null,
        notes: null,
        revision: 0,
      }),
      original_day: day,
    };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [latest, setLatest] = useState<ScheduledDay | null>(null);
  const [removed, setRemoved] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft));
      notifyLocalRecordsChanged();
    } catch {
      queueMicrotask(() =>
        setError("Não foi possível guardar este rascunho no aparelho."),
      );
    }
  }, [draft, storageKey]);
  const choices = data.routines.filter(
    (routine) =>
      draft.kind !== "cardio" || routineHasCardio(routine, data.catalog),
  );
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setLatest(null);
    setRemoved(false);
    const body = {
      day: draft.day,
      kind: draft.kind,
      routine_id: draft.kind === "rest" ? null : draft.routine_id,
      notes: draft.notes?.trim() || null,
      revision: draft.revision,
    };
    try {
      let saved: ScheduledDay;
      try {
        saved = await gymRequest<ScheduledDay>(
          `schedule/${draft.id}`,
          "PUT",
          body,
        );
      } catch (cause) {
        if (!(cause instanceof GymError) || cause.status !== 409) throw cause;
        let current: ScheduledDay | undefined;
        try {
          current = await gymRequest<ScheduledDay>(`schedule/${draft.id}`);
        } catch {
          current = (await onLoad(mondayOf(day))).days.find(
            (item) => item.day === day,
          );
        }
        if (current && scheduleKey(current) === scheduleKey(body))
          saved = current;
        else {
          if (
            current &&
            (current.revision !== draft.revision || current.id !== draft.id)
          )
            setLatest(current);
          if (!current && draft.revision > 0) setRemoved(true);
          throw cause;
        }
      }
      await onChanged(saved);
      localStorage.removeItem(storageKey);
      notifyLocalRecordsChanged();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar o planejamento.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!entry) return;
    setBusy(true);
    setError("");
    try {
      await gymRequest(`schedule/${entry.id}`, "DELETE", {
        revision: entry.revision,
      });
      await onChanged(entry, true);
      localStorage.removeItem(storageKey);
      notifyLocalRecordsChanged();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível remover.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="gym-form gym-agenda-editor" onSubmit={save}>
      <fieldset className="gym-fieldset" disabled={busy}>
        <h3>Planejar ou reagendar dia</h3>
        <label>
          Data planejada
          <input
            type="date"
            name="planned_day"
            required
            value={draft.day}
            onChange={(event) =>
              setDraft({ ...draft, day: event.target.value })
            }
          />
        </label>
        <label>
          Tipo
          <select
            name="plan_kind"
            value={draft.kind}
            onChange={(event) =>
              setDraft({
                ...draft,
                kind: event.target.value as ScheduledDay["kind"],
                routine_id: null,
              })
            }
          >
            <option value="routine">Ficha de treino</option>
            <option value="cardio">Cardio</option>
            <option value="rest">Descanso</option>
          </select>
        </label>
        {draft.kind !== "rest" && (
          <label>
            {draft.kind === "cardio"
              ? "Ficha de cardio · opcional"
              : "Ficha de treino"}
            <select
              name="planned_routine"
              required={draft.kind === "routine"}
              value={draft.routine_id || ""}
              onChange={(event) =>
                setDraft({ ...draft, routine_id: event.target.value || null })
              }
            >
              <option value="">
                {draft.kind === "cardio"
                  ? "Reservar dia para cardio"
                  : "Escolha uma ficha"}
              </option>
              {choices.map((routine) => (
                <option key={routine.id} value={routine.id}>
                  {routine.content.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Observações · opcional
          <textarea
            name="plan_notes"
            rows={2}
            maxLength={500}
            value={draft.notes || ""}
            onChange={(event) =>
              setDraft({ ...draft, notes: event.target.value })
            }
          />
        </label>
        {offline && (
          <p>
            O rascunho fica neste aparelho. Conecte-se para salvar na agenda.
          </p>
        )}
        {error && (
          <p className="gym-alert" role="alert">
            {error}
          </p>
        )}
        {latest && (
          <button
            type="button"
            className="gym-secondary"
            onClick={() => {
              localStorage.setItem(
                `${storageKey}:previous`,
                JSON.stringify(draft),
              );
              setDraft({ ...latest, original_day: day });
              setLatest(null);
              setError("");
            }}
          >
            Carregar planejamento do servidor
          </button>
        )}
        {removed && (
          <button
            type="button"
            className="gym-secondary"
            onClick={() => {
              localStorage.setItem(
                `${storageKey}:previous`,
                JSON.stringify(draft),
              );
              setDraft({ ...draft, id: crypto.randomUUID(), revision: 0 });
              setRemoved(false);
              setError("");
            }}
          >
            Criar novo planejamento
          </button>
        )}
        <button className="gym-primary" type="submit">
          {busy ? "Salvando…" : "Salvar planejamento"}
        </button>
        <button
          className="gym-secondary"
          type="button"
          onClick={() => onGo(`agenda:${day}`, true, { scroll: false })}
        >
          Voltar ao dia
        </button>
        {entry &&
          (confirmRemove ? (
            <div className="gym-stack">
              <p>
                Remover este planejamento? Seus treinos registrados permanecem
                no histórico.
              </p>
              <button
                type="button"
                className="gym-danger"
                onClick={() => void remove()}
              >
                Confirmar remoção do planejamento
              </button>
              <button
                type="button"
                className="gym-secondary"
                onClick={() => setConfirmRemove(false)}
              >
                Manter planejamento
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="gym-text-button gym-danger-text"
              onClick={() => setConfirmRemove(true)}
            >
              Remover planejamento
            </button>
          ))}
      </fieldset>
    </form>
  );
}
