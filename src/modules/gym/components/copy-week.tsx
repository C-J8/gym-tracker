"use client";
import { useEffect, useState } from "react";
import type { GymData } from "../lib/offline";
import { formatDate, gymRequest, GymError } from "../lib/workout";
import {
  isCalendarDay,
  mondayOf,
  scheduleName,
  shiftDay,
  type AgendaWeek,
} from "../lib/weekly-plan";
import {
  selectedCopyRequest,
  weekCopyKey,
  weekCopyRows,
  type CopyAction,
  type CopyPreview,
  type CopyWeekRequest,
  type CopyWeekResult,
} from "../lib/week-copy";
import { notifyLocalRecordsChanged } from "../lib/sync-status";

type Props = {
  data: GymData;
  sourceWeek: string;
  onLoad: (start: string) => Promise<AgendaWeek>;
  onCopied: (result: CopyWeekResult) => Promise<void>;
  onGo: (view: string, replace?: boolean) => void;
};

export function CopyWeek({ data, sourceWeek, onLoad, onCopied, onGo }: Props) {
  const storageKey = weekCopyKey(data.person.id, sourceWeek);
  const [restored] = useState<CopyWeekRequest | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (
        saved?.source_week === sourceWeek &&
        isCalendarDay(saved.destination_week) &&
        typeof saved.id === "string" &&
        Array.isArray(saved.days) &&
        saved.days.length > 0 &&
        saved.days.length <= 7
      )
        return saved;
    } catch {
      /* An unreadable pending copy stays stored for recovery. */
    }
    return null;
  });
  const [destination, setDestination] = useState(
    restored?.destination_week || shiftDay(sourceWeek, 7),
  );
  const [pending, setPending] = useState<CopyWeekRequest | null>(restored);
  const [preview, setPreview] = useState<CopyPreview | null>(null);
  const [actions, setActions] = useState<Record<string, CopyAction>>({});
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [conflict, setConflict] = useState(false),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (pending) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setPreview(null);
      setError("");
      setLoading(true);
      if (!isCalendarDay(destination) || destination === sourceWeek) {
        setLoading(false);
        setError("Escolha uma semana de destino diferente da origem.");
        return;
      }
      void Promise.all([onLoad(sourceWeek), onLoad(destination)])
        .then(([source, target]) => {
          if (!active) return;
          const received = {
            source_week: sourceWeek,
            destination_week: destination,
            source: source.days,
            destination: target.days,
          };
          setPreview(received);
          setActions(
            Object.fromEntries(
              weekCopyRows(received)
                .filter((row) => row.source)
                .map((row) => [
                  row.source!.id,
                  row.destination ? "skip" : "copy",
                ]),
            ),
          );
        })
        .catch((cause) => {
          if (active)
            setError(
              cause instanceof Error
                ? cause.message
                : "Não foi possível carregar a prévia.",
            );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [sourceWeek, destination, onLoad, pending, refresh]);

  async function confirm() {
    if (busy || (!pending && !preview)) return;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const body =
        pending || selectedCopyRequest(preview!, actions, crypto.randomUUID());
      if (!body.days.length)
        throw new Error("Escolha ao menos um dia para copiar.");
      localStorage.setItem(storageKey, JSON.stringify(body));
      setPending(body);
      notifyLocalRecordsChanged();
      const result = await gymRequest<CopyWeekResult>(
        "schedule/copy-week",
        "POST",
        body,
      );
      localStorage.removeItem(storageKey);
      notifyLocalRecordsChanged();
      await onCopied(result);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível confirmar a cópia.",
      );
      if (cause instanceof GymError && [404, 409, 422].includes(cause.status))
        setConflict(true);
    } finally {
      setBusy(false);
    }
  }
  const current = preview?.destination_week === destination ? preview : null;
  const selected = current
    ? selectedCopyRequest(current, actions, "preview").days.length
    : 0;
  return (
    <div className="gym-stack gym-week-copy">
      <div>
        <p className="gym-eyebrow">Sua rotina, com menos trabalho</p>
        <h1>Copiar semana</h1>
        <p>
          Origem: {formatDate(sourceWeek)} —{" "}
          {formatDate(shiftDay(sourceWeek, 6))}
        </p>
      </div>
      <p>
        Copie os planejamentos de ficha, cardio e descanso, com suas
        observações. A semana copiada usa suas fichas existentes; duplique uma
        ficha para fazer variações nos exercícios.
      </p>
      <label>
        Escolha um dia da semana de destino
        <input
          type="date"
          name="copy_destination"
          disabled={busy || !!pending}
          value={destination}
          onChange={(e) =>
            setDestination(
              isCalendarDay(e.target.value)
                ? mondayOf(e.target.value)
                : e.target.value,
            )
          }
        />
      </label>
      {error && (
        <p className="gym-alert" role="alert">
          {error}
        </p>
      )}
      {pending ? (
        <section className="gym-card gym-stack">
          <h2>Cópia aguardando confirmação</h2>
          <p>
            {pending.days.length}{" "}
            {pending.days.length === 1 ? "dia escolhido" : "dias escolhidos"}.
            Confirme novamente para verificar se a cópia foi salva.
          </p>
          <button
            className="gym-primary"
            disabled={busy || conflict}
            onClick={() => void confirm()}
          >
            {busy ? "Confirmando…" : "Confirmar cópia pendente"}
          </button>
          {conflict && (
            <button
              className="gym-secondary"
              disabled={busy}
              onClick={() => {
                localStorage.removeItem(storageKey);
                notifyLocalRecordsChanged();
                setPending(null);
                setConflict(false);
                setRefresh((value) => value + 1);
              }}
            >
              Atualizar prévia
            </button>
          )}
        </section>
      ) : (
        <>
          {loading && (
            <p role="status">Carregando os planejamentos das duas semanas…</p>
          )}
          {!loading && !current && (
            <button
              className="gym-secondary"
              onClick={() => setRefresh((value) => value + 1)}
            >
              Tentar carregar prévia
            </button>
          )}
          {current && (
            <>
              <section className="gym-card">
                <h2>Prévia da semana</h2>
                <p>
                  {formatDate(destination)} —{" "}
                  {formatDate(shiftDay(destination, 6))}
                </p>
                <p>
                  {selected}{" "}
                  {selected === 1 ? "dia será copiado" : "dias serão copiados"}.
                  Os treinos registrados permanecem no histórico.
                </p>
              </section>
              <ol className="gym-week-days">
                {weekCopyRows(current).map((row, offset) => (
                  <li className="gym-card gym-stack" key={row.sourceDay}>
                    <div>
                      <h2>
                        {new Intl.DateTimeFormat("pt-BR", {
                          weekday: "long",
                          timeZone: "UTC",
                        }).format(
                          new Date(`${row.destinationDay}T12:00:00Z`),
                        )}{" "}
                        · {row.destinationDay.slice(8, 10)}
                      </h2>
                      <p>
                        Origem:{" "}
                        {row.source
                          ? scheduleName(row.source, data.routines)
                          : "Sem planejamento"}
                      </p>
                      <p>
                        Destino atual:{" "}
                        {row.destination
                          ? scheduleName(row.destination, data.routines)
                          : "Dia livre"}
                      </p>
                      {row.source?.notes && (
                        <p className="gym-group-note">
                          Observações da origem: {row.source.notes}
                        </p>
                      )}
                    </div>
                    {row.source ? (
                      <label>
                        Ação
                        <select
                          name={`copy_day_${offset}`}
                          value={actions[row.source.id] || "skip"}
                          disabled={busy}
                          onChange={(e) =>
                            setActions({
                              ...actions,
                              [row.source!.id]: e.target.value as CopyAction,
                            })
                          }
                        >
                          <option value="skip">
                            {row.destination
                              ? "Manter existente"
                              : "Não copiar este dia"}
                          </option>
                          <option value={row.destination ? "replace" : "copy"}>
                            {row.destination
                              ? "Substituir existente"
                              : "Copiar para este dia"}
                          </option>
                        </select>
                      </label>
                    ) : (
                      <p>O planejamento de destino será mantido.</p>
                    )}
                  </li>
                ))}
              </ol>
              {!current.source.length && (
                <p>A semana de origem não tem dias planejados.</p>
              )}
              <button
                className="gym-primary"
                disabled={busy || selected === 0}
                onClick={() => void confirm()}
              >
                {busy ? "Copiando…" : "Confirmar cópia"}
              </button>
            </>
          )}
        </>
      )}
      <button
        className="gym-secondary"
        disabled={busy}
        onClick={() => onGo(`agenda:${sourceWeek}`, true)}
      >
        Voltar à agenda
      </button>
    </div>
  );
}
