"use client";
import { useState } from "react";
import {
  formatDate,
  formatSet,
  gymRequest,
  GymError,
  localDate,
  type Routine,
  type Variant,
} from "../lib/workout";
import type { GymData, Person } from "../lib/offline";
import { matchedWorkouts, mondayOf, scheduleName } from "../lib/weekly-plan";
import { RemoteStatus, useRemote } from "./use-remote";

type Go = (view: string, replace?: boolean) => void;
type ActualRecord = {
  weight_kg: string;
  reps: number;
  day: string;
  workout_id: string;
};
type PersonalRecord = {
  variant_id: string;
  exercise: string;
  muscle_group: string;
  equipment: string;
  location: string;
  load_basis: string;
  best_load: ActualRecord;
  best_reps: ActualRecord;
};

export function RecordsView({
  onOpen,
}: {
  onOpen: (id: string) => Promise<void>;
}) {
  const remote = useRemote<PersonalRecord[]>("records");
  const [muscle, setMuscle] = useState(""),
    [error, setError] = useState("");
  const groups = [
    ...new Set(
      remote.data?.map((row) =>
        row.muscle_group === "Ombro" ? "Ombros" : row.muscle_group,
      ),
    ),
  ];
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Sua melhor marca</p>
        <h1>Recordes pessoais</h1>
        <p>
          Melhores séries realizadas. Cada exercício, aparelho, local e base de
          carga é comparado separadamente.
        </p>
      </div>
      <RemoteStatus {...remote} retry={remote.load} />
      {error && (
        <p className="gym-alert" role="alert">
          {error}
        </p>
      )}
      {!!groups.length && (
        <label>
          Músculo
          <select
            aria-label="Músculo dos recordes"
            value={muscle}
            onChange={(e) => setMuscle(e.target.value)}
          >
            <option value="">Todos</option>
            {groups.map((group) => (
              <option key={group}>{group}</option>
            ))}
          </select>
        </label>
      )}
      {remote.data?.length === 0 && (
        <p>
          Seus recordes aparecerão depois de registrar séries de força
          concluídas.
        </p>
      )}
      {remote.data
        ?.filter(
          (row) =>
            !muscle ||
            (row.muscle_group === "Ombro" ? "Ombros" : row.muscle_group) ===
              muscle,
        )
        .map((row) => {
          const variant: Variant = {
            ...row,
            id: row.variant_id,
            tracking: "strength",
            supports_distance: false,
          };
          return (
            <section
              className="gym-card gym-stack"
              key={`${row.variant_id}:${row.equipment}:${row.location}:${row.load_basis}`}
            >
              <div>
                <h2>{row.exercise}</h2>
                <p>
                  {row.equipment}
                  {row.location ? ` · ${row.location}` : ""} ·{" "}
                  {(
                    {
                      total: "Carga total",
                      por_halter: "Por halter",
                      por_lado: "Por lado",
                      adicional: "Carga adicional",
                    } as Record<string, string>
                  )[row.load_basis] || row.load_basis}
                </p>
              </div>
              {(
                [
                  ["Maior carga", row.best_load],
                  ["Mais repetições", row.best_reps],
                ] as const
              ).map(([label, record]) => (
                <div key={label}>
                  <h3>{label}</h3>
                  <strong>{formatSet(record, variant)}</strong>
                  <p>{formatDate(record.day)}</p>
                  <button
                    className="gym-text-button"
                    onClick={() => {
                      setError("");
                      void onOpen(record.workout_id).catch((cause) =>
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : "Não foi possível abrir o registro.",
                        ),
                      );
                    }}
                  >
                    Ver treino de {formatDate(record.day)}
                  </button>
                </div>
              ))}
            </section>
          );
        })}
    </div>
  );
}

