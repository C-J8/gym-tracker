"use client";

import { useState } from "react";
import { catalogChoices, variantKey } from "../lib/catalog";
import {
  formatDate,
  formatSet,
  historyExercises,
  type Variant,
  type Workout,
} from "../lib/workout";

const colors = ["#80b7ff", "#8ce2b4", "#f78d8d", "#bf9cf6", "#f8b56d"];

export function HistoryView({
  workouts,
  catalog,
}: {
  workouts: Workout[];
  catalog: Variant[];
}) {
  const used = new Set(
    workouts.flatMap((workout) =>
      historyExercises(workout).map((item) => item.variant_id),
    ),
  );
  const groups = [
    ...new Set(
      catalog
        .filter((variant) => used.has(variant.id))
        .map((variant) => variant.muscle_group),
    ),
  ];
  const [group, setGroup] = useState(groups[0] || "");
  const sessions = workouts
    .filter((workout) =>
      historyExercises(workout).some(
        (item) =>
          catalog.find((variant) => variant.id === item.variant_id)
            ?.muscle_group === group,
      ),
    )
    .slice(0, 5)
    .reverse();
  const ids = new Set(
    sessions.flatMap((workout) =>
      historyExercises(workout).map((item) => item.variant_id),
    ),
  );
  const variants = catalogChoices(
    catalog.filter((item) => item.muscle_group === group && ids.has(item.id)),
  );
  const [selected, setSelected] = useState("");
  const variant = variants.find((item) => item.id === selected) || variants[0];
  const records = sessions.map((workout) => ({
    workout,
    sets: historyExercises(workout)
      .filter((item) => {
        const candidate = catalog.find((entry) => entry.id === item.variant_id);
        return (
          candidate && variant && variantKey(candidate) === variantKey(variant)
        );
      })
      .flatMap((item) => item.sets),
  }));
  const metric = (set: (typeof records)[number]["sets"][number]) =>
    variant?.tracking === "strength"
      ? Number(set.weight_kg)
      : Number(set.seconds) / (variant?.tracking === "cardio" ? 60 : 1);
  const maximum = Math.max(
    1,
    ...records.flatMap((record) => record.sets.map(metric)),
  );
  const maxNumber = Math.min(
    50,
    Math.max(
      0,
      ...records.flatMap((record) =>
        record.sets.map((set, index) => set.number || index + 1),
      ),
    ),
  );
  const x = (index: number) =>
    48 + index * (248 / Math.max(1, records.length - 1));
  const y = (value: number) => 180 - (value / maximum) * 140;
  const latest = records.filter((record) => record.sets.length).at(-1);
  const unit =
    variant?.tracking === "strength"
      ? "kg"
      : variant?.tracking === "cardio"
        ? "min"
        : "s";
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Um músculo, cinco sessões</p>
        <h1>Últimos treinos</h1>
      </div>
      {groups.length ? (
        <>
          <label>
            Músculo
            <select
              value={group}
              onChange={(event) => {
                setGroup(event.target.value);
                setSelected("");
              }}
            >
              {groups.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Exercício e aparelho
            <select
              value={variant?.id || ""}
              onChange={(event) => setSelected(event.target.value)}
            >
              {variants.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.exercise} · {item.equipment}
                  {item.location ? ` · ${item.location}` : ""}
                </option>
              ))}
            </select>
          </label>
          <section className="gym-card">
            <h2>{variant?.exercise}</h2>
            <p>
              {variant?.equipment} · {unit}
              {variant?.load_basis === "por_halter" ? " por halter" : ""}
            </p>
            <svg
              className="gym-chart"
              viewBox="0 0 320 230"
              role="img"
              aria-label={`Últimas ${records.length} sessões de ${group}. ${variant?.exercise}, em ${unit}. Uma linha por série; lacunas indicam exercício não realizado.`}
            >
              {[0, 0.5, 1].map((ratio) => (
                <g key={ratio}>
                  <line
                    x1="48"
                    y1={y(maximum * ratio)}
                    x2="296"
                    y2={y(maximum * ratio)}
                    stroke="#3b414e"
                  />
                  <text
                    x="39"
                    y={y(maximum * ratio) + 5}
                    textAnchor="end"
                    fill="#b1b9c8"
                    fontSize="14"
                  >
                    {Number((maximum * ratio).toFixed(1))}
                  </text>
                </g>
              ))}
              {Array.from({ length: maxNumber }, (_, index) => {
                const number = index + 1;
                const points = records.map((record, position) => ({
                  position,
                  set: record.sets.find(
                    (set, order) => (set.number || order + 1) === number,
                  ),
                }));
                return (
                  <g key={number}>
                    {points.map((point, position) => {
                      const previous = points[position - 1];
                      return point.set && previous?.set ? (
                        <line
                          key={position}
                          x1={x(previous.position)}
                          y1={y(metric(previous.set))}
                          x2={x(point.position)}
                          y2={y(metric(point.set))}
                          stroke={colors[index % colors.length]}
                          strokeWidth="2"
                        />
                      ) : null;
                    })}
                    {points
                      .filter((point) => point.set)
                      .map((point) => (
                        <circle
                          key={point.position}
                          cx={x(point.position)}
                          cy={y(metric(point.set!))}
                          r={4}
                          fill={colors[index % colors.length]}
                        >
                          <title>
                            {formatDate(
                              records[point.position].workout.workout_date,
                            )}{" "}
                            · série {number}: {formatSet(point.set!, variant)}
                          </title>
                        </circle>
                      ))}
                  </g>
                );
              })}
              {records.map((record, index) => (
                <text
                  key={record.workout.id}
                  x={x(index)}
                  y="210"
                  fill="#b1b9c8"
                  fontSize="14"
                  textAnchor="middle"
                >
                  {record.workout.workout_date.slice(8)}/
                  {record.workout.workout_date.slice(5, 7)}
                </text>
              ))}
            </svg>
            <div className="gym-chart-legend">
              {Array.from({ length: maxNumber }, (_, index) => (
                <span key={index}>
                  <i style={{ background: colors[index % colors.length] }} />
                  Série {index + 1}
                </span>
              ))}
            </div>
          </section>
          <section className="gym-insights">
            <h2>Sobre estes treinos</h2>
            <p>
              {sessions.length} sessões mais recentes de{" "}
              {group.toLocaleLowerCase("pt-BR")}. O exercício selecionado foi
              registrado em{" "}
              {records.filter((record) => record.sets.length).length} delas.
            </p>
            {latest && (
              <p>
                Último registro em {formatDate(latest.workout.workout_date)}:{" "}
                {latest.sets.map((set) => formatSet(set, variant)).join("; ")}.
              </p>
            )}
            <p>Aparelhos e locais diferentes têm registros separados.</p>
          </section>
        </>
      ) : (
        <p className="gym-empty">
          Conclua um treino para acompanhar seus registros aqui.
        </p>
      )}
    </div>
  );
}
