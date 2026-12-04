"use client";

import { useState } from "react";
import { useRemote, RemoteStatus } from "./use-remote";
import { formatDate, gymRequest, type Workout } from "../lib/workout";
import {
  invitationCode,
  invitationLink,
  type GroupDetail,
  type GroupInvite,
  type GroupSummary,
} from "../lib/groups";

type Props = {
  view: string;
  owner: string;
  shareWorkoutName: boolean;
  workouts: Workout[];
  onGo: (view: string, replace?: boolean) => void;
};

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Não foi possível carregar os grupos.";
}

export function GroupsView(props: Props) {
  if (props.view === "groups:new") return <CreateGroup onGo={props.onGo} />;
  if (props.view === "groups:join") return <JoinGroup onGo={props.onGo} />;
  if (props.view.startsWith("group-share:") || props.view.startsWith("share:"))
    return <ShareWorkout {...props} />;
  if (props.view.startsWith("group:"))
    return (
      <GroupPage key={props.view} id={props.view.slice(6)} onGo={props.onGo} />
    );
  return <GroupList onGo={props.onGo} />;
}

function GroupList({ onGo }: Pick<Props, "onGo">) {
  const remote = useRemote<GroupSummary[]>("groups");
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Juntos no treino</p>
        <h1>Meus grupos</h1>
        <p>Compartilhe suas conquistas com a sua turma.</p>
      </div>
      <div className="gym-actions">
        <button className="gym-primary" onClick={() => onGo("groups:new")}>
          Criar grupo
        </button>
        <button className="gym-secondary" onClick={() => onGo("groups:join")}>
          Entrar com convite
        </button>
      </div>
      <RemoteStatus {...remote} retry={remote.load} />
      {remote.data?.length === 0 && (
        <section className="gym-card">
          <h2>Seu primeiro grupo</h2>
          <p>Crie um grupo ou use o convite de um amigo para começar.</p>
        </section>
      )}
      {remote.data?.map((group) => (
        <button
          className="gym-card gym-group-card"
          key={group.id}
          onClick={() => onGo(`group:${group.id}`)}
        >
          <strong>{group.name}</strong>
          <span>
            {group.member_count}{" "}
            {group.member_count === 1 ? "pessoa" : "pessoas"}
            {group.is_admin ? " · Você criou este grupo" : ""}
          </span>
          {group.description && <p>{group.description}</p>}
          <span className="gym-group-link">Abrir grupo →</span>
        </button>
      ))}
    </div>
  );
}

function CreateGroup({ onGo }: Pick<Props, "onGo">) {
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const group = await gymRequest<GroupSummary>("groups", "POST", {
        id,
        name: name.trim(),
        description: description.trim() || null,
      });
      onGo(`group:${group.id}`, true);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Sua turma</p>
        <h1>Criar grupo</h1>
      </div>
      <form onSubmit={create}>
        <fieldset className="gym-fieldset" disabled={busy}>
          <label>
            Nome do grupo
            <input
              name="group_name"
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Descrição · opcional
            <textarea
              name="group_description"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <p>
            O grupo será privado. Você poderá convidar amigos e cada pessoa
            escolherá quais treinos compartilhar.
          </p>
          {error && (
            <p role="alert" className="gym-alert">
              {error}
            </p>
          )}
          <button className="gym-primary" type="submit">
            {busy ? "Criando…" : "Criar meu grupo"}
          </button>
          <button
            className="gym-secondary"
            type="button"
            onClick={() => onGo("groups", true)}
          >
            Voltar aos grupos
          </button>
        </fieldset>
      </form>
    </div>
  );
}

function JoinGroup({ onGo }: Pick<Props, "onGo">) {
  const [value, setValue] = useState(
    () => new URL(window.location.href).searchParams.get("convite") || "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function join(event: React.FormEvent) {
    event.preventDefault();
    const code = invitationCode(value);
    if (!code) {
      setError("Cole um link de convite ou um código válido.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const group = await gymRequest<GroupSummary>("groups/join", "POST", {
        code,
      });
      onGo(`group:${group.id}`, true);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Treinar em companhia</p>
        <h1>Entrar no grupo</h1>
      </div>
      <form onSubmit={join}>
        <fieldset className="gym-fieldset" disabled={busy}>
          <label>
            Link ou código de convite
            <input
              name="group_invite"
              required
              value={value}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <p>
            Ao entrar, os membros verão seu nome. Seus treinos só aparecem
            quando você publicar um check-in.
          </p>
          {error && (
            <p className="gym-alert" role="alert">
              {error}
            </p>
          )}
          <button className="gym-primary" type="submit">
            {busy ? "Entrando…" : "Entrar no grupo"}
          </button>
          <button
            className="gym-secondary"
            type="button"
            onClick={() => onGo("groups", true)}
          >
            Voltar aos grupos
          </button>
        </fieldset>
      </form>
    </div>
  );
}

