"use client";

import {
  formatDate,
  historyExercises,
  muscleColors,
  type Variant,
  type Target,
  type Workout,
} from "../lib/workout";

export function Muscles({
  ids,
  catalog,
}: {
  ids: string[];
  catalog: Variant[];
}) {
  const groups = [
    ...new Set(
      ids
        .map((id) => catalog.find((item) => item.id === id)?.muscle_group)
        .filter(Boolean),
    ),
  ] as string[];
  return (
    <div className="gym-muscles">
      {groups.map((group) => (
        <span
          key={group}
          className="gym-muscle"
          style={{ color: muscleColors[group] || "#c0c8d7" }}
        >
          {group}
        </span>
      ))}
    </div>
  );
}

export function WorkoutCard({
  workout,
  catalog,
  onClick,
}: {
  workout: Workout;
  catalog: Variant[];
  onClick: () => void;
}) {
  const exercises = historyExercises(workout);
  return (
    <button className="gym-card gym-card-button" onClick={onClick}>
      <span className="gym-muted">{formatDate(workout.workout_date)}</span>
      <strong>{workout.name || "Treino"}</strong>
      <Muscles
        ids={exercises.map((item) => item.variant_id)}
        catalog={catalog}
      />
      <span>
        {exercises.length} exercícios ·{" "}
        {exercises.reduce((sum, item) => sum + item.sets.length, 0)} registros
      </span>
    </button>
  );
}

export function SetFields({
  set,
  variant,
  onChange,
  disabled = false,
}: {
  set: Target;
  variant: Variant;
  onChange: (patch: Partial<Target>) => void;
  disabled?: boolean;
}) {
  const number = (value: string) => (value === "" ? null : Number(value));
  return (
    <div className="gym-set-fields">
      {variant.tracking === "strength" ? (
        <>
          <label>
            {variant.load_basis === "adicional" ? "Kg extras" : "Kg"}
            <input
              type="number"
              min={variant.load_basis === "adicional" ? 0 : 0.1}
              max={500}
              step="0.01"
              inputMode="decimal"
              value={set.weight_kg ?? ""}
              onChange={(event) =>
                onChange({ weight_kg: number(event.target.value) })
              }
              disabled={disabled}
            />
          </label>
          <label>
            Reps
            <input
              type="number"
              min={1}
              max={200}
              step={1}
              inputMode="numeric"
              value={set.reps ?? ""}
              onChange={(event) =>
                onChange({ reps: number(event.target.value) })
              }
              disabled={disabled}
            />
          </label>
        </>
      ) : (
        <>
          <label>
            {variant.tracking === "cardio" ? "Minutos" : "Segundos"}
            <input
              type="number"
              min={variant.tracking === "cardio" ? 0.1 : 1}
              max={variant.tracking === "cardio" ? 1440 : 86400}
              step={variant.tracking === "cardio" ? "any" : 1}
              inputMode="decimal"
              value={
                set.seconds == null
                  ? ""
                  : variant.tracking === "cardio"
                    ? Number((set.seconds / 60).toFixed(4))
                    : set.seconds
              }
              onChange={(event) => {
                const value = number(event.target.value);
                onChange({
                  seconds:
                    value == null
                      ? null
                      : Math.round(
                          value * (variant.tracking === "cardio" ? 60 : 1),
                        ),
                });
              }}
              disabled={disabled}
            />
          </label>
          {variant.supports_distance && (
            <label>
              Km · opc.
              <input
                type="number"
                min={0}
                max={1000}
                step="0.001"
                inputMode="decimal"
                value={set.distance_km ?? ""}
                onChange={(event) =>
                  onChange({ distance_km: number(event.target.value) })
                }
                disabled={disabled}
              />
            </label>
          )}
        </>
      )}
    </div>
  );
}
