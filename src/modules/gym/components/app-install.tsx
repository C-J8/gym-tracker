"use client";

import { useEffect, useState } from "react";

type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};

export function AppInstall({ show }: { show: boolean }) {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [supported, setSupported] = useState(true);
  const [prepared, setPrepared] = useState(false);
  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallEvent);
    };
    const complete = () => {
      setInstalled(true);
      setPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", capture);
    window.addEventListener("appinstalled", complete);
    const enabled =
      process.env.NODE_ENV === "production" ||
      process.env.NEXT_PUBLIC_GYM_PWA_TEST === "true";
    if (!enabled && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) =>
          Promise.all(
            registrations
              .filter((registration) =>
                registration.active?.scriptURL.includes("/academia/sw.js"),
              )
              .map((registration) => registration.unregister()),
          ),
        );
    } else if ("serviceWorker" in navigator && window.isSecureContext) {
      void navigator.serviceWorker
        .register("/academia/sw.js", {
          scope: "/academia",
          updateViaCache: "none",
        })
        .then(async (registration) => {
          await navigator.serviceWorker.ready;
          if (window.matchMedia("(display-mode: standalone)").matches)
            complete();
          const urls = performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((url) =>
              new URL(url).pathname.startsWith("/_next/static/"),
            );
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => {
            if (event.data?.ready) {
              setPrepared(true);
              document.documentElement.dataset.gymOfflineReady = "true";
            }
            channel.port1.close();
          };
          (
            registration.active || navigator.serviceWorker.controller
          )?.postMessage({ type: "CACHE_ASSETS", urls }, [channel.port2]);
        })
        .catch(() => setSupported(false));
    } else {
      queueMicrotask(() => setSupported(false));
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", capture);
      window.removeEventListener("appinstalled", complete);
    };
  }, []);
  if (!show || installed) return null;
  return (
    <section className="gym-card gym-stack">
      <h2>No seu celular</h2>
      {prepared && <p>App preparado para abrir sem internet neste aparelho.</p>}
      {prompt ? (
        <button
          className="gym-primary"
          onClick={async () => {
            await prompt.prompt();
            await prompt.userChoice;
            setPrompt(null);
          }}
        >
          Instalar app
        </button>
      ) : (
        <p>
          {supported
            ? "No Chrome do Android, abra o menu e escolha Instalar aplicativo ou Adicionar à tela inicial."
            : "A instalação precisa do endereço HTTPS do app e de um navegador compatível."}
        </p>
      )}
    </section>
  );
}
