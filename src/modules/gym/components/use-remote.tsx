"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { gymRequest } from "../lib/workout";

export function useRemote<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const cancel = useCallback(() => {
    request.current++;
  }, []);
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError("");
    try {
      const received = await gymRequest<T>(path);
      if (current === request.current) setData(received);
    } catch (cause) {
      if (current === request.current) {
        setData(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar os dados.",
        );
      }
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void load();
    });
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      cancel();
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load, cancel]);
  return { data, error, loading, load };
}

export function RemoteStatus({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => Promise<void>;
}) {
  return (
    <>
      {loading && <p role="status">Carregando…</p>}
      {error && (
        <section className="gym-card gym-stack">
          <p role="alert">{error}</p>
          <p>Conecte-se ao servidor para atualizar.</p>
          <button className="gym-secondary" onClick={() => void retry()}>
            Tentar novamente
          </button>
        </section>
      )}
    </>
  );
}
