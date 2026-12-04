"use client";

import { useState } from "react";
import { gymRequest } from "../lib/workout";

export function PasswordChange({
  onChanged,
  onCancel,
}: {
  onChanged: () => void;
  onCancel: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const fields = new FormData(event.currentTarget);
    if (fields.get("new_password") !== fields.get("confirm_password")) {
      setError("A nova senha e a confirmação não coincidem.");
      return;
    }
    setBusy(true);
    try {
      await gymRequest("auth/password", "POST", {
        current_password: fields.get("current_password"),
        new_password: fields.get("new_password"),
      });
      onChanged();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível alterar a senha.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gym-stack">
      <div>
        <p className="gym-eyebrow">Sua conta</p>
        <h1>Alterar senha</h1>
        <p>
          Use pelo menos 8 caracteres. Depois da troca, entre novamente nos seus
          aparelhos.
        </p>
      </div>
      <form onSubmit={submit} className="gym-form">
        <fieldset className="gym-fieldset" disabled={busy}>
          <label>
            Senha atual
            <input
              name="current_password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              required
              maxLength={256}
            />
          </label>
          <label>
            Nova senha
            <input
              name="new_password"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={256}
            />
          </label>
          <label>
            Confirme a nova senha
            <input
              name="confirm_password"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={256}
            />
          </label>
          <button
            type="button"
            className="gym-text-button"
            aria-pressed={visible}
            onClick={() => setVisible((value) => !value)}
          >
            {visible ? "Ocultar senhas" : "Mostrar senhas"}
          </button>
          {error && (
            <div className="gym-alert" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="gym-primary">
            {busy ? "Salvando…" : "Salvar nova senha"}
          </button>
          <button type="button" className="gym-secondary" onClick={onCancel}>
            Voltar ao perfil
          </button>
        </fieldset>
      </form>
    </div>
  );
}
