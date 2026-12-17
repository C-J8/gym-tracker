"use client";

import { useEffect, useState } from "react";
import {
  defaultSets,
  contentKey,
  contentFromHistory,
  GymError,
  gymRequest,
  muscleColors,
  validTarget,
  type Content,
  type Routine,
  type Variant,
  type Workout,
  type LocalDraft,
} from "../lib/workout";
import { SetFields } from "./shared-components";
import { catalogChoices, variantKey } from "../lib/catalog";
import { notifyLocalRecordsChanged } from "../lib/sync-status";
import { routineCopy } from "../lib/routine-copy";

type BuilderDraft = Routine & { workout_date?: string; session_base?: Content };
const historyDraft = (workout: Workout): BuilderDraft => ({
  id: workout.id,
  revision: workout.revision,
  workout_date: workout.workout_date,
  content: contentFromHistory(workout),
});

export function RoutineBuilder({
  userId,
  routine,
  duplicateOf,
  record,
  session,
  onSessionSaved,
  catalog,
  onSaved,
  onCancel,
}: {
  userId: string;
  routine?: Routine;
  duplicateOf?: Routine;
  record?: Workout;
  session?: LocalDraft;
  onSessionSaved?: (content: Content, original: Content) => Promise<void>;
  catalog: Variant[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const preserveNumbers = !!record || !!session;
  const storageKey = session
    ? `gym:session-edit:v1:${userId}:${session.workoutId}`
    : record
      ? `gym:history-edit:v1:${userId}:${record.id}`
      : `gym:routine:v1:${userId}:${duplicateOf ? `copy:${duplicateOf.id}` : routine?.id || "new"}`;
  const [initial] = useState(() => {
    const fallback: BuilderDraft = session
      ? {
          id: session.workoutId,
          revision: session.revision,
          content: structuredClone(session.content),
          session_base: structuredClone(session.content),
        }
      : record
        ? historyDraft(record)
        : routine
          ? structuredClone(routine)
          : duplicateOf
            ? routineCopy(duplicateOf, crypto.randomUUID())
            : {
                id: crypto.randomUUID(),
                revision: 0,
                content: { name: "", notes: "", exercises: [] },
              };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved?.id && Array.isArray(saved.content?.exercises)) {
        const conflict =
          !session &&
          saved.revision !== (record?.revision || routine?.revision || 0);
        return {
          draft: saved as BuilderDraft,
          conflict,
          error: conflict
            ? "Este registro mudou no servidor. Seu rascunho local foi mantido; carregue a versão atual antes de editar novamente."
            : "",
        };
      }
    } catch {
      /* The form remains usable if browser storage is unavailable. */
    }
    return { draft: fallback, conflict: false, error: "" };
  });
  const [draft, setDraft] = useState(initial.draft);
  const [original] = useState(
    () =>
      session && structuredClone(initial.draft.session_base || session.content),
  );
  const [selected, setSelected] = useState("");
  const [error, setError] = useState(initial.error);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(initial.conflict);
  useEffect(() => {
    if (!draft.id) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft));
      notifyLocalRecordsChanged();
    } catch {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Report a failed browser storage write.
      setError(
        "Não foi possível guardar o rascunho neste navegador. Salve a ficha antes de fechar.",
      );
    }
  }, [draft, storageKey]);

  function update(change: (content: Content) => void) {
    setDraft((previous) => {
      const next = structuredClone(previous);
      change(next.content);
      return next;
    });
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (conflict) return;
    setError("");
    const content = { ...draft.content, name: draft.content.name.trim() };
    if (
      !content.name ||
      !content.exercises.length ||
      content.exercises.some((exercise) => {
        const variant = catalog.find((item) => item.id === exercise.variant_id);
        return (
          !variant ||
          !exercise.sets.length ||
          exercise.sets.some((set) => !validTarget(set, variant, !record)) ||
          !Number.isInteger(exercise.rest_seconds) ||
          exercise.rest_seconds < 0 ||
          exercise.rest_seconds > 3600
        );
      })
    ) {
      setError(
        record
          ? "Informe o nome, a data e os valores realizados em cada série."
          : "Informe o nome, adicione exercícios e confira as repetições ou o tempo. A carga é opcional na ficha.",
      );
      return;
    }
    setBusy(true);
    try {
      if (session && onSessionSaved && original) {
        await onSessionSaved(content, original);
        localStorage.removeItem(storageKey);
        notifyLocalRecordsChanged();
        return;
      }
      let saved: BuilderDraft;
      try {
        saved = record
          ? historyDraft(
              await gymRequest<Workout>(`workouts/${draft.id}/history`, "PUT", {
                content,
                revision: draft.revision,
                workout_date: draft.workout_date,
              }),
            )
          : await gymRequest<Routine>(`routines/${draft.id}`, "PUT", {
              content,
              revision: draft.revision,
            });
      } catch (cause) {
        if (!(cause instanceof GymError) || cause.status !== 409) throw cause;
        const current: BuilderDraft | undefined = record
          ? historyDraft(await gymRequest<Workout>(`workouts/${draft.id}`))
          : (await gymRequest<Routine[]>("routines")).find(
              (item) => item.id === draft.id,
            );
        if (
          !current ||
          contentKey(current.content) !== contentKey(content) ||
          (record && current.workout_date !== draft.workout_date)
        ) {
          setConflict(true);
          throw cause;
        }
        saved = current; // The previous response was lost after a successful save.
      }
      setDraft(saved);
      await onSaved();
      localStorage.removeItem(storageKey);
      notifyLocalRecordsChanged();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar. Seu rascunho foi mantido.",
      );
    } finally {
      setBusy(false);
    }
  }

  const groups = [...new Set(catalog.map((item) => item.muscle_group))];
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">
          {record ? "Corrigir seu histórico" : "Sua ficha, do seu jeito"}
        </p>
        <h1>
          {session
            ? "Editar treino em andamento"
            : record
              ? "Editar registro"
              : duplicateOf
                ? "Duplicar treino"
                : routine
                  ? "Editar treino"
                  : "Criar treino"}
        </h1>
        {session && (
          <p>
            As mudanças valem para este treino. A ficha original continua
            disponível para os próximos dias.
          </p>
        )}
        {duplicateOf && (
          <p>
            Cópia de {duplicateOf.content.name}. Escolha um nome e ajuste a
            ficha antes de salvar.
          </p>
        )}
      </div>
      <form className="gym-form" onSubmit={save}>
        <fieldset disabled={busy} className="gym-fieldset">
          {record && (
            <label>
              Data do treino
              <input
                type="date"
                name="workout_date"
                required
                value={draft.workout_date || ""}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    workout_date: event.target.value,
                  }))
                }
              />
            </label>
          )}
          <label>
            Nome do treino
            <input
              value={draft.content.name}
              onChange={(event) =>
                update((content) => {
                  content.name = event.target.value;
                })
              }
              placeholder="Ex.: Superior A"
              maxLength={120}
              required
            />
          </label>
          <label>
            Observações · opcional
            <textarea
              value={draft.content.notes || ""}
              onChange={(event) =>
                update((content) => {
                  content.notes = event.target.value;
                })
              }
              rows={2}
              maxLength={4000}
              placeholder="Anote como você quer organizar o treino"
            />
          </label>
          <h2>Exercícios</h2>
          {draft.content.exercises.map((exercise, index) => {
            const variant = catalog.find(
              (item) => item.id === exercise.variant_id,
            );
            if (!variant)
              return (
                <p key={exercise.variant_id} role="alert">
                  Exercício indisponível. Atualize o catálogo.
                </p>
              );
            return (
              <section
                className="gym-card gym-builder-exercise"
                key={exercise.variant_id}
              >
                <span
                  className="gym-muscle"
                  style={{ color: muscleColors[variant.muscle_group] }}
                >
                  {variant.muscle_group}
                </span>
                <h3>
                  {index + 1}. {variant.exercise}
                </h3>
                <p>
                  {variant.equipment}
                  {variant.location ? ` · ${variant.location}` : ""}
                  {variant.load_basis === "por_halter"
                    ? " · kg por halter"
                    : ""}
                </p>
                <div className="gym-actions gym-small-actions">
                  <button
                    type="button"
                    className="gym-secondary"
                    disabled={index === 0}
                    onClick={() =>
                      update((content) => {
                        [
                          content.exercises[index - 1],
                          content.exercises[index],
                        ] = [
                          content.exercises[index],
                          content.exercises[index - 1],
                        ];
                      })
                    }
                  >
                    Subir
                  </button>
                  <button
                    type="button"
                    className="gym-secondary"
                    disabled={index === draft.content.exercises.length - 1}
                    onClick={() =>
                      update((content) => {
                        [
                          content.exercises[index + 1],
                          content.exercises[index],
                        ] = [
                          content.exercises[index],
                          content.exercises[index + 1],
                        ];
                      })
                    }
                  >
                    Descer
                  </button>
                  <button
                    type="button"
                    className="gym-text-button gym-danger-text"
                    onClick={() => {
                      if (
                        session &&
                        exercise.sets.some((set) => set.done) &&
                        !window.confirm(
                          "Este exercício tem séries realizadas. Remover o exercício e essas séries deste treino?",
                        )
                      )
                        return;
                      update((content) => {
                        content.exercises.splice(index, 1);
                      });
                    }}
                  >
                    Remover
                  </button>
                </div>
                {exercise.sets.map((set, setIndex) => (
                  <div
                    className="gym-set"
                    key={
                      preserveNumbers ? set.number || setIndex + 1 : setIndex
                    }
                  >
                    <span className="gym-set-number">
                      {preserveNumbers
                        ? set.number || setIndex + 1
                        : setIndex + 1}
                    </span>
                    <SetFields
                      set={set}
                      variant={variant}
                      onChange={(patch) =>
                        update((content) => {
                          Object.assign(
                            content.exercises[index].sets[setIndex],
                            patch,
                          );
                        })
                      }
                    />
                    <button
                      type="button"
                      className="gym-remove"
                      aria-label={`Remover série ${preserveNumbers ? set.number || setIndex + 1 : setIndex + 1} de ${variant.exercise}`}
                      disabled={exercise.sets.length === 1}
                      onClick={() => {
                        if (
                          session &&
                          set.done &&
                          !window.confirm(
                            "Remover esta série já realizada deste treino?",
                          )
                        )
                          return;
                        update((content) => {
                          content.exercises[index].sets.splice(setIndex, 1);
                          if (!preserveNumbers)
                            content.exercises[index].sets.forEach(
                              (target, order) => {
                                target.number = order + 1;
                              },
                            );
                        });
                      }}
                    >
                      −
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="gym-text-button"
                  disabled={
                    exercise.sets.length >= 50 ||
                    (preserveNumbers &&
                      Math.max(
                        ...exercise.sets.map((entry) => entry.number || 0),
                      ) >= 50)
                  }
                  onClick={() =>
                    update((content) => {
                      const sets = content.exercises[index].sets;
                      const number = preserveNumbers
                        ? Math.max(
                            0,
                            ...sets.map((entry) => entry.number || 0),
                          ) + 1
                        : sets.length + 1;
                      if (number > 50) return;
                      sets.push({
                        ...sets[sets.length - 1],
                        number,
                        ...(session ? { done: false } : {}),
                      });
                    })
                  }
                >
                  + Adicionar série
                </button>
                <label className="gym-rest-field">
                  Descanso · segundos
                  <input
                    type="number"
                    min={0}
                    max={3600}
                    step={1}
                    value={exercise.rest_seconds}
                    onChange={(event) =>
                      update((content) => {
                        content.exercises[index].rest_seconds = Number(
                          event.target.value,
                        );
                      })
                    }
                  />
                </label>
              </section>
            );
          })}
          {!draft.content.exercises.length && (
            <p className="gym-empty">
              Adicione os exercícios que farão parte do treino.
            </p>
          )}
          <label>
            Adicionar exercício e aparelho
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Escolha um exercício</option>
              {groups.map((group) => (
                <optgroup label={group} key={group}>
                  {catalogChoices(catalog)
                    .filter((item) => item.muscle_group === group)
                    .sort(
                      (a, b) =>
                        a.exercise.localeCompare(b.exercise, "pt-BR") ||
                        a.equipment.localeCompare(b.equipment, "pt-BR"),
                    )
                    .map((item) => (
                      <option
                        value={item.id}
                        key={item.id}
                        disabled={draft.content.exercises.some((exercise) => {
                          const added = catalog.find(
                            (variant) => variant.id === exercise.variant_id,
                          );
                          return (
                            added && variantKey(added) === variantKey(item)
                          );
                        })}
                      >
                        {item.exercise} · {item.equipment}
                        {item.location ? ` · ${item.location}` : ""}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="gym-secondary"
            disabled={!selected || draft.content.exercises.length >= 50}
            onClick={() => {
              const variant = catalog.find((item) => item.id === selected);
              if (
                !variant ||
                draft.content.exercises.some((item) => {
                  const added = catalog.find(
                    (candidate) => candidate.id === item.variant_id,
                  );
                  return added && variantKey(added) === variantKey(variant);
                })
              )
                return;
              update((content) => {
                content.exercises.push({
                  variant_id: selected,
                  sets: defaultSets(variant),
                  rest_seconds: variant.tracking === "cardio" ? 0 : 90,
                });
              });
              setSelected("");
            }}
          >
            + Adicionar exercício
          </button>
          <p className="gym-muted">
            {record
              ? "Preencha as séries realizadas. As alterações valem somente para este registro."
              : "Defina repetições ou tempo. Carga e distância são opcionais na ficha."}
          </p>
          {error && (
            <div className="gym-alert" role="alert">
              {error}
            </div>
          )}
          {conflict && (
            <button
              type="button"
              className="gym-secondary"
              onClick={async () => {
                setBusy(true);
                try {
                  const current = record
                    ? historyDraft(
                        await gymRequest<Workout>(`workouts/${draft.id}`),
                      )
                    : (await gymRequest<Routine[]>("routines")).find(
                        (item) => item.id === draft.id,
                      );
                  if (!current)
                    throw Error("Ficha não encontrada no servidor.");
                  localStorage.setItem(
                    `${storageKey}:previous`,
                    JSON.stringify(draft),
                  );
                  setDraft(current);
                  setConflict(false);
                  setError("");
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Não foi possível atualizar.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {record
                ? "Carregar registro do servidor"
                : "Carregar ficha do servidor"}
            </button>
          )}
          <button type="submit" className="gym-primary">
            {busy
              ? "Salvando…"
              : session
                ? "Salvar treino atual"
                : record
                  ? "Salvar alterações"
                  : "Salvar treino"}
          </button>
          <button type="button" className="gym-secondary" onClick={onCancel}>
            {session
              ? "Voltar ao treino"
              : record
                ? "Voltar ao registro"
                : "Voltar às fichas"}
          </button>
        </fieldset>
      </form>
    </div>
  );
}