export function ProfileEditor({
  person,
  onSaved,
  onGo,
}: {
  person: Person;
  onSaved: (person: Person) => void;
  onGo: Go;
}) {
  const [form, setForm] = useState({
    revision: person.profile_revision || 0,
    display_name: person.display_name,
    weekly_goal: person.weekly_goal || 3,
    share_workout_name: person.share_workout_name !== false,
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState(false);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const updated = await gymRequest<Person>("me", "PUT", {
        ...form,
        display_name: form.display_name.trim(),
      });
      onSaved(updated);
      onGo("profile", true);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar o perfil.",
      );
      if (cause instanceof GymError && cause.status === 409) setConflict(true);
    } finally {
      setBusy(false);
    }
  }
  async function loadCurrent() {
    setBusy(true);
    try {
      const current = await gymRequest<Person>("me");
      setForm({
        revision: current.profile_revision || 0,
        display_name: current.display_name,
        weekly_goal: current.weekly_goal || 3,
        share_workout_name: current.share_workout_name !== false,
      });
      setConflict(false);
      setError("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível carregar o perfil.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Seu jeito de treinar</p>
        <h1>Editar perfil</h1>
      </div>
      <form onSubmit={save}>
        <fieldset className="gym-fieldset" disabled={busy}>
          <label>
            Seu nome
            <input
              name="profile_name"
              required
              maxLength={120}
              value={form.display_name}
              onChange={(e) =>
                setForm({ ...form, display_name: e.target.value })
              }
            />
          </label>
          <label>
            Meta semanal de dias de treino
            <select
              name="weekly_goal"
              value={form.weekly_goal}
              onChange={(e) =>
                setForm({ ...form, weekly_goal: Number(e.target.value) })
              }
            >
              {Array.from({ length: 7 }, (_, i) => (
                <option value={i + 1} key={i}>
                  {i + 1} {i ? "dias" : "dia"}
                </option>
              ))}
            </select>
          </label>
          <label className="gym-checkbox-label">
            <input
              type="checkbox"
              name="share_workout_name"
              checked={form.share_workout_name}
              onChange={(e) =>
                setForm({ ...form, share_workout_name: e.target.checked })
              }
            />
            Mostrar o nome do treino nos meus check-ins
          </label>
          <p>
            Desativado, o grupo verá “Treino concluído”. Vale também para
            check-ins já publicados. Sua mensagem e a data continuam visíveis. A
            publicação continua sendo sua escolha.
          </p>
          {error && (
            <p className="gym-alert" role="alert">
              {error}
            </p>
          )}
          {conflict && (
            <button
              className="gym-secondary"
              type="button"
              onClick={() => void loadCurrent()}
            >
              Carregar perfil do servidor
            </button>
          )}
          <button className="gym-primary" type="submit">
            {busy ? "Salvando…" : "Salvar perfil"}
          </button>
          <button
            className="gym-secondary"
            type="button"
            onClick={() => onGo("profile", true)}
          >
            Voltar ao perfil
          </button>
        </fieldset>
      </form>
    </div>
  );
}

export function HomeOverview({
  data,
  onGo,
  onStart,
  active,
  busy,
}: {
  data: GymData;
  onGo: Go;
  onStart: (routine: Routine) => Promise<void>;
  active: boolean;
  busy: boolean;
}) {
  const today = localDate(),
    current = data.agenda?.[mondayOf(today)];
  const days = new Set(
    current?.workouts
      .filter((row) => row.status === "completed")
      .map((row) => row.workout_date),
  ).size;
  const goal = data.person.weekly_goal || 3;
  const planned = Object.values(data.agenda || {})
    .flatMap((week) =>
      week.days.filter(
        (day) =>
          day.day >= today &&
          day.kind !== "rest" &&
          !matchedWorkouts(day, week.workouts, data.catalog).length,
      ),
    )
    .sort((a, b) => a.day.localeCompare(b.day))[0];
  const rest = current?.days.find((day) => day.day === today)?.kind === "rest";
  const routine = data.routines.find((row) => row.id === planned?.routine_id);
  return (
    <>
      {!active && (
        <section className="gym-hero">
          <div>
            <p className="gym-eyebrow">
              {rest
                ? "Hoje"
                : planned
                  ? "Próximo treino"
                  : "Seu espaço de treino"}
            </p>
            <h2>
              {rest
                ? "Descanso planejado"
                : planned
                  ? scheduleName(planned, data.routines)
                  : "Uma série de cada vez"}
            </h2>
            <p>
              {rest
                ? "Seu próximo treino continua na agenda."
                : planned
                  ? formatDate(planned.day)
                  : "Monte sua ficha e planeje a semana."}
            </p>
          </div>
          <button
            className="gym-primary"
            disabled={busy}
            onClick={() => {
              if (!rest && planned?.day === today && routine)
                void onStart(routine);
              else
                onGo(
                  planned || rest
                    ? `agenda:${rest ? today : planned.day}`
                    : "routines",
                );
            }}
          >
            {!rest && planned?.day === today && routine
              ? "Iniciar treino de hoje"
              : planned || rest
                ? "Ver agenda"
                : "Meus treinos"}
          </button>
        </section>
      )}
      <section className="gym-card gym-stack" aria-label="Sua meta semanal">
        <div>
          <h2>
            Sua semana · {days} de {goal} dias
          </h2>
          <p>
            {days >= goal
              ? "Meta semanal atingida."
              : "Cada dia de treino concluído conta uma vez."}
          </p>
          <progress
            value={Math.min(days, goal)}
            max={goal}
            aria-label="Progresso da meta semanal"
          />
        </div>
        <div className="gym-actions">
          <button className="gym-secondary" onClick={() => onGo("agenda")}>
            Ver semana
          </button>
          <button
            className="gym-text-button"
            onClick={() => onGo("profile-edit")}
          >
            Ajustar meta
          </button>
        </div>
      </section>
      <button className="gym-secondary" onClick={() => onGo("events")}>
        Eventos e desafios
      </button>
    </>
  );
}

type SharedActivity = {
  id: string;
  group_id: string;
  group_name: string;
  author: string;
  workout_name: string;
  workout_date: string;
  note: string | null;
};
export function FriendsActivity({ onGo }: { onGo: Go }) {
  const remote = useRemote<SharedActivity[]>("social/activity");
  return (
    <section className="gym-stack" aria-label="Atividade dos amigos">
      <div className="gym-heading-row">
        <h2>Atividade dos amigos</h2>
        <button className="gym-text-button" onClick={() => onGo("groups")}>
          Meus grupos
        </button>
      </div>
      {remote.loading && !remote.data && <p>Carregando check-ins…</p>}
      {remote.error && (
        <p>Conecte-se ao servidor para atualizar os check-ins dos grupos.</p>
      )}
      {remote.data?.length === 0 && (
        <p>Os check-ins compartilhados nos seus grupos aparecerão aqui.</p>
      )}
      {remote.data?.slice(0, 5).map((post) => (
        <button
          className="gym-card gym-group-card"
          key={post.id}
          onClick={() => onGo(`group:${post.group_id}`)}
        >
          <span>
            {post.author} · {post.group_name}
          </span>
          <strong>{post.workout_name}</strong>
          <span>{formatDate(post.workout_date)}</span>
          {post.note && <p className="gym-group-note">{post.note}</p>}
        </button>
      ))}
    </section>
  );
}
