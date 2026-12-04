"use client";
import { useEffect, useState } from "react";
import { formatDate, gymRequest, GymError, localDate } from "../lib/workout";
import { shiftDay } from "../lib/weekly-plan";
import {
  eventDraftKey,
  eventKey,
  eventThemes,
  goalUnit,
  type EventBody,
  type EventDetail,
  type EventDraft,
  type TrainingEvent,
} from "../lib/events";
import { notifyLocalRecordsChanged } from "../lib/sync-status";
import { RemoteStatus, useRemote } from "./use-remote";
import type { GroupDetail } from "../lib/groups";

type Props = {
  view: string;
  owner: string;
  onGo: (view: string, replace?: boolean) => void;
};
const statusText = {
  planned: "Em breve",
  active: "Em andamento",
  finished: "Encerrado",
};

export function EventsView(props: Props) {
  const { view, onGo } = props;
  if (view.startsWith("event-new:"))
    return (
      <EventForm
        {...props}
        groupId={view.slice(10) === "personal" ? null : view.slice(10)}
      />
    );
  if (view.startsWith("event-edit:"))
    return <EventEditor {...props} id={view.slice(11)} />;
  if (view.startsWith("event:"))
    return <EventPage id={view.slice(6)} onGo={onGo} />;
  if (view.startsWith("group-events:"))
    return <GroupEvents {...props} groupId={view.slice(13)} />;
  return <EventList onGo={onGo} canCreate groupId={null} />;
}

function GroupEvents({ groupId, onGo }: Props & { groupId: string }) {
  const group = useRemote<GroupDetail>(`groups/${groupId}`);
  return (
    <>
      <RemoteStatus {...group} retry={group.load} />
      {group.data && (
        <EventList
          groupId={groupId}
          canCreate={group.data.is_admin}
          onGo={onGo}
        />
      )}
    </>
  );
}

