"use client";

import { useState } from "react";
import { gymRequest } from "../lib/workout";

export function Registration({
  onRegistered,
  onCancel,
}: {
  onRegistered: () => Promise<void>;
  onCancel: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const fields = new FormData(event.currentTarget);
    if (fields.get("password") !== fields.get("confirm_password")) {
      setError("A senha e a confirmação não coincidem.");
      return;
    }
    setBusy(true);
    try {
      await gymRequest("auth/register", "POST", {
        display_name: String(fields.get("display_name") || "").trim(),
        login: String(fields.get("login") || "").trim(),
        password: fields.get("password"),
      });
      await onRegistered();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível criar a conta.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gym-login gym-stack">
      <div>
        <p className="gym-eyebrow">Seu espaço de treino</p>
        <h1>Criar conta</h1>
        <p>Crie seu acesso para montar fichas e registrar seus treinos.</p>
      </div>
      <form className="gym-form" onSubmit={submit}>
        <label>
          Seu nome
          <input
            name="display_name"
            autoComplete="name"
            required
            maxLength={120}
            disabled={busy}
          />
        </label>
        <label>
          Login
          <input
            name="login"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            minLength={3}
            maxLength={120}
            disabled={busy}
          />
        </label>
        <p className="gym-muted">
          Use pelo menos 3 caracteres, sem espaços ou acentos.
        </p>
        <label>
          Senha
          <input
            name="password"
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={256}
            disabled={busy}
          />
        </label>
        <label>
          Confirmar senha
          <input
            name="confirm_password"
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={256}
            disabled={busy}
          />
        </label>
        <p className="gym-muted">Use pelo menos 8 caracteres na senha.</p>
        <button
          type="button"
          className="gym-text-button"
          aria-pressed={visible}
          disabled={busy}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? "Ocultar senhas" : "Mostrar senhas"}
        </button>
        {error && (
          <p className="gym-alert" role="alert">
            {error}
          </p>
        )}
        <button className="gym-primary" disabled={busy}>
          {busy ? "Criando conta…" : "Criar conta e entrar"}
        </button>
        <button
          type="button"
          className="gym-secondary"
          disabled={busy}
          onClick={onCancel}
        >
          Já tenho conta
        </button>
      </form>
    </div>
  );
}