function GroupPage({ id, onGo }: { id: string; onGo: Props["onGo"] }) {
  const remote = useRemote<GroupDetail>(`groups/${id}`);
  const [invite, setInvite] = useState<GroupInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const group = remote.data;
  async function act(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
      setConfirm(null);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Convite copiado.");
    } catch {
      setNotice("Selecione e copie o convite no campo abaixo.");
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Sua turma de treino</p>
        <h1>{group?.name || "Grupo"}</h1>
        {group?.description && <p>{group.description}</p>}
      </div>
      <button className="gym-text-button" onClick={() => onGo("groups", true)}>
        Ver todos os grupos
      </button>
      <RemoteStatus {...remote} retry={remote.load} />
      {error && (
        <p className="gym-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="gym-notice" role="status">
          {notice}
        </p>
      )}
      {group && (
        <>
          <button
            className="gym-primary"
            onClick={() => onGo(`group-share:${id}`)}
          >
            Compartilhar treino
          </button>
          <button
            className="gym-secondary"
            onClick={() => onGo(`group-events:${id}`)}
          >
            Eventos e desafios do grupo
          </button>
          <section
            className="gym-card gym-stack"
            aria-label="Consistência do grupo"
          >
            <div>
              <h2>Consistência na semana</h2>
              <p>
                {formatDate(group.week_start)} — {formatDate(group.week_end)}
              </p>
              <p>
                Dias com check-in. Vários treinos no mesmo dia contam uma vez.
              </p>
            </div>
            <ul className="gym-group-members">
              {group.members.map((member) => (
                <li key={member.id}>
                  <div>
                    <strong>{member.display_name}</strong>
                    {member.is_admin && <small>Criou o grupo</small>}
                  </div>
                  <strong>
                    {member.weekly_days}{" "}
                    {member.weekly_days === 1 ? "dia" : "dias"}
                  </strong>
                </li>
              ))}
            </ul>
          </section>
          {group.is_admin && (
            <section className="gym-card gym-stack">
              <div>
                <h2>Convide seus amigos</h2>
                <p>
                  O convite vale por 7 dias. Gerar outro invalida o anterior.
                </p>
              </div>
              <button
                className="gym-secondary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    setInvite(
                      await gymRequest<GroupInvite>(
                        `groups/${id}/invite`,
                        "POST",
                      ),
                    );
                  })
                }
              >
                {invite ? "Gerar outro convite" : "Gerar convite"}
              </button>
              {invite && (
                <>
                  <label>
                    Link de convite
                    <input
                      aria-label="Link de convite"
                      readOnly
                      value={invitationLink(
                        window.location.origin,
                        invite.code,
                      )}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <button
                    className="gym-secondary"
                    onClick={() =>
                      void copy(
                        invitationLink(window.location.origin, invite.code),
                      )
                    }
                  >
                    Copiar link
                  </button>
                  <label>
                    Código
                    <input
                      aria-label="Código de convite"
                      readOnly
                      value={invite.code}
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  <button
                    className="gym-text-button"
                    onClick={() => void copy(invite.code)}
                  >
                    Copiar código
                  </button>
                  <p>
                    Válido até {formatDate(invite.expires_at.slice(0, 10))}.
                  </p>
                </>
              )}
            </section>
          )}
          <section className="gym-stack" aria-label="Atividade do grupo">
            <div className="gym-heading-row">
              <h2>Atividade do grupo</h2>
              <button
                className="gym-text-button"
                disabled={busy || remote.loading}
                onClick={() => void remote.load()}
              >
                Atualizar
              </button>
            </div>
            {!group.checkins.length && (
              <section className="gym-card">
                <h3>O primeiro check-in pode ser seu</h3>
                <p>Compartilhe um treino concluído para aparecer aqui.</p>
              </section>
            )}
            {group.checkins.map((post) => (
              <article className="gym-card gym-stack gym-checkin" key={post.id}>
                <div>
                  <strong>{post.author.display_name}</strong>
                  <h3>{post.workout_name}</h3>
                  <time dateTime={post.workout_date}>
                    {formatDate(post.workout_date)}
                  </time>
                  {post.note && <p className="gym-group-note">{post.note}</p>}
                </div>
                {post.can_remove &&
                  (confirm === post.id ? (
                    <div className="gym-stack">
                      <p>
                        Remover este check-in? O treino permanece no histórico.
                      </p>
                      <button
                        className="gym-danger"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await gymRequest(
                              `groups/${id}/checkins/${post.id}`,
                              "DELETE",
                            );
                            await remote.load();
                            setNotice("Check-in removido.");
                          })
                        }
                      >
                        Confirmar remoção do check-in
                      </button>
                      <button
                        className="gym-secondary"
                        disabled={busy}
                        onClick={() => setConfirm(null)}
                      >
                        Manter check-in
                      </button>
                    </div>
                  ) : (
                    <button
                      className="gym-text-button"
                      disabled={busy}
                      onClick={() => setConfirm(post.id)}
                    >
                      Remover check-in
                    </button>
                  ))}
              </article>
            ))}
            {group.checkins.length === 50 && (
              <p>
                Exibindo os 50 check-ins mais recentes. A consistência considera
                todos os dias da semana.
              </p>
            )}
          </section>
          <section className="gym-card gym-stack">
            {confirm === "leave" ? (
              <>
                <p>
                  {group.is_admin
                    ? "Encerrar o grupo para todos? O convite deixará de funcionar. Os históricos pessoais serão preservados."
                    : "Sair do grupo? Seus check-ins serão removidos daqui. Seu histórico pessoal será preservado."}
                </p>
                <button
                  className="gym-danger"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await gymRequest(
                        `groups/${id}${group.is_admin ? "" : "/leave"}`,
                        group.is_admin ? "DELETE" : "POST",
                        group.is_admin
                          ? { revision: group.revision }
                          : undefined,
                      );
                      onGo("groups", true);
                    })
                  }
                >
                  {group.is_admin
                    ? "Confirmar encerramento"
                    : "Confirmar saída"}
                </button>
                <button
                  className="gym-secondary"
                  disabled={busy}
                  onClick={() => setConfirm(null)}
                >
                  Continuar no grupo
                </button>
              </>
            ) : (
              <button
                className="gym-text-button gym-danger-text"
                disabled={busy}
                onClick={() => setConfirm("leave")}
              >
                {group.is_admin ? "Encerrar grupo" : "Sair do grupo"}
              </button>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ShareWorkout({ view, workouts, onGo, shareWorkoutName }: Props) {
  const remote = useRemote<GroupSummary[]>("groups");
  const [groupId, setGroupId] = useState(
    view.startsWith("group-share:") ? view.slice(12) : "",
  );
  const [workoutId, setWorkoutId] = useState(
    view.startsWith("share:") ? view.slice(6) : "",
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const completed = workouts.filter(
    (workout) => workout.status === "completed" && workout.revision > 0,
  );
  const workout = completed.find((row) => row.id === workoutId);
  async function publish(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await gymRequest(`groups/${groupId}/checkins/${workoutId}`, "PUT", {
        note: note.trim() || null,
      });
      onGo(`group:${groupId}`, true);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Uma conquista para compartilhar</p>
        <h1>Publicar check-in</h1>
      </div>
      <RemoteStatus {...remote} retry={remote.load} />
      {remote.data && (
        <>
          {!remote.data.length ? (
            <section className="gym-card gym-stack">
              <p>Entre em um grupo para compartilhar seus treinos.</p>
              <button className="gym-primary" onClick={() => onGo("groups")}>
                Meus grupos
              </button>
            </section>
          ) : !completed.length ? (
            <p>
              Conclua e sincronize um treino para publicar seu primeiro
              check-in.
            </p>
          ) : (
            <form onSubmit={publish}>
              <fieldset className="gym-fieldset" disabled={busy}>
                <label>
                  Grupo
                  <select
                    name="checkin_group"
                    required
                    value={groupId}
                    onChange={(event) => setGroupId(event.target.value)}
                  >
                    <option value="">Escolha o grupo</option>
                    {remote.data.map((group) => (
                      <option value={group.id} key={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Treino concluído
                  <select
                    name="checkin_workout"
                    required
                    value={workoutId}
                    onChange={(event) => setWorkoutId(event.target.value)}
                  >
                    <option value="">Escolha o treino</option>
                    {completed.map((row) => (
                      <option value={row.id} key={row.id}>
                        {formatDate(row.workout_date)} · {row.name || "Treino"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Mensagem · opcional
                  <textarea
                    name="checkin_note"
                    rows={3}
                    maxLength={500}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <section className="gym-card" aria-label="Prévia do check-in">
                  <h2>O que o grupo verá</h2>
                  {workout ? (
                    <>
                      <strong>
                        {shareWorkoutName
                          ? workout.name || "Treino"
                          : "Treino concluído"}
                      </strong>
                      <p>{formatDate(workout.workout_date)}</p>
                      {note.trim() && (
                        <p className="gym-group-note">{note.trim()}</p>
                      )}
                    </>
                  ) : (
                    <p>Escolha um treino para ver a prévia.</p>
                  )}
                  <p>
                    Cargas, séries, observações e sua ficha continuam privadas.
                  </p>
                </section>
                {error && (
                  <p className="gym-alert" role="alert">
                    {error}
                  </p>
                )}
                <button className="gym-primary" type="submit">
                  {busy ? "Publicando…" : "Publicar check-in"}
                </button>
                <button
                  className="gym-secondary"
                  type="button"
                  onClick={() =>
                    onGo(groupId ? `group:${groupId}` : "groups", true)
                  }
                >
                  Voltar sem publicar
                </button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </div>
  );
}