function EventList({
  groupId,
  canCreate,
  onGo,
}: {
  groupId: string | null;
  canCreate: boolean;
  onGo: Props["onGo"];
}) {
  const remote = useRemote<TrainingEvent[]>(
    groupId ? `groups/${groupId}/events` : "events",
  );
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Um propósito para cada fase</p>
        <h1>{groupId ? "Eventos do grupo" : "Meus eventos e desafios"}</h1>
        <p>Defina um período, um tema e uma meta opcional.</p>
      </div>
      {groupId && (
        <button
          className="gym-text-button"
          onClick={() => onGo(`group:${groupId}`, true)}
        >
          Voltar ao grupo
        </button>
      )}
      {canCreate && (
        <button
          className="gym-primary"
          onClick={() => onGo(`event-new:${groupId || "personal"}`)}
        >
          Criar evento
        </button>
      )}
      <RemoteStatus {...remote} retry={remote.load} />
      {remote.data?.length === 0 && (
        <section className="gym-card">
          <h2>Nenhum evento por aqui</h2>
          <p>
            {canCreate
              ? "Planeje sua próxima semana de treino."
              : "Quem criou o grupo pode organizar o primeiro evento."}
          </p>
        </section>
      )}
      {remote.data?.map((event) => (
        <button
          className="gym-card gym-group-card"
          key={event.id}
          onClick={() => onGo(`event:${event.id}`)}
        >
          <span>
            {eventThemes[event.theme]} · {statusText[event.status]}
          </span>
          <strong>{event.title}</strong>
          <span>
            {formatDate(event.starts_on)} — {formatDate(event.ends_on)}
          </span>
          {event.goal_type && (
            <span>
              Meta: {event.goal_target}{" "}
              {goalUnit(event, event.goal_target || undefined)}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function EventPage({ id, onGo }: { id: string; onGo: Props["onGo"] }) {
  const remote = useRemote<EventDetail>(`events/${id}`);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  const event = remote.data;
  async function act(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível salvar.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <RemoteStatus {...remote} retry={remote.load} />
      {error && (
        <p className="gym-alert" role="alert">
          {error}
        </p>
      )}
      {event && (
        <>
          <div>
            <p className="gym-eyebrow">
              {eventThemes[event.theme]} · {statusText[event.status]}
            </p>
            <h1>{event.title}</h1>
            <p>
              {formatDate(event.starts_on)} — {formatDate(event.ends_on)}
            </p>
            {event.description && (
              <p className="gym-group-note">{event.description}</p>
            )}
          </div>
          <button
            className="gym-text-button"
            onClick={() =>
              onGo(
                event.group_id ? `group-events:${event.group_id}` : "events",
                true,
              )
            }
          >
            Ver todos os eventos
          </button>
          {event.group_id && (
            <>
              <p>
                A participação é opcional.{" "}
                {event.goal_type
                  ? "O progresso conta somente os check-ins de treinos realizados no período e compartilhados neste grupo."
                  : "Este evento organiza o período sem pontuação."}
              </p>
              <button
                className={
                  event.participating ? "gym-secondary" : "gym-primary"
                }
                disabled={
                  busy || (!event.participating && event.status === "finished")
                }
                onClick={() =>
                  void act(async () => {
                    await gymRequest(
                      `events/${id}/${event.participating ? "leave" : "join"}`,
                      "POST",
                    );
                    await remote.load();
                  })
                }
              >
                {event.participating
                  ? "Sair do evento"
                  : "Participar do evento"}
              </button>
            </>
          )}
          {!event.group_id && (
            <p>
              Este evento é individual.{" "}
              {event.goal_type
                ? "O progresso usa seus treinos concluídos no período."
                : "O período fica reservado para você, sem pontuação."}
            </p>
          )}
          {event.goal_type && (
            <section
              className="gym-card gym-stack"
              aria-label="Progresso do desafio"
            >
              <div>
                <h2>
                  Meta: {event.goal_target}{" "}
                  {goalUnit(event, event.goal_target || undefined)}
                </h2>
                <p>
                  {event.goal_type === "days"
                    ? "Cada data conta uma vez, mesmo com mais de um treino."
                    : "Somente o tempo de cardio realizado conta. Séries por tempo, como prancha, ficam fora da meta."}
                </p>
              </div>
              <ul className="gym-group-members">
                {event.progress.map((person) => (
                  <li key={person.id}>
                    <div>
                      <strong>
                        {event.group_id ? `${person.rank}º · ` : ""}
                        {person.display_name}
                      </strong>
                      <span>
                        {person.reached
                          ? "Meta atingida"
                          : `${person.value.toLocaleString("pt-BR")} de ${event.goal_target} ${goalUnit(event, event.goal_target || undefined)}`}
                      </span>
                      <progress
                        value={Math.min(person.value, event.goal_target!)}
                        max={event.goal_target!}
                        aria-label={`Progresso de ${person.display_name}`}
                      />
                    </div>
                    <strong>{person.value.toLocaleString("pt-BR")}</strong>
                  </li>
                ))}
              </ul>
              {!event.progress.length && (
                <p>Participe para acompanhar o progresso.</p>
              )}
            </section>
          )}
          {!event.goal_type && event.group_id && (
            <section className="gym-card">
              <h2>Participantes · {event.progress.length}</h2>
              {event.progress.map((person) => (
                <p key={person.id}>{person.display_name}</p>
              ))}
            </section>
          )}
          {event.can_edit && (
            <>
              <button
                className="gym-secondary"
                disabled={busy}
                onClick={() => onGo(`event-edit:${id}`)}
              >
                Editar evento
              </button>
              {confirm ? (
                <section className="gym-card gym-stack">
                  <p>
                    Excluir este evento? Seus treinos e check-ins continuam
                    guardados.
                  </p>
                  <button
                    className="gym-danger"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await gymRequest(`events/${id}`, "DELETE", {
                          revision: event.revision,
                        });
                        onGo(
                          event.group_id
                            ? `group-events:${event.group_id}`
                            : "events",
                          true,
                        );
                      })
                    }
                  >
                    Confirmar exclusão do evento
                  </button>
                  <button
                    className="gym-secondary"
                    onClick={() => setConfirm(false)}
                  >
                    Manter evento
                  </button>
                </section>
              ) : (
                <button
                  className="gym-text-button gym-danger-text"
                  onClick={() => setConfirm(true)}
                >
                  Excluir evento
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function EventEditor(props: Props & { id: string }) {
  const remote = useRemote<EventDetail>(`events/${props.id}`);
  return (
    <>
      <RemoteStatus {...remote} retry={remote.load} />
      {remote.data &&
        (remote.data.can_edit ? (
          <EventForm
            {...props}
            groupId={remote.data.group_id}
            event={remote.data}
          />
        ) : (
          <p>Você não pode editar este evento.</p>
        ))}
    </>
  );
}

function EventForm({
  owner,
  view,
  groupId,
  event,
  onGo,
}: Props & { groupId: string | null; event?: TrainingEvent }) {
  const storageKey = eventDraftKey(owner, view);
  const [form, setForm] = useState<EventDraft>(() => {
    const body: EventBody = event || {
      group_id: groupId,
      title: "",
      description: null,
      theme: "custom",
      starts_on: localDate(),
      ends_on: shiftDay(localDate(), 6),
      goal_type: null,
      goal_target: null,
    };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (
        saved?.target === view &&
        saved.group_id === groupId &&
        typeof saved.id === "string" &&
        Number.isInteger(saved.revision) &&
        typeof saved.title === "string"
      )
        return saved;
    } catch {
      /* Keep the form usable. */
    }
    return {
      ...body,
      id: event?.id || crypto.randomUUID(),
      revision: event?.revision || 0,
      original: eventKey(body),
      target: view,
    };
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [latest, setLatest] = useState<TrainingEvent | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(form));
      notifyLocalRecordsChanged();
    } catch {
      queueMicrotask(() =>
        setError("Não foi possível guardar este rascunho no aparelho."),
      );
    }
  }, [form, storageKey]);
  async function saved(row: TrainingEvent) {
    localStorage.removeItem(storageKey);
    notifyLocalRecordsChanged();
    onGo(`event:${row.id}`, true);
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setLatest(null);
    const body = {
      revision: form.revision,
      group_id: form.group_id,
      title: form.title.trim(),
      description: form.description?.trim() || null,
      theme: form.theme,
      starts_on: form.starts_on,
      ends_on: form.ends_on,
      goal_type: form.goal_type,
      goal_target: form.goal_type ? form.goal_target : null,
    };
    try {
      await saved(
        await gymRequest<TrainingEvent>(`events/${form.id}`, "PUT", body),
      );
    } catch (cause) {
      if (cause instanceof GymError && cause.status === 409) {
        try {
          const current = await gymRequest<TrainingEvent>(`events/${form.id}`);
          if (eventKey(current) === eventKey(body)) {
            await saved(current);
            return;
          }
          setLatest(current);
        } catch {
          /* Preserve the local draft. */
        }
      }
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar o evento.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">
          {groupId ? "Para a sua turma" : "Seu planejamento"}
        </p>
        <h1>{event ? "Editar evento" : "Criar evento"}</h1>
      </div>
      <form onSubmit={save}>
        <fieldset className="gym-fieldset" disabled={busy}>
          <label>
            Nome
            <input
              name="event_title"
              required
              maxLength={80}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          <label>
            Tema
            <select
              name="event_theme"
              value={form.theme}
              onChange={(e) =>
                setForm({
                  ...form,
                  theme: e.target.value as EventBody["theme"],
                })
              }
            >
              {Object.entries(eventThemes).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Descrição · opcional
            <textarea
              name="event_description"
              rows={3}
              maxLength={1000}
              value={form.description || ""}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
            />
          </label>
          <div className="gym-event-dates">
            <label>
              Início
              <input
                name="event_start"
                type="date"
                required
                value={form.starts_on}
                onChange={(e) =>
                  setForm({ ...form, starts_on: e.target.value })
                }
              />
            </label>
            <label>
              Fim
              <input
                name="event_end"
                type="date"
                required
                min={form.starts_on}
                value={form.ends_on}
                onChange={(e) => setForm({ ...form, ends_on: e.target.value })}
              />
            </label>
          </div>
          <label>
            Meta
            <select
              name="event_goal"
              value={form.goal_type || ""}
              onChange={(e) =>
                setForm({
                  ...form,
                  goal_type: (e.target.value || null) as EventBody["goal_type"],
                  goal_target: e.target.value
                    ? form.goal_target || (e.target.value === "days" ? 3 : 60)
                    : null,
                })
              }
            >
              <option value="">Sem meta · apenas organizar o período</option>
              <option value="days">
                {form.theme === "cardio" ? "Dias com cardio" : "Dias de treino"}
              </option>
              <option value="cardio_minutes">Minutos de cardio</option>
            </select>
          </label>
          {form.goal_type && (
            <label>
              Quantidade · {goalUnit(form)}
              <input
                name="event_target"
                type="number"
                required
                min={1}
                step={1}
                value={form.goal_target || ""}
                onChange={(e) =>
                  setForm({
                    ...form,
                    goal_target: e.target.value ? Number(e.target.value) : null,
                  })
                }
              />
            </label>
          )}
          <p>
            Você pode editar o período e a meta depois. O progresso será
            recalculado pelos treinos registrados nas datas escolhidas.
          </p>
          {error && (
            <p className="gym-alert" role="alert">
              {error}
            </p>
          )}
          {latest && (
            <button
              className="gym-secondary"
              type="button"
              onClick={() => {
                localStorage.setItem(
                  `${storageKey}:previous`,
                  JSON.stringify(form),
                );
                setForm({
                  ...latest,
                  original: eventKey(latest),
                  target: view,
                });
                setLatest(null);
                setError("");
              }}
            >
              Carregar evento do servidor
            </button>
          )}
          <button className="gym-primary" type="submit">
            {busy ? "Salvando…" : "Salvar evento"}
          </button>
          <button
            className="gym-secondary"
            type="button"
            onClick={() =>
              onGo(
                event
                  ? `event:${event.id}`
                  : groupId
                    ? `group-events:${groupId}`
                    : "events",
                true,
              )
            }
          >
            Voltar sem salvar
          </button>
        </fieldset>
      </form>
    </div>
  );
}
