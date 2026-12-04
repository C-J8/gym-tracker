"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  formatSyncTime,
  localRecordsEvent,
  readSyncOverview,
  type SyncOverview,
} from "../lib/sync-status";
import type { GymData } from "../lib/offline";
import type { LocalDraft } from "../lib/workout";

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(localRecordsEvent, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(localRecordsEvent, callback);
  };
}
const serverSnapshot = () => "null";
export function useSyncOverview(
  data: GymData | null,
  draft: LocalDraft | null,
): SyncOverview | null {
  const snapshot = useCallback(
    () => (data ? JSON.stringify(readSyncOverview(data, draft)) : "null"),
    [data, draft],
  );
  return JSON.parse(useSyncExternalStore(subscribe, snapshot, serverSnapshot));
}

type StatusProps = {
  overview: SyncOverview;
  offline: boolean;
  syncing: boolean;
  conflict: boolean;
};
function statusText({ overview, offline, syncing, conflict }: StatusProps) {
  if (syncing) return "Sincronizando…";
  if (conflict) return "Há alterações para revisar";
  if (overview.pendingWorkout) return "1 treino aguardando envio";
  if (overview.unreadable) return "Confira os registros locais";
  if (overview.localRecords.length)
    return `${overview.localRecords.length} rascunho${overview.localRecords.length === 1 ? "" : "s"} para salvar`;
  return offline
    ? "Sem conexão · nenhum envio pendente"
    : "Nenhum envio pendente";
}
export function SyncPreview(props: StatusProps & { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="gym-card gym-sync-overview"
      aria-label="Ver sincronização"
      onClick={props.onOpen}
    >
      <strong>{statusText(props)}</strong>
      <span>
        Última sincronização: {formatSyncTime(props.overview.lastSyncedAt)}
      </span>
      <span className="gym-sync-link">Ver sincronização ›</span>
    </button>
  );
}
export function SyncStatus(
  props: StatusProps & {
    draft: LocalDraft | null;
    busy: boolean;
    onSync: () => void;
    onOpen: (target: string) => void;
  },
) {
  const { overview, offline, syncing, conflict, draft, busy, onSync, onOpen } =
    props;
  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Seus dados neste aparelho</p>
        <h1>Sincronização</h1>
      </div>
      <section
        className="gym-card gym-stack"
        aria-label="Estado da sincronização"
        role="status"
      >
        <div>
          <h2>{statusText(props)}</h2>
          <p>
            {offline
              ? "Sem conexão com o servidor."
              : "Os dados recebidos do servidor estão disponíveis neste aparelho."}
          </p>
        </div>
        <p>
          Última sincronização:{" "}
          <strong>{formatSyncTime(overview.lastSyncedAt)}</strong>
        </p>
        <p>
          {overview.pendingWorkout
            ? "1 treino aguardando envio."
            : "0 treinos aguardando envio."}
        </p>
        <button
          className="gym-primary"
          disabled={busy || syncing || conflict}
          onClick={onSync}
        >
          {syncing ? "Sincronizando…" : "Sincronizar agora"}
        </button>
        {conflict && (
          <p>
            Revise o treino para resolver as diferenças com o outro aparelho.
          </p>
        )}
      </section>
      {draft && (
        <section className="gym-card gym-stack">
          <div>
            <h2>{draft.content.name}</h2>
            <p>
              {draft.pendingAction === "complete"
                ? "Conclusão aguardando confirmação do servidor."
                : draft.pendingAction === "cancel"
                  ? "Cancelamento aguardando confirmação do servidor."
                  : overview.pendingWorkout
                    ? "Alterações salvas neste aparelho aguardam envio."
                    : "As séries realizadas estão confirmadas no servidor."}
            </p>
          </div>
          <button className="gym-secondary" onClick={() => onOpen("session")}>
            {conflict ? "Revisar treino" : "Abrir treino"}
          </button>
        </section>
      )}
      <section
        className="gym-card gym-stack"
        aria-label="Rascunhos neste aparelho"
      >
        <div>
          <h2>Rascunhos para salvar · {overview.localRecords.length}</h2>
          <p>
            Fichas, planejamento, eventos e correções do histórico precisam ser
            salvos no próprio formulário.
          </p>
        </div>
        {overview.localRecords.map((record) => (
          <div className="gym-local-record" key={record.key}>
            <strong>{record.name}</strong>
            <p>
              {record.kind === "routine"
                ? "Ficha ainda não salva no servidor."
                : record.kind === "week-copy"
                  ? "Cópia da semana aguardando confirmação."
                  : record.kind === "event"
                    ? "Evento ainda não salvo no servidor."
                    : record.kind === "agenda"
                      ? "Planejamento ainda não salvo no servidor."
                      : "Correção do histórico ainda não salva no servidor."}
            </p>
            {record.target ? (
              <button
                className="gym-secondary"
                onClick={() => onOpen(record.target!)}
              >
                Continuar{" "}
                {record.kind === "routine"
                  ? "ficha"
                  : record.kind === "week-copy"
                    ? "cópia"
                    : record.kind === "event"
                      ? "evento"
                      : record.kind === "agenda"
                        ? "planejamento"
                        : "correção"}
              </button>
            ) : (
              <p>
                O registro original não está disponível. Seu rascunho continua
                neste aparelho.
              </p>
            )}
          </div>
        ))}
        {!overview.localRecords.length && (
          <p>Nenhum rascunho com alterações pendentes.</p>
        )}
        {!!overview.unreadable && (
          <p role="alert">
            Não foi possível ler alguns registros locais. Eles foram mantidos
            neste aparelho.
          </p>
        )}
      </section>
    </div>
  );
}
